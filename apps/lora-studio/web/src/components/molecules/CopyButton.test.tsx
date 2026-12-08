import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CopyButton } from "./CopyButton";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CopyButton", () => {
  it("puts the text on the clipboard and confirms on the button, then reads as a copy button again", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.useFakeTimers();
    render(<CopyButton text="ava_lora, portrait" label="Copy" copiedLabel="Copied" accessibleLabel="Copy Title" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy Title" })));
    expect(writeText).toHaveBeenCalledWith("ava_lora, portrait");
    expect(screen.getByText("Copied")).toBeTruthy();

    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText("Copy")).toBeTruthy();
  });

  it("tells the caller when the browser refuses the clipboard", async () => {
    const refused = new Error("denied");
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => Promise.reject(refused)) } });
    const onError = vi.fn();
    render(<CopyButton text="x" label="Copy" copiedLabel="Copied" onError={onError} />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(onError).toHaveBeenCalledWith(refused);
    expect(screen.queryByText("Copied")).toBe(null);
  });
});
