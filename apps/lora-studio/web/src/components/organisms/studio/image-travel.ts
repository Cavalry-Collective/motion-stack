import { runViewTransition } from "@/lib/view-transition";

/** The name the travelling picture carries in both places (styles/globals.css). */
export const IMAGE_FOCUS = "image-focus";

/** The drawer's picture, marked by ImageDrawer for the travel to find. */
export const DRAWER_IMAGE_SELECTOR = "[data-drawer-image]";

export function drawerImage(): HTMLImageElement | null {
  return document.querySelector<HTMLImageElement>(DRAWER_IMAGE_SELECTOR);
}

/** The picture inside a tile's button, if the tile shows one yet. */
export function tileImage(tile: HTMLElement | null): HTMLImageElement | null {
  return tile?.isConnected ? tile.querySelector("img") : null;
}

/**
 * Opens or closes the image drawer with the picked picture travelling between its tile
 * and the drawer. The picture `from` is named before the browser takes its "before"
 * snapshot; after the update the name moves to the picture `to` finds, once it has
 * decoded, so the "after" snapshot is not empty. The drawer opens from a tile's
 * thumbnail and shows the full image, which may not be in the cache yet.
 *
 * Without the View Transition API the update applies at once and nothing is named.
 */
export function travelImage(from: HTMLImageElement | null, to: () => HTMLImageElement | null, update: () => void) {
  if (typeof document.startViewTransition !== "function") {
    update();
    return;
  }
  let target: HTMLImageElement | null = null;
  if (from) from.style.viewTransitionName = IMAGE_FOCUS;
  const transition = runViewTransition(update, "in-screen", async () => {
    if (from) from.style.viewTransitionName = "";
    // A picture is only worth the travel if one stood in the place it left.
    target = from ? to() : null;
    if (!target) return;
    target.style.viewTransitionName = IMAGE_FOCUS;
    await target.decode().catch(() => {});
  });
  void transition?.finished
    .catch(() => {})
    .finally(() => {
      if (target) target.style.viewTransitionName = "";
    });
}
