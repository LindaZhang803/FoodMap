import React from "react";

import {
  act,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native";

import {
  SafeAreaProvider,
} from "react-native-safe-area-context";

import App from "../../App";
import NotificationCenterScreen from "../../src/modules/notifications/screens/NotificationCenterScreen";

jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/shared/components/AppIcon", () => () => null);
jest.mock("../../src/modules/accounts/hooks/useAuthSession", () => () => ({
  auth: { phase: "signedIn", token: "session-token", user: { id: "user-1" } },
}));
jest.mock("../../src/modules/feed/favorites/useLiveSavedPlaces", () => () => ({}));
jest.mock("../../RestaurantBrowser", () => () => null);
jest.mock("../../AccountApp", () => () => null);
jest.mock("../../src/modules/posts/screens/PostFeedScreen", () => () => null);
jest.mock("../../src/modules/posts/screens/CreatePostScreen", () => () => null);
jest.mock("../../src/modules/posts/screens/PostDetailScreen", () => {
  const { Pressable, Text } = require("react-native");
  return ({ postId, onBack }) => (
    <Pressable accessibilityRole="button" onPress={onBack}>
      <Text>{`Back from post ${postId}`}</Text>
    </Pressable>
  );
});

const initialMetrics = {
  frame: {
    x: 0,
    y: 0,
    width: 390,
    height: 844,
  },
  insets: {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
};

const postNotification = {
  id: "notice-1",
  type: "comment",
  title: "New Comment",
  message: "Alex commented on your post.",
  createdAt: null,
  isRead: false,
  readAt: null,
  postId: "post-1",
};

function renderCenter(notifications = {}, props = {}) {
  const state = {
    items: [],
    unreadCount: 0,
    ...notifications,
  };

  return render(
    <SafeAreaProvider initialMetrics={initialMetrics}>
      <NotificationCenterScreen
        notifications={state}
        {...props}
      />
    </SafeAreaProvider>
  );
}

test("notification center can return to Home", () => {
  const onBack = jest.fn();
  renderCenter({}, { onBack });

  const button = screen.queryByRole("button", {
    name: /back/i,
  });

  if (!button) {
    throw new Error(
      'Give the notification Back control an accessibilityLabel containing "Back"'
    );
  }

  fireEvent.press(button);

  expect(onBack).toHaveBeenCalledTimes(1);
});

test("renders real notifications and the server's total unread count", () => {
  renderCenter({ items: [postNotification], unreadCount: 3 });

  expect(screen.getByText("Alex commented on your post.")).toBeOnTheScreen();
  expect(screen.getByText("3 unread notifications")).toBeOnTheScreen();
  expect(screen.getByText("Unread")).toBeOnTheScreen();
  expect(screen.queryByText(/1969|1970/)).toBeNull();
  expect(screen.queryByText("Welcome to FoodMap")).toBeNull();
});

test("marks an unread notification read before opening its post", async () => {
  let completeRead;
  const markRead = jest.fn(() => new Promise((resolve) => {
    completeRead = resolve;
  }));
  const onOpenPost = jest.fn();
  renderCenter({ items: [postNotification], unreadCount: 1, markRead }, { onOpenPost });

  fireEvent.press(screen.getByRole("button", { name: "Open notification: New Comment" }));

  expect(markRead).toHaveBeenCalledWith(postNotification);
  expect(onOpenPost).not.toHaveBeenCalled();

  await act(async () => completeRead(true));

  expect(onOpenPost).toHaveBeenCalledWith("post-1");
});

test("opens an already-read restaurant notification without another write", () => {
  const markRead = jest.fn();
  const onOpenRestaurant = jest.fn();
  const item = {
    ...postNotification,
    type: "review_reply",
    title: "New Review Reply",
    postId: null,
    restaurantId: "restaurant-1",
    isRead: true,
    readAt: "2026-12-01T20:00:00.000Z",
  };
  renderCenter({ items: [item], markRead }, { onOpenRestaurant });

  fireEvent.press(screen.getByRole("button", { name: "Open notification: New Review Reply" }));

  expect(markRead).not.toHaveBeenCalled();
  expect(onOpenRestaurant).toHaveBeenCalledWith("restaurant-1");
});

test("keeps the inbox open after a failed read and opens the post after retrying", async () => {
  const markRead = jest.fn().mockResolvedValue(false);
  const onOpenPost = jest.fn();
  const retry = jest.fn().mockResolvedValue(postNotification);
  renderCenter({
    items: [postNotification], unreadCount: 1, markRead, retry,
    error: "Unable to connect to the server.",
  }, { onOpenPost });

  await act(async () => {
    fireEvent.press(screen.getByRole("button", { name: "Open notification: New Comment" }));
  });

  expect(onOpenPost).not.toHaveBeenCalled();
  expect(screen.getByText("Unable to connect to the server.")).toBeOnTheScreen();
  await act(async () => {
    fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  });
  expect(retry).toHaveBeenCalledTimes(1);
  expect(onOpenPost).toHaveBeenCalledWith("post-1");
});

test("forwards pull to refresh, end of list, and mark-all actions", () => {
  const refresh = jest.fn();
  const loadMore = jest.fn();
  const markAllRead = jest.fn();
  renderCenter({
    items: [postNotification], unreadCount: 1, nextCursor: "next", refresh, loadMore, markAllRead,
  });

  const list = screen.getByTestId("notification-list");
  fireEvent(list, "refresh");
  fireEvent(list, "endReached");
  fireEvent.press(screen.getByRole("button", { name: "Mark all as read" }));

  expect(refresh).toHaveBeenCalledTimes(1);
  expect(loadMore).toHaveBeenCalledTimes(1);
  expect(markAllRead).toHaveBeenCalledTimes(1);
});

test("offers a sign-in action when the inbox requires authentication", () => {
  const onSignIn = jest.fn();
  renderCenter({ requiresSignIn: true }, { onSignIn });

  fireEvent.press(screen.getByRole("button", { name: "Sign In" }));

  expect(onSignIn).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("You're all caught up.")).toBeNull();
});

test("Home bell and the inbox share the server count after opening a notification", async () => {
  const readAt = "2026-12-01T20:00:00.000Z";
  let isRead = false;
  const response = (body) => ({ ok: true, json: async () => body });
  const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (url, request) => {
    if (url.endsWith("/api/notifications/unread-count")) {
      return response({ unreadCount: isRead ? 0 : 1 });
    }

    if (url.endsWith("/api/notifications")) {
      return response({ items: [postNotification], unreadCount: 1, nextCursor: null });
    }

    if (url.endsWith("/api/notifications/notice-1/read") && request.method === "PATCH") {
      isRead = true;
      return response({ id: postNotification.id, isRead, readAt, unreadCount: 0 });
    }

    throw new Error(`Unexpected test request: ${url}`);
  });

  try {
    render(<App />);

    fireEvent.press(await screen.findByRole("button", { name: "Notifications, 1 unread" }));
    expect(await screen.findByText("1 unread notification")).toBeOnTheScreen();
    fireEvent.press(screen.getByRole("button", { name: "Open notification: New Comment" }));

    fireEvent.press(await screen.findByRole("button", { name: "Back from post post-1" }));
    expect(await screen.findByRole("button", { name: "Notifications" })).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "Notifications, 1 unread" })).toBeNull();
  } finally {
    fetchMock.mockRestore();
  }
});
