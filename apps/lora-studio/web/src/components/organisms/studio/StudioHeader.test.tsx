import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { updateWorkflow } from "@/services/workflows";
import type { Workflow } from "@/services/workflows";
import { renderRouted as render } from "@/test-utils";

import { RailContext, StudioHeader } from "./StudioHeader";

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  updateWorkflow: vi.fn(),
}));

const updateWorkflowMock = vi.mocked(updateWorkflow);
const lora = { id: "wf-1", name: "Ava", type: "character" as const, family: "sdxl" as const };

beforeEach(() => vi.clearAllMocks());

function setup() {
  const setSaveState = vi.fn();
  const applyWorkflow = vi.fn();
  render(
    <StudioHeader workflow={lora} saveState="saved" setSaveState={setSaveState} applyWorkflow={applyWorkflow} />,
  );
  return { setSaveState, applyWorkflow, field: screen.getByRole("textbox", { name: "LoRA name" }) };
}

describe("StudioHeader", () => {
  it("shows the LoRA's name, its type and model, and the save state", () => {
    setup();
    // The way back is the stage rail's; the line does not repeat it.
    expect(screen.queryByRole("link", { name: "Your LoRAs" })).toBe(null);
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toBeTruthy();
    expect(screen.getByText("Character")).toBeTruthy();
    expect(screen.getByText("SDXL")).toBeTruthy();
    expect(screen.getByText("Saved")).toBeTruthy();
  });

  it("holds the same line on a LoRA not created yet, with nothing to edit, in the row and in the rail", () => {
    const { unmount } = render(
      <StudioHeader workflow={null} saveState="saving" setSaveState={vi.fn()} applyWorkflow={vi.fn()} />,
    );
    expect(screen.getByText("New LoRA")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBe(null);
    expect(screen.getByText("Saving…")).toBeTruthy();
    unmount();

    render(<RailContext workflow={null} checkpoint={null} saveState="saving" setSaveState={vi.fn()} applyWorkflow={vi.fn()} />);
    expect(screen.getByText("New LoRA")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBe(null);
    expect(screen.getByText("Saving…")).toBeTruthy();
  });

  it("keeps an edit open when focus leaves, saves on the tick and hands the saved workflow back", async () => {
    updateWorkflowMock.mockResolvedValue({ ...lora, name: "Ava v2" } as Workflow);
    const { field, applyWorkflow, setSaveState } = setup();
    const user = userEvent.setup();

    await user.clear(field);
    await user.type(field, "Ava v2");
    await user.tab();
    expect(updateWorkflowMock).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toBe("Ava v2");

    await user.click(screen.getByRole("button", { name: "Save name" }));

    await waitFor(() => expect(updateWorkflowMock).toHaveBeenCalledWith("wf-1", { name: "Ava v2" }));
    expect(applyWorkflow).toHaveBeenCalledWith(expect.objectContaining({ name: "Ava v2" }));
    expect(setSaveState).toHaveBeenLastCalledWith("saved");
  });

  it("puts the old name back on Escape without saving", async () => {
    const { field } = setup();
    const user = userEvent.setup();

    await user.clear(field);
    await user.type(field, "Something else{Escape}");

    await waitFor(() => expect((field as HTMLInputElement).value).toBe("Ava"));
    expect(updateWorkflowMock).not.toHaveBeenCalled();
  });

  it("restores the name and reports the error when the rename fails", async () => {
    updateWorkflowMock.mockRejectedValue(new Error("nope"));
    const { field, setSaveState } = setup();
    const user = userEvent.setup();

    await user.clear(field);
    await user.type(field, "Broken{Enter}");

    await waitFor(() => expect(setSaveState).toHaveBeenLastCalledWith("error"));
    expect((field as HTMLInputElement).value).toBe("Ava");
  });

  it("ignores a blank name", async () => {
    const { field } = setup();
    const user = userEvent.setup();

    await user.clear(field);
    await user.type(field, "{Enter}");

    expect(updateWorkflowMock).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toBe("Ava");
  });
});
