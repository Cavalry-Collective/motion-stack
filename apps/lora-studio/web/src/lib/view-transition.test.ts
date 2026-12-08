import { afterEach, describe, expect, it, vi } from "vitest";

import { runViewTransition } from "./view-transition";

type TransitionDocument = { startViewTransition?: unknown };

describe("runViewTransition", () => {
  afterEach(() => {
    delete (document as TransitionDocument).startViewTransition;
  });

  it("applies the update at once where the browser has no view transitions", () => {
    const update = vi.fn();

    expect(runViewTransition(update)).toBeNull();
    expect(update).toHaveBeenCalledOnce();
  });

  it("runs the update inside the transition and swallows a skipped transition's rejection", async () => {
    const update = vi.fn();
    const skipped = Promise.reject(new DOMException("Skipped", "AbortError"));
    const transition = { ready: skipped, finished: Promise.resolve(), updateCallbackDone: Promise.resolve() };
    const start = vi.fn((callback: () => void) => {
      callback();
      return transition;
    });
    Object.defineProperty(document, "startViewTransition", { value: start, configurable: true });

    expect(runViewTransition(update)).toBe(transition);
    expect(start).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledOnce();
    await expect(skipped).rejects.toThrow("Skipped");
  });
});
