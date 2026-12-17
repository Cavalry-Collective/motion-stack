import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TOAST_DURATION_MS, TOAST_WITH_ACTION_DURATION_MS, ToastProvider, useToast } from "./Toast";
import type { ToastOptions } from "./Toast";

function Trigger({ message, options }: { message: string; options?: ToastOptions }) {
  const showToast = useToast();
  return (
    <button type="button" onClick={() => showToast(message, options)}>
      {`Show ${message}`}
    </button>
  );
}

function renderWithToasts(...messages: string[]) {
  return render(
    <ToastProvider label="Notification">
      {messages.map((message) => (
        <Trigger key={message} message={message} />
      ))}
    </ToastProvider>,
  );
}

const toastList = () => within(screen.getByRole("region", { name: /Notification/ })).queryAllByRole("listitem");

describe("Toast", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("announces the message in a polite live region", async () => {
    renderWithToasts("Renamed");

    fireEvent.click(screen.getByRole("button", { name: "Show Renamed" }));

    await waitFor(() => {
      const announcer = screen
        .getAllByRole("status")
        .find((element) => element.textContent?.includes("Renamed"));
      expect(announcer?.getAttribute("aria-live")).toBe("polite");
    });
    expect(toastList().map((item) => item.textContent)).toEqual(["Renamed"]);
  });

  it("dismisses itself after the display time", async () => {
    vi.useFakeTimers();
    renderWithToasts("Renamed");

    fireEvent.click(screen.getByRole("button", { name: "Show Renamed" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(toastList()).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOAST_DURATION_MS);
    });
    expect(toastList()).toHaveLength(0);
  });

  it("stacks at most three, dropping the oldest", async () => {
    renderWithToasts("One", "Two", "Three", "Four");

    for (const message of ["One", "Two", "Three", "Four"]) {
      fireEvent.click(screen.getByRole("button", { name: `Show ${message}` }));
    }

    await waitFor(() => expect(toastList()).toHaveLength(3));
    expect(toastList().map((item) => item.textContent)).toEqual(["Two", "Three", "Four"]);
  });

  it("runs its action instead of the close step, and the close step once it goes without it", async () => {
    vi.useFakeTimers();
    const onAction = vi.fn();
    const onClose = vi.fn();
    render(
      <ToastProvider label="Notification">
        <Trigger message="Removed" options={{ action: { label: "Undo", onAction }, onClose }} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show Removed" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(toastList()).toHaveLength(0);

    // Left alone, it stays longer than a plain toast, then closes and runs the close step.
    fireEvent.click(screen.getByRole("button", { name: "Show Removed" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOAST_DURATION_MS + 100);
    });
    expect(toastList()).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOAST_WITH_ACTION_DURATION_MS);
    });
    expect(toastList()).toHaveLength(0);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("presses an Undo action on Ctrl+Z or ⌘Z while it is open, outside a text field, and holds its time while focused", async () => {
    vi.useFakeTimers();
    const onAction = vi.fn();
    const onClose = vi.fn();
    render(
      <ToastProvider label="Notification">
        <input aria-label="Name" />
        <Trigger message="Removed" options={{ action: { label: "Undo", onAction, undo: true }, onClose }} />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show Removed" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    // In a text field the key undoes typing, not the removal.
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Name" }), { key: "z", ctrlKey: true });
    expect(onAction).not.toHaveBeenCalled();

    // Focus on the action holds the toast open past its time.
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.getAttribute("aria-keyshortcuts")).toBe("Control+Z Meta+Z");
    act(() => undo.focus());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TOAST_WITH_ACTION_DURATION_MS + 1000);
    });
    expect(toastList()).toHaveLength(1);

    fireEvent.keyDown(document.body, { key: "z", metaKey: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(toastList()).toHaveLength(0);
  });

  it("closes from the caller without running the close step", async () => {
    const onClose = vi.fn();
    let dismiss = () => {};
    function Caller() {
      const showToast = useToast();
      return (
        <button type="button" onClick={() => (dismiss = showToast("Removed", { onClose }))}>
          Show
        </button>
      );
    }
    render(
      <ToastProvider label="Notification">
        <Caller />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    await waitFor(() => expect(toastList()).toHaveLength(1));
    act(() => dismiss());
    await waitFor(() => expect(toastList()).toHaveLength(0));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("refuses to run outside its provider, so a missing mount fails loudly", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Trigger message="Orphan" />)).toThrow(/ToastProvider/);
  });
});
