import { flushSync } from "react-dom";

let inScreenTransitions = 0;

/**
 * Runs a React state update inside `document.startViewTransition` where the browser has
 * it, and applies it at once where it does not. The update is flushed synchronously, so
 * the browser's "after" snapshot holds the new state.
 *
 * Returns the transition, or null when none ran. A newer transition skips an unfinished
 * one, which rejects its `ready` with an AbortError; that is expected, so it is caught
 * here rather than surfacing as an unhandled rejection.
 *
 * `kind` marks what the transition is for. "in-screen" is a change inside one screen;
 * "theme" is a colour-scheme change, which fades the whole page instead.
 *
 * `settle` runs after the update and holds the "after" snapshot until it resolves, for a
 * change whose new state is not ready the moment React commits (an image to decode).
 *
 * styles/globals.css sets the timing, and reduced motion zeroes it.
 */
export function runViewTransition(
  update: () => void,
  kind: "in-screen" | "theme" = "in-screen",
  settle?: () => Promise<unknown>,
): ViewTransition | null {
  if (typeof document.startViewTransition !== "function") {
    update();
    return null;
  }
  // Marks the document with the kind, so the parts named only for a move between
  // screens (the studio's stage body) stay out of it (styles/globals.css).
  // Counted, because a newer transition skips an older one and the older one's end must
  // not clear the mark while the newer one runs.
  const root = document.documentElement;
  inScreenTransitions += 1;
  root.dataset.viewTransition = kind;
  const transition = document.startViewTransition(async () => {
    flushSync(update);
    await settle?.();
  });
  transition.ready.catch(() => {});
  void transition.finished
    .catch(() => {})
    .finally(() => {
      inScreenTransitions -= 1;
      if (inScreenTransitions === 0) delete root.dataset.viewTransition;
    });
  return transition;
}
