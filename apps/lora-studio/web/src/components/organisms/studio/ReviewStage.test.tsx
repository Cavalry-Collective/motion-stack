import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Run, TrainingTarget } from "@/services/training";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";
import { renderRouted as render } from "@/test-utils";

import { ReviewStage } from "./ReviewStage";

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  updateWorkflow: vi.fn(),
}));
const panel = vi.hoisted(() => ({ notes: { notes: 0, thumbsDown: 0 } }));
vi.mock("./TestPanel", () => ({
  TestPanel: ({
    decision,
    onThumbsUp,
  }: {
    decision?: (picked: number, notes: { notes: number; thumbsDown: number }) => ReactNode;
    onThumbsUp?: (weight: number) => void;
  }) => (
    <>
      <p>test panel</p>
      <button type="button" onClick={() => onThumbsUp?.(0.6)}>
        thumbs up at 0.6
      </button>
      {decision?.(2, panel.notes)}
    </>
  ),
}));

const state = vi.hoisted(() => ({ targets: [] as unknown[], runs: [] as unknown[] }));
vi.mock("../wizard/use-targets", () => ({
  useTargets: () => ({ status: "ready", targets: state.targets, catalog: null, error: null, reload: vi.fn() }),
}));
vi.mock("../wizard/use-runs", () => ({
  useRuns: () => ({ status: "ready", runs: state.runs, error: null, reload: vi.fn() }),
}));

const target = { id: "target-1", family: "sdxl", checkpointId: "sdxl-1.0", checkpointDisplay: "SDXL 1.0 base" } as TrainingTarget;
const run = (status: Run["status"]) => ({ id: `run-${status}`, targetId: "target-1", status }) as Run;
const workflow = { id: "wf-1", name: "Ava", triggerWord: "ava_lora", recommendedWeight: null as number | null } as unknown as WorkflowDetail;
const applyWorkflow = vi.fn();

function Address() {
  return <span data-testid="address">{useLocation().pathname}</span>;
}

function renderStage() {
  return render(
    <Routes>
      <Route path="*" element={<><ReviewStage workflow={workflow} applyWorkflow={applyWorkflow} /><Address /></>} />
    </Routes>,
    { route: "/w/wf-1/test" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  state.targets = [target];
  state.runs = [];
  panel.notes = { notes: 0, thumbsDown: 0 };
  vi.mocked(updateWorkflow).mockImplementation(async (id, patch) => ({ id, ...patch }) as unknown as Workflow);
});

describe("ReviewStage", () => {
  it("asks for a training run before it can render", () => {
    renderStage();
    expect(screen.getByText("Train the LoRA first")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Train" }).getAttribute("href")).toBe("/w/wf-1/train");
    expect(screen.queryByText("test panel")).toBe(null);
    expect(screen.queryByRole("button", { name: "Continue to publish" })).toBe(null);
  });

  it("renders the trained LoRA, records the recommended weight, and continues to Publish, saying so next to the button when that fails", async () => {
    const user = userEvent.setup();
    state.runs = [run("succeeded")];
    const { unmount } = renderStage();
    // With no weight chosen yet, the first thumbs-up suggests its weight.
    await user.click(screen.getByRole("button", { name: "thumbs up at 0.6" }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { recommended_weight: 0.6 });
    unmount();
    vi.mocked(updateWorkflow).mockClear();
    renderStage();
    expect(screen.getByRole("heading", { name: "Review", level: 1 })).toBeTruthy();
    expect(screen.getByText("test panel")).toBeTruthy();

    // The verdict sits under the results: the listing count, the weight, and the two ways on.
    expect(screen.getByRole("heading", { name: "Looks like Ava" })).toBeTruthy();
    expect(screen.getByText("2 images go on the listing.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Train again" }).getAttribute("href")).toBe("/w/wf-1/train");
    const weights = screen.getByRole("radiogroup", { name: "Recommended weight" });
    expect(within(weights).getAllByRole("radio").map((radio) => radio.getAttribute("aria-checked"))).toEqual(["false", "false", "false"]);
    vi.mocked(updateWorkflow).mockResolvedValueOnce({ ...workflow, recommendedWeight: 0.8 } as unknown as Workflow);
    await user.click(within(weights).getByRole("radio", { name: "0.8" }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { recommended_weight: 0.8 });
    expect(applyWorkflow).toHaveBeenCalledWith(expect.objectContaining({ recommendedWeight: 0.8 }));

    // A thumbs-up never replaces a weight the creator chose.
    vi.mocked(updateWorkflow).mockClear();
    workflow.recommendedWeight = 0.8;
    await user.click(screen.getByRole("button", { name: "thumbs up at 0.6" }));
    expect(updateWorkflow).not.toHaveBeenCalled();
    workflow.recommendedWeight = null;

    vi.mocked(updateWorkflow).mockRejectedValueOnce(new Error("offline"));

    await user.click(screen.getByRole("button", { name: "Continue to publish" }));
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't move on to publishing.Try again");

    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "deliver" });
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/publish"));
  });

  it("takes the creator's notes and thumbs-down to Train for the retrain", () => {
    state.runs = [run("succeeded")];
    panel.notes = { notes: 1, thumbsDown: 2 };
    renderStage();
    expect(screen.getByText("Your 1 note and 2 thumbs-down go with the retrain.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Retrain with my notes" }).getAttribute("href")).toBe("/w/wf-1/train");
  });
});
