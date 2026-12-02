import { useMemo } from "react";

import NotificationCenterScreen from "./src/modules/notifications/screens/NotificationCenterScreen";
import useNotifications from "./src/modules/notifications/hooks/useNotifications";

import { API_ORIGIN } from "./src/config/api";

import useLiveSavedPlaces from "./src/modules/feed/favorites/useLiveSavedPlaces";

import {
  getPostSocial,
  setPostFavorite,
  createPostComment,
} from "./src/modules/posts/services/postApi";

import React, {
  useCallback,
  useRef,
  useState,
} from "react";

import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Alert,
  StatusBar,
} from "react-native";

import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import RestaurantBrowser from "./RestaurantBrowser";

import AccountApp from "./AccountApp";

import QuestionnaireRevisionContext from "./src/modules/accounts/QuestionnaireRevisionContext";
import useAuthSession from "./src/modules/accounts/hooks/useAuthSession";

import FeedRouteScreen from "./src/modules/feed/screens/FeedRouteScreen";

import PostFeedScreen from "./src/modules/posts/screens/PostFeedScreen";

import PostDetailScreen from "./src/modules/posts/screens/PostDetailScreen";

import CreatePostScreen from "./src/modules/posts/screens/CreatePostScreen";

import RestaurantDetailScreen from "./src/modules/restaurants/screens/RestaurantDetailScreen";

import DishBrowserScreen from "./src/modules/reviews/screens/DishBrowserScreen";

import AppIcon from "./src/shared/components/AppIcon";

import {
  colors,
  spacing,
  radius,
  typography,
} from "./src/shared/design/tokens";

// =====================================================
// Bottom Navigation
// =====================================================

const NAV_ITEMS = [
  {
    id: "home",
    label: "Home",
    icon: "home",
    activeIcon: "homeFilled",
  },
  {
    id: "explore",
    label: "Explore",
    icon: "discover",
    activeIcon: "discoverFilled",
  },
  {
    id: "create",
    label: "Create",
    icon: "add",
    activeIcon: "add",
  },
  {
    id: "wheel",
    label: "Wheel",
    icon: "wheel",
    activeIcon: "wheelFilled",
  },
  {
    id: "profile",
    label: "Profile",
    icon: "profile",
    activeIcon: "profileFilled",
  },
];

const PAGE_TITLES = {
  home: "FoodMap",
  explore: "Explore",
  create: "Create Review",
  wheel: "Decision Wheel",
  profile: "My Profile",
  collections: "Want to Try",
};

// =====================================================
// Application Entry
// =====================================================

export default function App() {
  const session = useAuthSession();
  const questionnaireRevision = session.auth.phase === "signedIn"
    ? session.auth.user.spicinessQuestionnaireRevision ?? 0
    : 0;

  return (
    <SafeAreaProvider>
      <QuestionnaireRevisionContext.Provider value={questionnaireRevision}>
        <FoodMapApp session={session} />
      </QuestionnaireRevisionContext.Provider>
    </SafeAreaProvider>
  );
}

// =====================================================
// Main Application
// =====================================================

