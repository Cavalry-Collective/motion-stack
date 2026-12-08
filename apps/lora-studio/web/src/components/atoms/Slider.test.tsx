import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Slider } from "./Slider";

function Harness({
  initial = 50,
  onValueChange,
  onValueCommit,
}: {
  initial?: number;
  onValueChange?: (value: number) => void;
  onValueCommit?: (value: number) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <Slider
      aria-label="Composition"
      value={value}
      min={0}
      max={100}
      step={5}
      ticks={["Face", "Balanced", "Body"]}
      getAriaValueText={(current) => `${current}% body`}
      onValueChange={(next) => {
        setValue(next);
        onValueChange?.(next);
      }}
      onValueCommit={onValueCommit}
    />
  );
}

const rangeOf = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-slot='range']");

describe("Slider keyboard", () => {
  it("steps by `step` on the arrow keys and jumps to the ends on Home and End", () => {
    render(<Harness />);
    const thumb = screen.getByRole("slider", { name: "Composition" });

    fireEvent.keyDown(thumb, { key: "ArrowRight" });
    expect(thumb.getAttribute("aria-valuenow")).toBe("55");

    fireEvent.keyDown(thumb, { key: "ArrowLeft" });
    fireEvent.keyDown(thumb, { key: "ArrowLeft" });
    expect(thumb.getAttribute("aria-valuenow")).toBe("45");

    fireEvent.keyDown(thumb, { key: "End" });
    expect(thumb.getAttribute("aria-valuenow")).toBe("100");

    fireEvent.keyDown(thumb, { key: "Home" });
    expect(thumb.getAttribute("aria-valuenow")).toBe("0");
  });

  it("announces the formatted value through aria-valuetext", () => {
    render(<Harness initial={30} />);
    const thumb = screen.getByRole("slider", { name: "Composition" });

    expect(thumb.getAttribute("aria-valuetext")).toBe("30% body");
    fireEvent.keyDown(thumb, { key: "ArrowRight" });
    expect(thumb.getAttribute("aria-valuetext")).toBe("35% body");
  });

  it("is not focusable and says so when disabled", () => {
    render(<Slider aria-label="Weight" value={0.5} max={1} step={0.05} disabled onValueChange={() => {}} />);
    const thumb = screen.getByRole("slider", { name: "Weight" });

    expect(thumb.getAttribute("aria-disabled")).toBe("true");
    expect(thumb.hasAttribute("tabindex")).toBe(false);
  });
});

describe("Slider filled track", () => {
  it("fills the track up to the current value", () => {
    const { container } = render(<Harness initial={30} />);

    expect(rangeOf(container)?.style.left).toBe("0%");
    expect(rangeOf(container)?.style.right).toBe("70%");

    fireEvent.keyDown(screen.getByRole("slider"), { key: "End" });
    expect(rangeOf(container)?.style.right).toBe("0%");
  });

  it("draws the tick labels under the track without adding them to the accessibility tree", () => {
    render(<Harness />);

    const face = screen.getByText("Face");
    expect(screen.getByText("Balanced")).toBeTruthy();
    expect(screen.getByText("Body")).toBeTruthy();
    expect(face.closest("[aria-hidden='true']")).not.toBeNull();
  });
});

describe("Slider pointer drag", () => {
  // jsdom has no layout and no pointer capture; give the track a 100px box at x=0 so a
  // clientX maps straight onto the 0–100 scale.
  beforeEach(() => {
    // Without a PointerEvent constructor, fireEvent builds a plain Event and drops
    // clientX and pointerId; a MouseEvent subclass carries both.
    if (typeof window.PointerEvent === "undefined") {
      class TestPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init);
          this.pointerId = init.pointerId ?? 0;
        }
      }
      vi.stubGlobal("PointerEvent", TestPointerEvent);
    }
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 20,
      width: 100,
      height: 20,
      toJSON: () => ({}),
    });
    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.releasePointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reports every position while dragging and commits once on release", () => {
    const onValueChange = vi.fn();
    const onValueCommit = vi.fn();
    const { container } = render(<Harness onValueChange={onValueChange} onValueCommit={onValueCommit} />);
    const track = rangeOf(container)?.parentElement as HTMLElement;

    fireEvent.pointerDown(track, { pointerId: 1, button: 0, clientX: 20 });
    fireEvent.pointerMove(track, { pointerId: 1, clientX: 60 });
    fireEvent.pointerMove(track, { pointerId: 1, clientX: 80 });

    expect(onValueChange.mock.calls.map(([value]) => value)).toEqual([20, 60, 80]);
    expect(onValueCommit).not.toHaveBeenCalled();

    fireEvent.pointerUp(track, { pointerId: 1, clientX: 80 });
    expect(onValueCommit).toHaveBeenCalledTimes(1);
    expect(onValueCommit).toHaveBeenCalledWith(80);
    expect(screen.getByRole("slider").getAttribute("aria-valuenow")).toBe("80");
  });
});
