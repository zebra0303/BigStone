import { useEffect, useMemo } from "react";
import { RouterProvider } from "react-router-dom";
import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import { ErrorBoundary, ToastContainer } from "@zebra/core/client";
import { appRouter } from "./routers/appRouter";
import i18n from "@/shared/config/i18n";
import { AUTH_UNAUTHORIZED_EVENT, applyThemeSettings } from "@/shared/lib";
import { useToast } from "@/shared/ui";

// Isolate toast subscription so toast changes do not re-render the entire App tree
function GlobalToastContainer() {
  const toasts = useToast((s) => s.toasts);
  const removeToast = useToast((s) => s.removeToast);
  return <ToastContainer toasts={toasts} removeToast={removeToast} />;
}

function App() {
  const queryClient = useMemo(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 1000 * 60 * 5, // 5 minutes
            gcTime: 1000 * 60 * 60 * 24, // 24 hours
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      }),
    [],
  );

  const persister = useMemo(
    () =>
      createSyncStoragePersister({
        storage: window.localStorage,
      }),
    [],
  );

  // Clear in-memory TanStack Query cache whenever auth session is cleared or expires
  useEffect(() => {
    const handleUnauthorized = () => {
      queryClient.clear();
    };
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => {
      window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
    };
  }, [queryClient]);

  useEffect(() => {
    const controller = new AbortController();

    // 1. Quick init from localStorage (prevents FOUC)
    applyThemeSettings({
      theme: localStorage.getItem("theme") || undefined,
      primary_color: localStorage.getItem("primary_color") || undefined,
      font_family: localStorage.getItem("font_family") || undefined,
    });
    document.documentElement.lang = i18n.language || "ko";

    // 2. Single consolidated fetch for public UI config (language + theme + font)
    const apiBase = import.meta.env.VITE_API_URL || "/api";
    fetch(`${apiBase}/settings/config`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        if (data.language) {
          void i18n.changeLanguage(data.language);
          document.documentElement.lang = data.language;
        }
        applyThemeSettings(data);
      })
      .catch(() => {
        /* ignore offline or aborted boot fetch */
      });

    return () => {
      controller.abort();
    };
  }, []);

  return (
    <ErrorBoundary>
      <PersistQueryClientProvider
        client={queryClient}
        persistOptions={{ persister }}
      >
        <RouterProvider router={appRouter} />
        <GlobalToastContainer />
      </PersistQueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
