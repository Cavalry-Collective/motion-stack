import { createContext, use, useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Navigate } from "react-router";

import { ErrorState } from "@/components/molecules/ErrorState";
import { Page } from "@/components/templates/Page";
import { errorCorrelationId, errorMessage } from "@/lib/error-message";
import { usePathname, useSearchParams } from "@/lib/navigation";
import { RETURN_TO_PARAM, routes, safeReturnTo } from "@/lib/routes";
import { AppLoading } from "@/pages/AppLoading";
import { getSignInStatus } from "@/services/auth";
import type { SignInStatus } from "@/services/auth";

/**
 * THE SESSION GUARD (apps/lora-studio/web/CLAUDE.md "Session & auth UX"). One status check at
 * boot, shared by every guard so a page load asks once. Besides signed in or out it
 * says whether the studio still needs first-time setup, and whether a sign-in stopped
 * between the password and the code (specs/013-two-factor-sign-in).
 *
 * It is a UX shortcut and never the authorisation boundary — the backend decides what
 * a cookie is worth, and `services/http.ts` handles the 401 when it decides against
 * it. Signing out is a full document assignment, so it needs no counterpart to
 * `markSignedIn`: the next boot asks again from scratch.
 */
type SessionState = "unknown" | SignInStatus | "unreachable";

type Session = {
  state: SessionState;
  /** Why the check could not tell, while `state` is `unreachable`. */
  error: unknown;
  /** Asks again after an unreachable answer. */
  retry: () => void;
  /**
   * Called once sign-in or setup has finished and the backend has set the cookie. A
   * sign-in with a recovery code passes how many are left, for the notice after it.
   */
  markSignedIn: (recovery?: RecoverySignIn) => void;
  /** Set after a sign-in with a recovery code, until the owner dismisses the notice. */
  recoverySignIn: RecoverySignIn | null;
  dismissRecoverySignIn: () => void;
};

export type RecoverySignIn = { recoveryCodesLeft: number };

const SessionContext = createContext<Session>({
  state: "unknown",
  error: null,
  retry: () => {},
  markSignedIn: () => {},
  recoverySignIn: null,
  dismissRecoverySignIn: () => {},
});

export function useSession(): Session {
  return use(SessionContext);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>("unknown");
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    getSignInStatus().then(
      (status) => {
        if (live) setState(status);
      },
      (cause: unknown) => {
        if (!live) return;
        setError(cause);
        setState("unreachable");
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setState("unknown");
    setAttempt((count) => count + 1);
  }, []);

  const [recoverySignIn, setRecoverySignIn] = useState<RecoverySignIn | null>(null);

  const value = useMemo(
    () => ({
      state,
      error,
      retry,
      markSignedIn: (recovery?: RecoverySignIn) => {
        setRecoverySignIn(recovery ?? null);
        setState("signed-in");
      },
      recoverySignIn,
      dismissRecoverySignIn: () => setRecoverySignIn(null),
    }),
    [state, error, retry, recoverySignIn],
  );

  return <SessionContext value={value}>{children}</SessionContext>;
}

function SessionCheckFailed() {
  const { error, retry } = useSession();
  return (
    <Page>
      <ErrorState
        title={errorMessage(error, "session.check_error")}
        correlationId={errorCorrelationId(error)}
        onRetry={retry}
      />
    </Page>
  );
}

/** Wraps every signed-in screen: no session, no render — straight to sign-in or setup. */
export function RequireSession({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const pathname = usePathname();
  const search = useSearchParams().toString();

  // The app frame's own loading state, so the wait looks like every other one.
  if (state === "unknown") return <AppLoading />;
  // The server failed or did not answer: saying so beats a sign-in screen the user
  // has no reason to see, or a skeleton that never ends.
  if (state === "unreachable") return <SessionCheckFailed />;
  if (state === "setup-required") return <Navigate replace to={routes.setup()} />;
  if (state !== "signed-in") {
    return <Navigate replace to={routes.login(search ? `${pathname}?${search}` : pathname)} />;
  }
  return children;
}

/**
 * The mirror image on `/login`: an existing session never sees the password gate, and
 * a studio with no password goes to setup. The form shows straight away while the check
 * runs, and only a confirmed answer leaves: a slow or failing check must not hold the
 * one screen that works without it.
 */
export function RedirectIfSignedIn({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const requested = useSearchParams().get(RETURN_TO_PARAM);

  if (state === "signed-in") return <Navigate replace to={safeReturnTo(requested ?? undefined)} />;
  if (state === "setup-required") return <Navigate replace to={routes.setup()} />;
  return children;
}

/** `/setup` exists only while the studio has no password; afterwards it is sign-in. */
export function RequireSetup({ children }: { children: ReactNode }) {
  const { state } = useSession();

  if (state === "unknown") return <AppLoading />;
  if (state === "unreachable") return <SessionCheckFailed />;
  if (state === "signed-in") return <Navigate replace to={routes.workflows()} />;
  if (state !== "setup-required") return <Navigate replace to={routes.login()} />;
  return children;
}
