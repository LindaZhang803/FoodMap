import { API_ORIGIN } from "../../../config/api";

const NOTIFICATIONS_PATH = `${API_ORIGIN}/api/notifications`;
const REQUEST_TIMEOUT_MS = 15000;

async function request(path, { token, signal, method = "GET" }) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  signal.addEventListener("abort", abort);
  const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${NOTIFICATIONS_PATH}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = new Error(`Notification request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }

    const result = await response.json();
    if (!Number.isSafeInteger(result?.unreadCount) || result.unreadCount < 0) {
      throw new Error("Invalid notification count.");
    }
    return result;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

export async function listNotifications({ cursor, ...options }) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const result = await request(query, options);
  if (!Array.isArray(result.items) ||
      (result.nextCursor !== null && typeof result.nextCursor !== "string")) {
    throw new Error("Invalid notification list.");
  }
  return result;
}

export function getUnreadCount(options) {
  return request("/unread-count", options);
}

export async function markNotificationRead(id, options) {
  const result = await request(`/${encodeURIComponent(id)}/read`, { ...options, method: "PATCH" });
  if (result.id !== id || result.isRead !== true || typeof result.readAt !== "string") {
    throw new Error("Invalid notification read status.");
  }
  return result;
}

export function markAllNotificationsRead(options) {
  return request("/read-all", { ...options, method: "PATCH" });
}
