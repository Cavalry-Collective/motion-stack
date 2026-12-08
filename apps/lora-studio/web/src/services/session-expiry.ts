import { clearResourceCache } from "@/lib/resource-cache";
import { routes } from "@/lib/routes";

/**
 * The single 401 handler for the browser (apps/lora-studio/web/CLAUDE.md "Session & auth
 * UX"): no page implements its own redirect. A full document assignment — not a
 * router push — so every client cache and provider is dropped with the session.
 */
export function redirectToLogin() {
  if (typeof window === "undefined") return;

  const current = `${window.location.pathname}${window.location.search}`;
  // Loop guard: the login screen's own failures must not bounce it to itself.
  if (window.location.pathname.startsWith(routes.login())) return;

  clearResourceCache();
  window.location.assign(routes.login(current));
}
