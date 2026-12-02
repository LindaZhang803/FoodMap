import { useCallback, useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";

import {
  getUnreadCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../services/notificationsApi";

const emptyInbox = {
  items: [],
  unreadCount: 0,
  nextCursor: null,
  status: null,
  failure: null,
  requiresSignIn: false,
  hasLoaded: false,
};

function mergePages(items, nextItems) {
  const byId = new Map(items.map(item => [item.id, item]));
  for (const item of nextItems) byId.set(item.id, item);
  return Array.from(byId.values());
}

function isReadUpdate(kind) {
  return kind === "markRead" || kind === "markAllRead";
}

export default function useNotifications({ token, inboxOpen }) {
  const session = useMemo(() => ({ task: null, expired: false }), [token]);
  const [stored, setStored] = useState(null);
  const state = stored?.session === session ? stored.inbox : emptyInbox;

  useEffect(() => () => {
    session.task?.controller.abort();
    session.task = null;
  }, [session]);

  const run = useCallback((kind, value) => {
    if (!token || session.expired) return Promise.resolve(false);

    // A write supersedes a GET, and a refresh supersedes pagination.
    if (session.task) {
      const currentKind = session.task.kind;
      const supersedesGet = isReadUpdate(kind) && !isReadUpdate(currentKind);
      const replacesPage = kind === "refreshing" && currentKind === "loadingMore";
      if (!supersedesGet && !replacesPage) return Promise.resolve(false);
      session.task.controller.abort();
    }
    const controller = new AbortController();
    const options = { token, signal: controller.signal };
    const task = { kind, controller };
    session.task = task;

    function update(makeChanges) {
      if (session.task !== task) return;
      setStored(previous => {
        const inbox = previous?.session === session ? previous.inbox : emptyInbox;
        return { session, inbox: { ...inbox, ...makeChanges(inbox) } };
      });
    }

    async function perform() {
      let retryKind = kind;
      try {
        if (kind !== "badge") update(() => ({ status: kind, failure: null }));

        if (kind === "badge") {
          const { unreadCount } = await getUnreadCount(options);
          update(() => ({ unreadCount }));
        } else if (kind === "markRead") {
          const { id, isRead, readAt, unreadCount } = await markNotificationRead(value, options);
          update(inbox => ({
            unreadCount,
            items: inbox.items.map(item => item.id === id ? { ...item, isRead, readAt } : item),
          }));
        } else {
          if (kind === "markAllRead") {
            const { unreadCount } = await markAllNotificationsRead(options);
            if (controller.signal.aborted) return false;
            // The PATCH gives the count. Reload rows to get exact readAt values and new arrivals.
            update(() => ({ unreadCount, items: [], nextCursor: null, hasLoaded: false }));
            retryKind = "refreshing";
          }

          const page = await listNotifications({
            ...options,
            cursor: kind === "loadingMore" ? value : undefined,
          });
          update(inbox => ({
            items: mergePages(kind === "loadingMore" ? inbox.items : [], page.items),
            unreadCount: page.unreadCount,
            nextCursor: page.nextCursor,
            hasLoaded: true,
          }));
        }
        return !controller.signal.aborted;
      } catch (error) {
        if (controller.signal.aborted) return false;
        if (error?.status === 401) {
          session.expired = true;
          update(() => ({ ...emptyInbox, requiresSignIn: true }));
        } else if (kind !== "badge") {
          update(() => ({ failure: {
            kind: retryKind,
            value,
            message: isReadUpdate(retryKind)
              ? "Could not update notifications. Please try again."
              : "Could not load notifications. Please try again.",
          } }));
        }
        return false;
      } finally {
        if (session.task === task) {
          if (kind !== "badge") update(() => ({ status: null }));
          session.task = null;
        }
      }
    }

    task.promise = perform();
    return task.promise;
  }, [session, token]);

  useEffect(() => {
    if (!token) return;

    let cancelled = false;
    async function sync() {
      const task = session.task;
      if (inboxOpen && task?.kind === "badge") {
        task.controller.abort();
        session.task = null;
      } else if (task) {
        await task.promise;
      }
      if (!cancelled) run(inboxOpen ? "loading" : "badge");
    }

    sync();
    let appState = AppState.currentState;
    const subscription = AppState.addEventListener("change", nextState => {
      const returnedToForeground = appState !== "active" && nextState === "active";
      appState = nextState;
      if (returnedToForeground) sync();
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [inboxOpen, run, session, token]);

  async function retry() {
    if (!state.failure) return;

    const { kind, value } = state.failure;
    if (await run(kind, value) && kind === "markRead") {
      return state.items.find(item => item.id === value);
    }
  }

  const requiresSignIn = !token || state.requiresSignIn;
  return {
    items: state.items,
    unreadCount: state.unreadCount,
    nextCursor: state.nextCursor,
    loading: !requiresSignIn && inboxOpen && !state.failure &&
      (state.status === "loading" || !state.hasLoaded),
    refreshing: state.status === "refreshing",
    loadingMore: state.status === "loadingMore",
    markingRead: isReadUpdate(state.status),
    error: state.failure?.message ?? null,
    requiresSignIn,
    refresh: () => run("refreshing"),
    loadMore: () => state.nextCursor && !state.failure && run("loadingMore", state.nextCursor),
    markRead: item => item.isRead ? Promise.resolve(!requiresSignIn) : run("markRead", item.id),
    markAllRead: () => state.unreadCount > 0 && run("markAllRead"),
    retry,
  };
}
