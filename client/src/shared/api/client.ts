import { ApiClient } from "@zebra/core/client";
import { clearAuthSession } from "@/shared/lib/errors";

// Shared ApiClient instance configured with optional VITE_API_URL override, HttpOnly cookies, and 401 session cleanup
export const apiClient = new ApiClient({
  baseUrl: import.meta.env.VITE_API_URL || "/api",
  credentials: "include",
  onUnauthorized: () => {
    clearAuthSession();
  },
});
