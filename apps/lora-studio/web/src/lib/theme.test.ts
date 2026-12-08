import { beforeEach, describe, expect, it, vi } from "vitest";

import { getThemePreference, initTheme, setThemePreference } from "./theme";

type SchemeListener = () => void;

/** jsdom has no matchMedia; this stub lets a test flip the OS scheme live. */
function stubMatchMedia(initialDark: boolean) {
  const listeners = new Set<SchemeListener>();
  let matches = initialDark;

  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      get matches() {
        return matches;
      },
      addEventListener: (_type: string, listener: SchemeListener) => listeners.add(listener),
      removeEventListener: (_type: string, listener: SchemeListener) =>
        listeners.delete(listener),
    })),
  );

  return {
    setOsDark(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  setThemePreference("auto");
  delete document.documentElement.dataset.theme;
});

describe("theme", () => {
  it("resolves auto against the OS scheme at boot", () => {
    stubMatchMedia(true);
    initTheme();

    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("an explicit preference wins over the OS scheme and persists", () => {
    stubMatchMedia(true);
    initTheme();
    setThemePreference("light");

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("lora-studio.theme")).toBe("light");
    expect(getThemePreference()).toBe("light");
  });

  it("auto keeps tracking the OS scheme as it changes", () => {
    const os = stubMatchMedia(false);
    initTheme();
    expect(document.documentElement.dataset.theme).toBe("light");

    os.setOsDark(true);
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("an OS change is ignored while an explicit preference is set", () => {
    const os = stubMatchMedia(false);
    initTheme();
    setThemePreference("light");

    os.setOsDark(true);
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("fades to a new scheme inside a view transition, and skips it when the colours stay", () => {
    stubMatchMedia(false);
    initTheme();
    let markDuringUpdate: string | undefined;
    const start = vi.fn((update: () => void) => {
      markDuringUpdate = document.documentElement.dataset.viewTransition;
      update();
      return { ready: Promise.resolve(), finished: Promise.resolve(), updateCallbackDone: Promise.resolve() };
    });
    Object.defineProperty(document, "startViewTransition", { value: start, configurable: true });

    setThemePreference("dark");
    expect(start).toHaveBeenCalledOnce();
    expect(markDuringUpdate).toBe("theme");
    expect(document.documentElement.dataset.theme).toBe("dark");

    // Auto resolves to light on this OS, and so does Light: only the first change repaints.
    setThemePreference("auto");
    setThemePreference("light");
    expect(start).toHaveBeenCalledTimes(2);
    delete (document as { startViewTransition?: unknown }).startViewTransition;
  });
});
