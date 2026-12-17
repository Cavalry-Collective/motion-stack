import { useCallback, useEffect, useMemo } from "react";
import type { AnchorHTMLAttributes, Ref } from "react";
import { Link as RouterLink, useBlocker, useLocation, useNavigate, useViewTransitionState } from "react-router";
import type { Blocker } from "react-router";

/**
 * THE ROUTER ADAPTER — the single module that knows which router the app runs on
 * (apps/lora-studio/web/CLAUDE.md "Cross-cutting concerns belong in shared hooks"). Every
 * component imports `Link` / `useRouter` / `usePathname` / `useSearchParams` from
 * here and from nowhere else, so swapping the router again is one file, not forty.
 *
 * The shapes deliberately mirror the ones the components already used, so the
 * Next → React Router move is an import line per file and nothing more.
 */

/** `href`, not react-router's `to` — the prop name every call site already passes. */
export function Link({
  href,
  replace,
  viewTransition,
  ...props
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string;
  replace?: boolean;
  viewTransition?: boolean;
  ref?: Ref<HTMLAnchorElement>;
}) {
  return <RouterLink to={href} replace={replace} viewTransition={viewTransition} {...props} />;
}

/**
 * Whether a view transition to `href` is running, so the one element that should carry
 * across (a LoRA's name) can take its view-transition-name only for that navigation.
 */
export function useTransitioningTo(href: string): boolean {
  return useViewTransitionState(href);
}

/**
 * `scroll: false` keeps the viewport where it is across a navigation — the option the
 * grids pass when a URL change is a view change rather than a new screen.
 *
 * `state` travels with the history entry and is read back with `useNavigationState`:
 * data the next screen would otherwise fetch again, never anything a link must carry.
 */
export type NavigateOptions = {
  scroll?: boolean;
  state?: unknown;
  /**
   * Runs the change inside the browser's View Transition API, where it has one, so named
   * elements carry across and the rest is cut as before (styles/globals.css). Only for a
   * move to a new screen, never for a URL change within one.
   */
  viewTransition?: boolean;
};

export type Router = {
  push: (href: string, options?: NavigateOptions) => void;
  replace: (href: string, options?: NavigateOptions) => void;
  /** One step back in history, as the browser's Back button does. */
  back: () => void;
};

/**
 * Imperative navigation. There is no `refresh()`: nothing renders on a server, so
 * there is no server-rendered chrome to re-fetch — a component that needs fresh data
 * re-runs its own service call.
 */
export function useRouter(): Router {
  const navigate = useNavigate();

  return useMemo(() => {
    const scroll = ({ scroll: reset, state, viewTransition }: NavigateOptions = {}) => ({
      preventScrollReset: reset === false,
      state,
      viewTransition,
    });

    return {
      push: (href: string, options?: NavigateOptions) => void navigate(href, scroll(options)),
      replace: (href: string, options?: NavigateOptions) =>
        void navigate(href, { replace: true, ...scroll(options) }),
      back: () => void navigate(-1),
    };
  }, [navigate]);
}

export function usePathname(): string {
  return useLocation().pathname;
}

/** Read-only, like the hook it replaces — writes go through `useRouter().replace`. */
export function useSearchParams(): URLSearchParams {
  const { search } = useLocation();
  return useMemo(() => new URLSearchParams(search), [search]);
}

/** The `state` the navigation that opened this entry passed, if any. */
export function useNavigationState<T>(): Partial<T> | null {
  const { state } = useLocation();
  return state && typeof state === "object" ? (state as Partial<T>) : null;
}

/**
 * The unsaved-changes guard (apps/lora-studio/web/CLAUDE.md "Forms"). While `active`, an in-app
 * navigation to another page is held, and the returned blocker reads "blocked" so the
 * caller can ask; it then calls `proceed()` or `reset()`. A change of query string on the
 * same page (a section or tab) is not held. Reload, closing the tab and the session-expiry
 * redirect get the browser's own leave prompt instead, the only one a page may show there.
 */
export function useLeaveGuard(active: boolean): Blocker {
  const shouldBlock = useCallback(
    ({ currentLocation, nextLocation }: { currentLocation: { pathname: string }; nextLocation: { pathname: string } }) =>
      active && currentLocation.pathname !== nextLocation.pathname,
    [active],
  );
  const blocker = useBlocker(shouldBlock);
  useUnloadWarning(active);
  return blocker;
}

/** While `active`, a reload or closing the tab gets the browser's own leave prompt. */
export function useUnloadWarning(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers show the prompt only when returnValue is set.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);
}
