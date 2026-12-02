import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";

import { API_ORIGIN } from "../../src/config/api";
import useNotifications from "../../src/modules/notifications/hooks/useNotifications";

const path = `${API_ORIGIN}/api/notifications`;
const first = { id: "first", title: "First", isRead: false, readAt: null };
const second = { id: "second", title: "Second", isRead: false, readAt: null };
const readAt = "2026-12-01T19:44:00.000Z";
const originalFetch = global.fetch;

function response(body, status = 200) {
  return { ok: status < 400, status, json: async () => body };
}

function page(items, unreadCount, nextCursor = null) {
  return response({ items, unreadCount, nextCursor });
}

function renderInbox(token = "token-a") {
  return renderHook(useNotifications, { initialProps: { token, inboxOpen: true } });
}

beforeEach(() => {
  global.fetch = jest.fn();
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

test("fetches the shared unread count on sign-in and on return to the foreground", async () => {
  const subscribe = jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() });
  const { result, rerender } = renderHook(useNotifications, {
    initialProps: { token: null, inboxOpen: false },
  });

  expect(result.current.requiresSignIn).toBe(true);
  expect(fetch).not.toHaveBeenCalled();

  fetch.mockResolvedValueOnce(response({ unreadCount: 3 }));
  rerender({ token: "token-a", inboxOpen: false });
  await waitFor(() => expect(result.current.unreadCount).toBe(3));
  expect(fetch).toHaveBeenCalledWith(`${path}/unread-count`, expect.objectContaining({
    method: "GET",
    headers: expect.objectContaining({ Authorization: "Bearer token-a" }),
  }));

  fetch.mockResolvedValueOnce(response({ unreadCount: 4 }));
  const onAppState = subscribe.mock.calls.at(-1)[1];
  act(() => {
    onAppState("background");
    onAppState("active");
  });
  await waitFor(() => expect(result.current.unreadCount).toBe(4));
});

test("appends each cursor page once and replaces the inbox on refresh", async () => {
  fetch.mockResolvedValueOnce(page([first], 5, "next-cursor"));
  const { result } = renderInbox();
  await waitFor(() => expect(result.current.items).toEqual([first]));

  fetch.mockResolvedValueOnce(page([first, second], 6));
  await act(async () => {
    await Promise.all([result.current.loadMore(), result.current.loadMore()]);
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0]).toBe(`${path}?cursor=next-cursor`);
  expect(result.current.items).toEqual([first, second]);
  expect(result.current.unreadCount).toBe(6);

  await act(async () => { await result.current.loadMore(); });
  expect(fetch).toHaveBeenCalledTimes(2);

  fetch.mockResolvedValueOnce(page([second], 2, "fresh-cursor"));
  await act(async () => { await result.current.refresh(); });
  expect(fetch.mock.calls[2][0]).toBe(path);
  expect(result.current.items).toEqual([second]);
  expect(result.current.nextCursor).toBe("fresh-cursor");
  expect(result.current.unreadCount).toBe(2);
});

