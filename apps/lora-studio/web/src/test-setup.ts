/**
 * Test-only globals jsdom does not provide. Radix measures its slider thumb (and other
 * sized parts) with ResizeObserver; jsdom has no layout, so a no-op observer is the
 * honest stand-in — nothing would ever be reported anyway.
 */
class NoLayoutResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

globalThis.ResizeObserver ??= NoLayoutResizeObserver;

// Radix Toast captures the pointer for its swipe-to-dismiss, and jsdom has no pointer
// capture. Pressing a toast's action (Undo) would otherwise throw after the press.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => undefined;
Element.prototype.releasePointerCapture ??= () => undefined;

// Stored screen answers live in a module and in localStorage, so one test's list would
// otherwise draw instantly in the next and hide its loading state.
import { afterEach } from "vitest";

import { clearResourceCache } from "@/lib/resource-cache";

afterEach(() => clearResourceCache());
