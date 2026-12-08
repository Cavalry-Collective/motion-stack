import { Analytics } from "@vercel/analytics/react";
import { SpeedInsights } from "@vercel/speed-insights/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";

import { SessionProvider } from "@/components/organisms/auth/SessionProvider";
import { useLocale } from "@/i18n";
import { onUncaughtError, startErrorMonitoring } from "@/lib/error-monitoring";
import { initTheme } from "@/lib/theme";
import { router } from "@/router";

import "./styles/globals.css";

/**
 * The entry point. A pure client-side SPA: index.html ships an empty root and this
 * mounts the router into it — nothing renders on a server (root CLAUDE.md Learnings,
 * 2026-07-27).
 */
initTheme();
startErrorMonitoring();

/**
 * Keyed on the locale so a language switch remounts every `t()` call site with the
 * new dictionary. The URL (deep links) and module-level caches survive the remount.
 */
function App() {
  const locale = useLocale();

  return (
    <SessionProvider key={locale}>
      <RouterProvider router={router} />
    </SessionProvider>
  );
}

const container = document.getElementById("root");
if (!container) throw new Error("index.html is missing its #root element");

createRoot(container, { onUncaughtError }).render(
  <StrictMode>
    <App />
    {/* Platform page/performance telemetry, wired in from day 1. */}
    <Analytics />
    <SpeedInsights />
  </StrictMode>,
);
