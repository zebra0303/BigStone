import React from "react";
import ReactDOM from "react-dom/client";
import App from "./app/App.tsx";
import "./shared/config/i18n";
import "./app/styles/global.css";
import { registerSW } from "virtual:pwa-register";

const SW_PERIODIC_UPDATE_MS = 60 * 60 * 6 * 1000; // 6 hours
const SW_FOCUS_THROTTLE_MS = 5 * 60 * 1000; // Max once per 5 minutes on focus

// Register PWA service worker with periodic and throttled focus update checks
registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, r) {
    if (r) {
      let lastUpdateCheck = Date.now();
      setInterval(() => {
        lastUpdateCheck = Date.now();
        void r.update();
      }, SW_PERIODIC_UPDATE_MS);

      // Throttle focus-triggered updates so tab switching does not hammer SW checks
      window.addEventListener("focus", () => {
        const now = Date.now();
        if (now - lastUpdateCheck >= SW_FOCUS_THROTTLE_MS) {
          lastUpdateCheck = now;
          void r.update();
        }
      });
    }
  },
});

// Automatically reload when a new service worker takes control to avoid stale cached bundles
if ("serviceWorker" in navigator) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!refreshing) {
      refreshing = true;
      window.location.reload();
    }
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
