import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Dropzone } from "./Dropzone";

function drop(onFiles: (files: FileList) => void, disabled: boolean, busy = false) {
  render(
    <Dropzone title="Drop photos here" browseLabel="Browse files" inputLabel="Add a photo" accept="image/png" disabled={disabled} busy={busy} onFiles={onFiles} />,
  );
  const file = new File(["x"], "a.png", { type: "image/png" });
  fireEvent.drop(screen.getByText("Drop photos here").parentElement!, { dataTransfer: { files: [file] } });
}

describe("Dropzone", () => {
  it("hands dropped files over", () => {
    const onFiles = vi.fn();
    drop(onFiles, false);
    expect(onFiles).toHaveBeenCalledTimes(1);
  });

  it("ignores a drop while disabled, as its file picker does", () => {
    const onFiles = vi.fn();
    drop(onFiles, true);
    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.getByText("Browse files").getAttribute("aria-disabled")).toBe("true");
  });

  it("hands a pasted image over, and leaves a text paste alone", () => {
    const onFiles = vi.fn();
    render(
      <Dropzone title="Drop photos here" browseLabel="Browse files" inputLabel="Add a photo" accept="image/png" onFiles={onFiles} />,
    );
    const zone = screen.getByText("Drop photos here").parentElement!;
    const file = new File(["x"], "a.png", { type: "image/png" });
    fireEvent.paste(zone, { clipboardData: { files: [], items: [{ kind: "file", type: "image/png", getAsFile: () => file }] } });
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0][0][0].name).toBe("a.png");
    fireEvent.paste(zone, { clipboardData: { files: [], items: [{ kind: "string", type: "text/plain", getAsFile: () => null }] } });
    expect(onFiles).toHaveBeenCalledTimes(1);
  });

  it("takes no new files while an upload is in flight, and says it is busy without greying out", () => {
    const onFiles = vi.fn();
    drop(onFiles, false, true);
    expect(onFiles).not.toHaveBeenCalled();
    const button = screen.getByText("Browse files");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe(null);
    expect(screen.getByLabelText("Add a photo").matches(":disabled")).toBe(true);
  });
});