test("keeps an unread item on connection failure and retries its read update", async () => {
  fetch.mockResolvedValueOnce(page([first], 4));
  const { result } = renderInbox();
  await waitFor(() => expect(result.current.items).toEqual([first]));

  fetch.mockRejectedValueOnce(new Error("Network request failed"));
  await act(async () => {
    expect(await result.current.markRead(first)).toBe(false);
  });
  expect(result.current.items).toEqual([first]);
  expect(result.current.unreadCount).toBe(4);
  expect(result.current.error).toMatch(/try again/i);

  fetch.mockResolvedValueOnce(response({ id: first.id, readAt, isRead: true, unreadCount: 3 }));
  await act(async () => { expect(await result.current.retry()).toEqual(first); });
  expect(fetch.mock.calls[2]).toEqual([`${path}/first/read`, expect.objectContaining({ method: "PATCH" })]);
  expect(result.current.items[0]).toMatchObject({ readAt, isRead: true });
  expect(result.current.unreadCount).toBe(3);
  expect(result.current.error).toBeNull();

  await act(async () => { await result.current.markRead(result.current.items[0]); });
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("marks all as read and keeps unread notifications that arrived during the update", async () => {
  fetch.mockResolvedValueOnce(page([first], 1));
  const { result } = renderInbox();
  await waitFor(() => expect(result.current.items).toEqual([first]));

  const updated = { ...first, isRead: true, readAt };
  fetch.mockResolvedValueOnce(response({ unreadCount: 1 }));
  fetch.mockResolvedValueOnce(page([second, updated], 1));
  await act(async () => { await result.current.markAllRead(); });

  expect(fetch.mock.calls[1]).toEqual([`${path}/read-all`, expect.objectContaining({ method: "PATCH" })]);
  expect(fetch.mock.calls[2][0]).toBe(path);
  expect(result.current.items).toEqual([second, updated]);
  expect(result.current.unreadCount).toBe(1);
});

test("keeps the count from mark-all when the follow-up GET fails and retries only that GET", async () => {
  fetch.mockResolvedValueOnce(page([first], 3));
  const { result } = renderInbox();
  await waitFor(() => expect(result.current.items).toEqual([first]));

  fetch.mockResolvedValueOnce(response({ unreadCount: 1 }));
  fetch.mockRejectedValueOnce(new Error("Network request failed"));
  await act(async () => { await result.current.markAllRead(); });
  expect(result.current.unreadCount).toBe(1);
  expect(result.current.error).toMatch(/try again/i);

  fetch.mockResolvedValueOnce(page([second], 1));
  await act(async () => { await result.current.retry(); });
  expect(fetch.mock.calls[3][0]).toBe(path);
  expect(result.current.items).toEqual([second]);
  expect(result.current.error).toBeNull();
});

test("clears inbox and badge on 401 and waits for a new signed-in session", async () => {
  fetch.mockResolvedValueOnce(page([first], 2));
  const { result, rerender } = renderInbox();
  await waitFor(() => expect(result.current.items).toEqual([first]));

  fetch.mockResolvedValueOnce(response({}, 401));
  await act(async () => { await result.current.refresh(); });
  expect(result.current.requiresSignIn).toBe(true);
  expect(result.current.items).toEqual([]);
  expect(result.current.unreadCount).toBe(0);
  await act(async () => { await result.current.refresh(); });
  expect(fetch).toHaveBeenCalledTimes(2);

  fetch.mockResolvedValueOnce(page([second], 1));
  rerender({ token: "token-b", inboxOpen: true });
  await waitFor(() => expect(result.current.items).toEqual([second]));
  expect(result.current.requiresSignIn).toBe(false);
});

test("does not let a previous account's response overwrite the current inbox", async () => {
  let resolveFirst;
  fetch.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
  const { result, rerender } = renderInbox();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const previousSignal = fetch.mock.calls[0][1].signal;

  fetch.mockResolvedValueOnce(page([second], 1));
  rerender({ token: "token-b", inboxOpen: true });
  await waitFor(() => expect(result.current.items).toEqual([second]));
  expect(previousSignal.aborted).toBe(true);

  await act(async () => { resolveFirst(page([first], 10)); });
  expect(result.current.items).toEqual([second]);
  expect(result.current.unreadCount).toBe(1);
});

test("prioritizes a read update over pagination and ignores the superseded response", async () => {
  fetch.mockResolvedValueOnce(page([first], 2, "next"));
  const { result } = renderInbox();
  await waitFor(() => expect(result.current.items).toEqual([first]));

  let resolvePage;
  fetch.mockImplementationOnce(() => new Promise(resolve => { resolvePage = resolve; }));
  act(() => { result.current.loadMore(); });
  const pageSignal = fetch.mock.calls[1][1].signal;

  fetch.mockResolvedValueOnce(response({ id: first.id, readAt, isRead: true, unreadCount: 1 }));
  await act(async () => {
    const [success, duplicate] = await Promise.all([
      result.current.markRead(first), result.current.markRead(first),
    ]);
    expect(success).toBe(true);
    expect(duplicate).toBe(false);
  });
  expect(pageSignal.aborted).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(3);

  await act(async () => { resolvePage(page([first, second], 2)); });
  expect(result.current.items).toEqual([{ ...first, readAt, isRead: true }]);
  expect(result.current.unreadCount).toBe(1);
});

test("lets pull-to-refresh replace pagination that is still in flight", async () => {
  fetch.mockResolvedValueOnce(page([first], 2, "next"));
  const { result } = renderInbox();
  await waitFor(() => expect(result.current.items).toEqual([first]));

  let resolvePage;
  fetch.mockImplementationOnce(() => new Promise(resolve => { resolvePage = resolve; }));
  act(() => { result.current.loadMore(); });
  const pageSignal = fetch.mock.calls[1][1].signal;

  fetch.mockResolvedValueOnce(page([second], 1));
  await act(async () => {
    const refreshed = await result.current.refresh();
    resolvePage(page([first], 3));
    expect(refreshed).toBe(true);
  });
  expect(pageSignal.aborted).toBe(true);
  expect(fetch.mock.calls[2][0]).toBe(path);
  expect(result.current.items).toEqual([second]);
  expect(result.current.unreadCount).toBe(1);
});
