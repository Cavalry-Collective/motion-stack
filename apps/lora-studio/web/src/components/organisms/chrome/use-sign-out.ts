import { useState } from "react";

import { clearResourceCache } from "@/lib/resource-cache";
import { routes } from "@/lib/routes";
import { signOut } from "@/services/auth";

/**
 * Ends the session (apps/lora-studio/web/CLAUDE.md "Session & auth UX"). A full document
 * assignment rather than a router push, so every client cache and provider dies with
 * the session instead of lingering as stale authenticated data.
 *
 * A hook rather than a button: sign out is an item in the topbar's account menu
 * (specs/006 Decisions), and the menu owns how it is rendered.
 */
export function useSignOut() {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run() {
    setPending(true);
    setFailed(false);

    try {
      await signOut();
      clearResourceCache();
      window.location.assign(routes.login());
    } catch {
      setPending(false);
      setFailed(true);
    }
  }

  return { signOut: () => void run(), pending, failed, dismissError: () => setFailed(false) };
}
