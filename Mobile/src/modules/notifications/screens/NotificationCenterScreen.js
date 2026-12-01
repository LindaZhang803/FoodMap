import React, { useLayoutEffect, useRef } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  ActivityIndicator,
  FlatList,
  View,
  Text,
  Pressable,
  StyleSheet,
} from "react-native";

import {
  colors,
  spacing,
  radius,
  typography,
} from "../../../shared/design/tokens";

import AppIcon from "../../../shared/components/AppIcon";

function getNotificationIcon(type) {
  switch (type) {
    case "like":
    case "review_like":
      return "like";

    case "comment":
    case "review_reply":
      return "comment";

    default:
      return "notifications-outline";
  }
}

function formatDate(value) {
  if (!value) return "";

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

export default function NotificationCenterScreen({
  notifications,
  onBack,
  onOpenPost,
  onOpenHome,
  onOpenExplore,
  onOpenRestaurant,
  onOpenDish,
  onSignIn,
}) {
  const {
    items,
    unreadCount,
    loading,
    refreshing,
    loadingMore,
    markingRead,
    error,
    requiresSignIn,
    nextCursor,
    refresh,
    loadMore,
    markRead,
    markAllRead,
    retry,
  } = notifications;
  const insets = useSafeAreaInsets();
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function openNotification(item) {
    if (!item.isRead && !(await markRead(item))) return;
    openDestination(item);
  }

  async function retryNotificationAction() {
    const item = await retry();
    if (item) openDestination(item);
  }

  function openDestination(item) {
    if (!mounted.current) return;

    if (item.type === "like" || item.type === "comment") {
      if (item.postId && onOpenPost) {
        onOpenPost(item.postId);
      } else {
        onOpenHome?.();
      }
    } else if (item.restaurantId && item.dishId && onOpenDish) {
      onOpenDish(item.dishId, item.restaurantId);
    } else if (item.restaurantId && onOpenRestaurant) {
      onOpenRestaurant(item.restaurantId);
    } else if (
      item.type === "review_like" ||
      item.type === "review_reply" ||
      item.destination === "explore"
    ) {
      onOpenExplore?.();
    }
  }

  function renderNotification({ item }) {
    const date = formatDate(item.createdAt);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open notification: ${item.title}`}
        accessibilityHint={item.isRead ? "Read notification" : "Unread notification"}
        disabled={markingRead}
        onPress={() => openNotification(item)}
        style={({ pressed }) => [
          styles.notificationCard,
          !item.isRead && styles.unreadCard,
          pressed && styles.pressed,
        ]}
      >
        <View style={styles.iconContainer}>
          <AppIcon
            name={getNotificationIcon(item.type)}
            size={22}
            color={colors.primary}
          />
        </View>

        <View style={styles.notificationContent}>
          <View style={styles.titleRow}>
            <Text style={styles.notificationTitle}>{item.title}</Text>
            {!item.isRead && <View style={styles.unreadDot} />}
          </View>

          <Text style={styles.message}>{item.message}</Text>
          {date ? <Text style={styles.time}>{date}</Text> : null}
          <Text style={styles.readStatus}>{item.isRead ? "Read" : "Unread"}</Text>
        </View>

        <AppIcon name="forward" size={18} color={colors.textMuted} />
      </Pressable>
    );
  }

  const canMarkAll = unreadCount > 0 && !markingRead;
  const showSummary = !requiresSignIn && !loading &&
    (!error || items.length > 0 || unreadCount > 0);

  return (
    <View style={styles.container}>
      <View
        style={[
          styles.header,
          { paddingTop: insets.top, height: 54 + insets.top },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back from notifications"
          onPress={onBack}
          style={styles.backButton}
        >
          <AppIcon name="back" size={24} color={colors.primary} />
        </Pressable>

        <Text style={styles.headerTitle}>Notification Center</Text>
        <View style={styles.headerSpacer} />
      </View>

      {error && !requiresSignIn && (
        <View style={styles.errorBanner}>
          <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text>
          <Pressable accessibilityRole="button" onPress={retryNotificationAction} style={styles.markAllButton}>
            <Text style={styles.markAllText}>Retry</Text>
          </Pressable>
        </View>
      )}

      <FlatList
        testID="notification-list"
        style={styles.list}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        data={items}
        keyExtractor={(item) => item.id}
        renderItem={renderNotification}
        onRefresh={requiresSignIn ? undefined : refresh}
        refreshing={Boolean(refreshing)}
        onEndReached={nextCursor && !error ? loadMore : undefined}
        onEndReachedThreshold={0.3}
        ListHeaderComponent={showSummary ? (
          <View style={styles.summary}>
            <View>
              <Text style={styles.heading}>Notifications</Text>
              <Text style={styles.subtitle} accessibilityLiveRegion="polite">
                {unreadCount === 0
                  ? "You're all caught up."
                  : `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}`}
              </Text>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Mark all as read"
              disabled={!canMarkAll}
              onPress={markAllRead}
              style={[styles.markAllButton, !canMarkAll && styles.disabled]}
            >
              <Text style={styles.markAllText}>Mark All Read</Text>
            </Pressable>
          </View>
        ) : null}
        ListEmptyComponent={loading ? (
          <ActivityIndicator color={colors.primary} accessibilityLabel="Loading notifications" />
        ) : requiresSignIn ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>Sign in to see your notifications</Text>
            <Pressable accessibilityRole="button" onPress={onSignIn} style={styles.markAllButton}>
              <Text style={styles.markAllText}>Sign In</Text>
            </Pressable>
          </View>
        ) : !error ? (
          <View style={styles.emptyState}>
            <AppIcon name="notifications-outline" size={42} color={colors.textMuted} />
            <Text style={styles.emptyTitle}>No Notifications Yet</Text>
            <Text style={styles.emptyDescription}>Your notifications will appear here.</Text>
          </View>
        ) : null}
        ListFooterComponent={loadingMore ? (
          <ActivityIndicator color={colors.primary} accessibilityLabel="Loading more notifications" />
        ) : null}
      />
    </View>
  );
}

// =====================================================
// Styles
// =====================================================

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },

  header: {
    height: 54,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },

  backButton: {
    width: 42,
    height: 42,
    alignItems: "center",
    justifyContent: "center",
  },

  headerTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: colors.text,
  },

  headerSpacer: {
    width: 42,
  },

  list: {
    flex: 1,
  },

  content: {
    padding: spacing.lg,
    paddingBottom: spacing.xxxl,
  },

  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.lg,
    backgroundColor: colors.errorLight,
  },

  errorText: {
    ...typography.body,
    color: colors.text,
    flex: 1,
  },

  summary: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: spacing.xl,
    gap: spacing.sm,
  },

  heading: {
    ...typography.title,
    color: colors.text,
  },

  subtitle: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },

  markAllButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.primaryLight,
  },

  markAllText: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.primary,
  },

  disabled: {
    opacity: 0.5,
  },

  notificationCard: {
    flexDirection: "row",
    alignItems: "center",
    padding: spacing.lg,
    marginBottom: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    gap: spacing.md,
  },

  unreadCard: {
    backgroundColor: colors.primaryLight,
    borderColor: colors.primary,
  },

  iconContainer: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.surface,
    justifyContent: "center",
    alignItems: "center",
  },

  notificationContent: {
    flex: 1,
    minWidth: 0,
  },

  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },

  notificationTitle: {
    ...typography.cardTitle,
    color: colors.text,
    flexShrink: 1,
  },

  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.primary,
  },

  message: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },

  time: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: spacing.sm,
  },

  readStatus: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.primary,
    marginTop: spacing.xs,
  },

  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing.xxxl,
    gap: spacing.md,
  },

  emptyTitle: {
    ...typography.section,
    color: colors.text,
  },

  emptyDescription: {
    ...typography.body,
    color: colors.textSecondary,
    textAlign: "center",
  },

  pressed: {
    opacity: 0.75,
  },
});