function FoodMapApp({ session }) {
  const insets = useSafeAreaInsets();

  const auth = session.auth;

  const isAuthenticated =
    auth?.phase === "signedIn";

  const token = isAuthenticated
    ? auth?.token ?? null
    : null;

  const currentUserId = isAuthenticated
    ? auth?.user?.id ?? null
    : null;

  // =====================================================
  // Explore Restaurant Favorites
  // =====================================================

  const favoriteSession = useMemo(
    () => ({
      userId: currentUserId,
      token,
    }),
    [currentUserId, token]
  );

  const exploreFavorites = useLiveSavedPlaces({
    session: favoriteSession,
    origin: API_ORIGIN,

    onLoginRequired: () => {
      handleLoginRequired("explore");
    },

    onSessionExpired: () => handleSessionExpired(),
  });

    function isDishFavorite(dishId) {
    return exploreFavorites.isSaved(
      "dish",
      dishId
    );
  }

  function isDishFavoriteLoading(dishId) {
    return (
      exploreFavorites.isPending(
        "dish",
        dishId
      ) ||
      (isAuthenticated && !exploreFavorites.canMutate)
    );
  }

  async function toggleDishFavorite(dish) {
    if (!dish?.id) {
      return false;
    }

    return exploreFavorites.toggleFavoriteDish({
      dishId: dish.id,
    });
  }

  const isRestaurantFavorite = (restaurantId) => {
    return exploreFavorites.isSaved(
      "restaurant",
      restaurantId
    );
  };

  const isRestaurantFavoriteLoading = (restaurantId) => {
    return (
      exploreFavorites.isPending(
        "restaurant",
        restaurantId
      ) ||
      (isAuthenticated && !exploreFavorites.canMutate)
    );
  };

  const toggleRestaurantFavorite = async (restaurant) => {
    if (!restaurant?._id) {
      return false;
    }

    return exploreFavorites.toggleFavorite(restaurant);
  };

  // =====================================================
  // 1. Navigation State
  // =====================================================

  const [page, setPage] = useState("home");
  const [showNotifications, setShowNotifications] = useState(false);
  const inboxOpen = page === "home" && showNotifications;
  const notifications = useNotifications({ token, inboxOpen });
  const authPending = ["restoring", "signingIn", "signingOut", "clearing"].includes(auth?.phase);
  const [wheelRequest, setWheelRequest] = useState(null);
  function addDishToWheel(dish) {
    if (!isAuthenticated) { handleLoginRequired('wheel'); return; }
    if (!dish?.id) return;
    setWheelRequest({ dishId: dish.id, userId: currentUserId, requestId: Date.now() });
    setPage('wheel');
  }

  const accountReturnPage = useRef("home");

  const [collectionDestination, setCollectionDestination] =
  useState(null);

  // =====================================================
  // 2. Home Post Navigation
  // =====================================================

  const [selectedPostId, setSelectedPostId] =
    useState(null);

  const [
    selectedPostRestaurantId,
    setSelectedPostRestaurantId,
  ] = useState(null);

  const [
    selectedPostDishId,
    setSelectedPostDishId,
  ] = useState(null);

  const [
    showPostRestaurantDishes,
    setShowPostRestaurantDishes,
  ] = useState(false);

  const [
    postFeedRevision,
    setPostFeedRevision,
  ] = useState(0);

  // =====================================================
  // 3. Authentication Navigation
  // =====================================================

  const openAccount = useCallback(
    (returnPage = "home") => {
      accountReturnPage.current = returnPage;

      setPage("profile");
    },
    []
  );

  const handleLoginRequired = useCallback(
    (returnPage = "home") => {
      openAccount(returnPage);
    },
    [openAccount]
  );

  const handleSessionExpired = useCallback(
    () => {
      openAccount("wheel");

      session.logout().catch((error) => {
        Alert.alert(
          "Sign-in required",
          error instanceof Error
            ? error.message
            : "Please sign in again."
        );
      });
    },
    [openAccount, session.logout]
  );

  const handleLoginSuccess = useCallback(
    () => {
      const destination =
        accountReturnPage.current;

      accountReturnPage.current = "home";

      const validDestination =
        NAV_ITEMS.some(
          (item) => item.id === destination
        );

      setPage(
        validDestination
          ? destination
          : "home"
      );
    },
    []
  );

  // =====================================================
  // 4. Navigation
  // =====================================================

  function openFavorites() {
    setCollectionDestination("favorites");
    setPage("collections");
  }

  function openWantToTry() {
    setCollectionDestination("wantToTry");
    setPage("collections");
  }

  function closeCollections() {
    setCollectionDestination(null);
    setPage("profile");
  }
  function navigateTo(nextPage) {
    if (nextPage === page) {
      if (nextPage === "home") {
        closeHomeDetails();
      }

      return;
    }

    // Creating posts requires login.
    if (
      nextPage === "create" &&
      !isAuthenticated
    ) {
      handleLoginRequired("create");
      return;
    }

    // Wheel uses the existing authenticated
    // Feed/Favorites session.
    if (
      nextPage === "wheel" &&
      !isAuthenticated
    ) {
      handleLoginRequired("wheel");
      return;
    }

    if (nextPage === "profile") {
      accountReturnPage.current = "profile";
    }

    setShowNotifications(false);
    setPage(nextPage);
  }

  // =====================================================
  // 5. Notifications
  // =====================================================

  function openNotifications() {
    setShowNotifications(true);
  }

  function signInForNotifications() {
    setShowNotifications(false);
    handleLoginRequired("home");

    if (token) {
      session.logout().catch((error) => {
        Alert.alert("Sign-in required", error?.message || "Please try again.");
      });
    }
  }

  // =====================================================
  // 6. Post Navigation
  // =====================================================

  function openPost(post) {
    const id =
      typeof post === "string"
        ? post
        : post?.id;

    if (!id) {
      return;
    }

    setSelectedPostId(id);
    setSelectedPostRestaurantId(null);
    setShowPostRestaurantDishes(false);
  }

  function closeHomeDetails() {
    setShowNotifications(false);
    setSelectedPostId(null);
    setSelectedPostRestaurantId(null);
    setShowPostRestaurantDishes(false);
    setSelectedPostDishId(null);
  }

  function backFromPost() {
    closeHomeDetails();
  }

  // =====================================================
  // 7. Restaurant Navigation from Post
  // =====================================================

  function openPostRestaurant(restaurantId) {
    const id =
      typeof restaurantId === "string"
        ? restaurantId
        : restaurantId?._id;

    if (!id) {
      return;
    }

    setSelectedPostRestaurantId(id);
    setShowPostRestaurantDishes(false);
    setSelectedPostDishId(null);
  }

  function openPostDish(dishId, restaurantId) {
    if (!dishId || !restaurantId) {
      return;
    }

    setSelectedPostRestaurantId(restaurantId);
    setSelectedPostDishId(dishId);
    setShowPostRestaurantDishes(true);
  }

  function backFromPostRestaurant() {
    setSelectedPostRestaurantId(null);
    setShowPostRestaurantDishes(false);
    setSelectedPostDishId(null);
  }

  function openPostRestaurantDishes(dishId = null) {
    if (!selectedPostRestaurantId) {
      return;
    }

    setSelectedPostDishId(dishId);
    setShowPostRestaurantDishes(true);
  }

  function backFromPostRestaurantDishes() {
    setShowPostRestaurantDishes(false);
  }

  // =====================================================
  // 8. Post Deletion
  // =====================================================

  function handlePostDeleted() {
    closeHomeDetails();

    setPostFeedRevision(
      (current) => current + 1
    );
  }

  // =====================================================
  // 9. Post Published
  // =====================================================

  function handlePostPublished() {
    setPostFeedRevision(
      (current) => current + 1
    );

    closeHomeDetails();

    setPage("home");
  }

  // =====================================================
  // 10. Header
  // =====================================================

  const isHomeDetail =
    page === "home" &&
    Boolean(selectedPostId || selectedPostRestaurantId || inboxOpen);

  const headerTitle =
    page === "home" && showNotifications
      ? "Notifications"
      : PAGE_TITLES[page] || "FoodMap";

  function renderHeader() {
    return (
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top,
          },
        ]}
      >
        <View style={styles.headerContent}>
          <View style={styles.headerTitleRow}>

            {page === "collections" && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Back to Profile"
                onPress={closeCollections}
                style={styles.headerAction}
              >
                <AppIcon
                  name="back"
                  size={24}
                  color={colors.primary}
                />
              </Pressable>
            )}

            {page === "home" && (
              <View style={styles.brandIcon}>
                <AppIcon
                  name="restaurant"
                  size={20}
                  color={colors.white}
                />
              </View>
            )}

            <Text
              style={styles.headerTitle}
              numberOfLines={1}
            >
              {headerTitle}
            </Text>

          </View>

          {page === "home" &&
          !isHomeDetail ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={notifications.unreadCount > 0
                ? `Notifications, ${notifications.unreadCount} unread`
                : "Notifications"}
              onPress={openNotifications}
              style={({ pressed }) => [
                styles.headerAction,
                pressed && styles.pressed,
              ]}
            >
              <AppIcon
                name="notifications-outline"
                size={24}
                color={colors.text}
              />
              {notifications.unreadCount > 0 && (
                <View style={styles.notificationBadge} />
              )}
            </Pressable>
          ) : (
            <View style={styles.headerSpacer} />
          )}
        </View>
      </View>
    );
  }

  // =====================================================
  // 11. Bottom Navigation
  // =====================================================

  function renderBottomNavigation() {
    return (
      <View
        style={[
          styles.bottomNavigation,
          {
            paddingBottom: Math.max(
              insets.bottom,
              spacing.sm
            ),
          },
        ]}
      >
        {NAV_ITEMS.map((item) => {
          const selected =
            page === item.id;

          const isCreate =
            item.id === "create";

          return (
            <Pressable
              key={item.id}
              accessibilityRole="tab"
              accessibilityLabel={item.label}
              accessibilityState={{
                selected,
              }}
              onPress={() =>
                navigateTo(item.id)
              }
              style={({ pressed }) => [
                styles.navItem,
                pressed && styles.pressed,
              ]}
            >
              {isCreate ? (
                <View
                  style={[
                    styles.createIcon,
                    selected &&
                      styles.createIconSelected,
                  ]}
                >
                  <AppIcon
                    name="add"
                    size={26}
                    color={colors.white}
                  />
                </View>
              ) : (
                <AppIcon
                  name={
                    selected
                      ? item.activeIcon
                      : item.icon
                  }
                  size={23}
                  color={
                    selected
                      ? colors.primary
                      : colors.textSecondary
                  }
                />
              )}

              <Text
                numberOfLines={1}
                style={[
                  styles.navLabel,
                  selected &&
                    styles.navLabelSelected,
                ]}
              >
                {item.label}
              </Text>

              {selected && (
                <View
                  style={styles.activeIndicator}
                />
              )}
            </Pressable>
          );
        })}
      </View>
    );
  }

  // =====================================================
  // 12. Home Content
  // =====================================================

  
  function renderHome() {
    if (inboxOpen) {
      return (
        <NotificationCenterScreen
          notifications={authPending
            ? { ...notifications, loading: true, requiresSignIn: false }
            : notifications}
          onSignIn={signInForNotifications}
          onBack={() => {
            setShowNotifications(false);
            setPage("home");
          }}
          onOpenHome={() => {
            setShowNotifications(false);
            closeHomeDetails();
          }}
          onOpenExplore={() => {
            setShowNotifications(false);
            setPage("explore");
          }}
          onOpenPost={(postId) => {
            setShowNotifications(false);
            openPost(postId);
          }}
          onOpenRestaurant={(restaurantId) => {
            closeHomeDetails();
            openPostRestaurant(restaurantId);
          }}
          onOpenDish={(dishId, restaurantId) => {
            closeHomeDetails();
            openPostDish(dishId, restaurantId);
          }}
        />
      );
    }

    if (
      selectedPostRestaurantId &&
      showPostRestaurantDishes
    ) {
      return (
        <DishBrowserScreen
          isDishFavorite={isDishFavorite}
          onToggleDishFavorite={toggleDishFavorite}
          isDishFavoriteLoading={isDishFavoriteLoading}
          onAddDishToWheel={addDishToWheel}
          key={`post-dishes-${selectedPostRestaurantId}-${selectedPostDishId || "list"}`}
          restaurantId={selectedPostRestaurantId}
          initialDishId={selectedPostDishId}
          demo={false}
          token={token}
          authToken={token}
          isAuthenticated={
            isAuthenticated
          }
          onLoginPress={() =>
            handleLoginRequired("home")
          }
          onBack={
            backFromPostRestaurantDishes
          }
        />
      );
    }

    if (selectedPostRestaurantId) {
      return (
        <RestaurantDetailScreen
          token={token}
          isDishFavorite={isDishFavorite}
          onToggleDishFavorite={toggleDishFavorite}
          isDishFavoriteLoading={isDishFavoriteLoading}
          key={`post-restaurant-${selectedPostRestaurantId}`}
          restaurantId={
            selectedPostRestaurantId
          }
          onBack={
            backFromPostRestaurant
          }
          onViewDishes={
            openPostRestaurantDishes
          }
        />
      );
    }

    if (selectedPostId) {
      return (
        <PostDetailScreen
          key={selectedPostId}
          postId={selectedPostId}
          token={token}
          currentUserId={
            currentUserId
          }
          onBack={backFromPost}
          onRestaurantPress={
            openPostRestaurant
          }
          onLoginRequired={() =>
            handleLoginRequired("home")
          }
          onDeleted={
            handlePostDeleted
          }
          onDishPress={openPostDish}
          onLoadComments={getPostSocial}
          onToggleFavorite={setPostFavorite}
          onSubmitComment={createPostComment}
        />
      );
    }

    return (
      <PostFeedScreen
        key={postFeedRevision}
        token={token}
        onPostPress={openPost}
        onLoginRequired={() =>
          handleLoginRequired("home")
        }
      />
    );
  }

  // =====================================================
  // 13. Wheel Content
  // =====================================================

  function renderWheel() {
    if (!isAuthenticated) {
      return null;
    }

    return (
      <FeedRouteScreen
        auth={auth}
        navigationTab="wheel"
        wheelRequest={wheelRequest?.userId === currentUserId ? wheelRequest : null}
        onAddDishToWheel={addDishToWheel}
        onLoginRequired={() =>
          handleLoginRequired("wheel")
        }
        onSessionExpired={
          handleSessionExpired
        }
      />
    );
  }

  // =====================================================
  // 14. Main Render
  // =====================================================

  return (
    <View style={styles.container}>
      <StatusBar
        barStyle="dark-content"
        backgroundColor={
          colors.surface
        }
      />

      {!inboxOpen && renderHeader()}

      {/* ===============================================
          HOME
      =============================================== */}

      <View
        style={[
          styles.content,
          page !== "home" &&
            styles.hidden,
        ]}
        accessibilityElementsHidden={
          page !== "home"
        }
        importantForAccessibility={
          page === "home"
            ? "auto"
            : "no-hide-descendants"
        }
      >
        {renderHome()}
      </View>

      {/* ===============================================
          EXPLORE
      =============================================== */}

      <View
        style={[
          styles.content,
          page !== "explore" &&
            styles.hidden,
        ]}
        accessibilityElementsHidden={
          page !== "explore"
        }
        importantForAccessibility={
          page === "explore"
            ? "auto"
            : "no-hide-descendants"
        }
      >
        <RestaurantBrowser
          isDishFavorite={isDishFavorite}
          onToggleDishFavorite={toggleDishFavorite}
          isDishFavoriteLoading={isDishFavoriteLoading}
          onAddDishToWheel={addDishToWheel}
          mode="explore"
          token={token}
          isAuthenticated={
            isAuthenticated
          }
          onLoginPress={() =>
            handleLoginRequired("explore")
          }

          isRestaurantFavorite={
              isRestaurantFavorite
          }

          onToggleRestaurantFavorite={
              toggleRestaurantFavorite
          }

          isRestaurantFavoriteLoading={
              isRestaurantFavoriteLoading
          }
        />
      </View>

      {/* ===============================================
          CREATE
      =============================================== */}

      <View
        style={[
          styles.content,
          page !== "create" &&
            styles.hidden,
        ]}
        accessibilityElementsHidden={
          page !== "create"
        }
        importantForAccessibility={
          page === "create"
            ? "auto"
            : "no-hide-descendants"
        }
      >
        {isAuthenticated && (
          <CreatePostScreen
            token={token}
            isAuthenticated={
              isAuthenticated
            }
            onLoginRequired={() =>
              handleLoginRequired("create")
            }
            onPublished={
              handlePostPublished
            }
          />
        )}
      </View>

      {/* ===============================================
          WHEEL

          This is the missing integration.

          FeedRouteScreen
            -> FoodMapFeed
            -> FeedExperience
            -> DecisionWheel
      =============================================== */}

      <View
        style={[
          styles.content,
          page !== "wheel" &&
            styles.hidden,
        ]}
        accessibilityElementsHidden={
          page !== "wheel"
        }
        importantForAccessibility={
          page === "wheel"
            ? "auto"
            : "no-hide-descendants"
        }
      >
        {page === "wheel" && renderWheel()}
      </View>

      {/* ===============================================
          PROFILE
      =============================================== */}

      <View
        style={[
          styles.content,
          page !== "profile" &&
            styles.hidden,
        ]}
        accessibilityElementsHidden={
          page !== "profile"
        }
        importantForAccessibility={
          page === "profile"
            ? "auto"
            : "no-hide-descendants"
        }
      >
        <AccountApp
          session={session}
          onLoginSuccess={handleLoginSuccess}
          onSignInRequired={openAccount}

          onOpenFavorites={openFavorites}
          onOpenWantToTry={openWantToTry}
        />
      </View>

      {/* ===============================================
          COLLECTIONS
      =============================================== */}

      <View
        style={[
          styles.content,
          page !== "collections" && styles.hidden,
        ]}
        accessibilityElementsHidden={
          page !== "collections"
        }
        importantForAccessibility={
          page === "collections"
            ? "auto"
            : "no-hide-descendants"
        }
      >
        {page === "collections" && isAuthenticated && (
          <FeedRouteScreen
            auth={auth}
            navigationTab="saved"
            onAddDishToWheel={addDishToWheel}
            onLoginRequired={() =>
              handleLoginRequired("profile")
            }
            onSessionExpired={handleSessionExpired}
          />
        )}
      </View>

      {/* Bottom bar stays outside page content. */}
      {renderBottomNavigation()}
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

  content: {
    flex: 1,
    minHeight: 0,
  },

  hidden: {
    display: "none",
  },

  // =====================================================
  // Header
  // =====================================================

  header: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },

  headerContent: {
    height: 56,
    paddingHorizontal: spacing.lg,

    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  headerTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flex: 1,
    minWidth: 0,
  },

  brandIcon: {
    width: 32,
    height: 32,
    borderRadius: radius.md,
    backgroundColor: colors.primary,

    alignItems: "center",
    justifyContent: "center",
  },

  headerTitle: {
    ...typography.title,
    color: colors.text,
    flexShrink: 1,
  },

  headerAction: {
    width: 44,
    height: 44,

    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
  },

  headerSpacer: {
    width: 44,
    height: 44,
  },

  notificationBadge: {
    position: "absolute",
    top: 8,
    right: 8,
    width: 9,
    height: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.error,
    borderColor: colors.surface,
    borderWidth: 1,
  },

  // =====================================================
  // Bottom Navigation
  // =====================================================

  bottomNavigation: {
    flexDirection: "row",
    alignItems: "flex-start",

    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xs,

    backgroundColor: colors.surface,

    borderTopWidth: 1,
    borderTopColor: colors.border,
  },

  navItem: {
    flex: 1,
    minWidth: 0,
    minHeight: 58,

    alignItems: "center",
    justifyContent: "center",

    gap: spacing.xs,
  },

  navLabel: {
    fontSize: 10,
    fontWeight: "600",
    color: colors.textSecondary,
  },

  navLabelSelected: {
    color: colors.primary,
    fontWeight: "700",
  },

  activeIndicator: {
    position: "absolute",
    top: -8,

    width: 24,
    height: 3,

    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },

  createIcon: {
    width: 38,
    height: 38,

    borderRadius: radius.pill,
    backgroundColor: colors.primary,

    alignItems: "center",
    justifyContent: "center",
  },

  createIconSelected: {
    backgroundColor: colors.primaryPressed,
  },

  pressed: {
    opacity: 0.75,
  },
})
