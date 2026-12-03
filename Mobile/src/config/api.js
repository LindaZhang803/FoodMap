import Constants from "expo-constants";

// Default backend server hosted on Render.
const DEFAULT_API_ORIGIN =
  "https://foodmap-backend-xp0s.onrender.com";

function getApiOrigin() {
  // Allow developers to configure a different backend URL.
  const configuredUrl = Constants.expoConfig?.extra?.apiUrl;

  if (configuredUrl) {
    return configuredUrl.replace(/\/$/, "");
  }

  // Use the deployed backend when no custom URL is provided.
  return DEFAULT_API_ORIGIN;
}

export const API_ORIGIN = getApiOrigin();