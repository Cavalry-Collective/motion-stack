import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { SegmentedControl } from "./SegmentedControl";

type Family = "sdxl" | "flux" | "krea";

const OPTIONS = [
  { value: "sdxl", label: "SDXL" },
  { value: "flux", label: "Flux" },
  { value: "krea", label: "Krea", disabled: true },
] as const;

function Harness({ onValueChange }: { onValueChange?: (value: Family) => void }) {
  const [value, setValue] = useState<Family>("sdxl");
  return (
    <SegmentedControl
      label="Family"
      options={OPTIONS}
      value={value}
      onValueChange={(next) => {
        setValue(next);
        onValueChange?.(next);
      }}
    />
  );
}

/**
 * Radix ToggleGroup in single mode exposes the exclusive choice as a radio group, so the
 * selected state is announced through `aria-checked` rather than `aria-pressed`.
 */
describe("SegmentedControl", () => {
  it("names the group and marks exactly one option as selected", () => {
    render(<Harness />);

    expect(screen.getByRole("radiogroup", { name: "Family" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "SDXL" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Flux" }).getAttribute("aria-checked")).toBe("false");
  });

  it("selects an option on click and reports it", () => {
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);

    fireEvent.click(screen.getByRole("radio", { name: "Flux" }));

    expect(onValueChange).toHaveBeenCalledWith("flux");
    expect(screen.getByRole("radio", { name: "Flux" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "SDXL" }).getAttribute("aria-checked")).toBe("false");
  });

  it("keeps the current choice when the selected option is clicked again", () => {
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);

    fireEvent.click(screen.getByRole("radio", { name: "SDXL" }));

    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: "SDXL" }).getAttribute("aria-checked")).toBe("true");
  });

  it("moves focus between options with the arrow keys, skipping a disabled one", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const sdxl = screen.getByRole("radio", { name: "SDXL" });
    const flux = screen.getByRole("radio", { name: "Flux" });

    // Tab enters the group on the selected option only (roving tabindex).
    await user.tab();
    expect(document.activeElement).toBe(sdxl);

    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(document.activeElement).toBe(flux));

    // Krea is disabled, so the roving focus wraps past it to the first option.
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(document.activeElement).toBe(sdxl));

    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(document.activeElement).toBe(flux));
  });

  it("does not select a disabled option", () => {
    const onValueChange = vi.fn();
    render(<Harness onValueChange={onValueChange} />);
    const krea = screen.getByRole("radio", { name: "Krea" });

    expect((krea as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(krea);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("raises the selected option on one card thumb that moves to each new choice, never in the primary colour", () => {
    // jsdom lays nothing out, so each option reports a place from its label.
    const places: Record<string, { left: number; width: number }> = {
      SDXL: { left: 4, width: 60 },
      Flux: { left: 64, width: 48 },
      Krea: { left: 112, width: 52 },
    };
    const placeOf = (element: HTMLElement) => places[element.textContent ?? ""] ?? { left: 0, width: 0 };
    const left = vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      return placeOf(this).left;
    });
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return placeOf(this).width;
    });
    try {
      const { container } = render(<Harness />);
      const thumb = container.querySelector<HTMLElement>('[aria-hidden="true"]');
      expect(thumb?.className).toContain("bg-card");
      expect(thumb?.className).toContain("shadow-1");
      expect(thumb?.className.includes("primary")).toBe(false);
      expect(thumb?.style.width).toBe("60px");
      expect(thumb?.style.translate).toBe("4px 0px");

      fireEvent.click(screen.getByRole("radio", { name: "Flux" }));
      expect(thumb?.style.width).toBe("48px");
      expect(thumb?.style.translate).toBe("64px 0px");
    } finally {
      left.mockRestore();
      width.mockRestore();
    }
  });
});
