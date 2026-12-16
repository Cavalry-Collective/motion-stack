import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import type { ReactNode } from "react";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { shipRun, startTraining } from "@/services/training";
import type { Run, TrainingTarget } from "@/services/training";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";
import { renderRouted as render } from "@/test-utils";

import { ReviewStage } from "./ReviewStage";

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  updateWorkflow: vi.fn(),
}));
vi.mock("@/services/training", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/training")>()),
  startTraining: vi.fn(),
  shipRun: vi.fn(),
}));
const panel = vi.hoisted(() => ({ notes: { notes: 0, thumbsDown: 0 }, unrated: 0, total: 0 }));
vi.mock("./TestPanel", () => ({
  TestPanel: ({
    decision,
    onThumbsUp,
    versions,
    onShip,
    onSummary,
  }: {
    decision?: (notes: { notes: number; thumbsDown: number }) => ReactNode;
    onThumbsUp?: (weight: number) => void;
    versions?: { runId: string; runNumber: number }[];
    onShip?: (runId: string | null, epoch: number | null) => Promise<void>;
    onSummary?: (summary: { notes: number; thumbsDown: number; unrated: number; total: number }) => void;
  }) => {
    useEffect(() => onSummary?.({ ...panel.notes, unrated: panel.unrated, total: panel.total }), [onSummary]);
    return (
    <>
      <p>test panel</p>
      <p>{`versions ${(versions ?? []).map((version) => version.runNumber).join(",")}`}</p>
      <button type="button" onClick={() => void onShip?.("run-1", null)}>
        ship version 1
      </button>
      <button type="button" onClick={() => onThumbsUp?.(0.6)}>
        thumbs up at 0.6
      </button>
      {decision?.(panel.notes)}
    </>
    );
  },
}));

const state = vi.hoisted(() => ({ targets: [] as unknown[], runs: [] as unknown[] }));
vi.mock("../wizard/use-targets", () => ({
  useTargets: () => ({ status: "ready", targets: state.targets, catalog: null, error: null, reload: vi.fn() }),
}));
vi.mock("../wizard/use-runs", () => ({
  useRuns: () => ({ status: "ready", runs: state.runs, error: null, reload: vi.fn() }),
}));

const target = { id: "target-1", family: "sdxl", checkpointId: "sdxl-1.0", checkpointDisplay: "SDXL 1.0 base" } as TrainingTarget;
const run = (status: Run["status"], runNumber = 1) => ({ id: `run-${runNumber}`, targetId: "target-1", status, runNumber, createdAt: "" }) as Run;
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
  panel.unrated = 0;
  panel.total = 0;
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

    // The verdict sits under the results: the weight, and the two ways on. Listing images are picked on Publish.
    expect(screen.getByRole("heading", { name: "Looks like Ava" })).toBeTruthy();
    expect(screen.queryByText(/go on the listing/)).toBe(null);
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

    // Continue to publish leads the header, with Train again beside it as the secondary action.
    const header = screen.getByRole("heading", { name: "Review", level: 1 }).closest("header") ?? document.body;
    expect(within(header).getByRole("button", { name: "Continue to publish" }).className).toContain("bg-primary");
    expect(within(header).getByRole("button", { name: "Train again" }).className).not.toContain("bg-primary");
    vi.mocked(updateWorkflow).mockRejectedValueOnce(new Error("offline"));

    await user.click(screen.getByRole("button", { name: "Continue to publish" }));
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't move on to publishing.Try again");

    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "deliver" });
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/publish"));
  });

  it("keeps each finished run as a version, ships the one picked, and trains the next version from here with the notes", async () => {
    const user = userEvent.setup();
    state.runs = [run("succeeded", 1), run("failed", 2), run("succeeded", 3)];
    panel.notes = { notes: 1, thumbsDown: 2 };
    panel.unrated = 3;
    renderStage();
    // Only finished runs are versions, newest first.
    expect(screen.getByText("versions 3,1")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "ship version 1" }));
    expect(shipRun).toHaveBeenCalledWith("target-1", "run-1", null);

    expect(screen.getByText("Your 1 note and 2 thumbs-down go with the retrain.")).toBeTruthy();
    // Training again spends GPU credit, so it asks first; a failed start says so beside the button.
    vi.mocked(startTraining).mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("button", { name: "Retrain with my notes" }));
    // Renders left unrated tell the next version nothing, so the confirm says so first.
    let dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Train version 4?")).toBeTruthy();
    expect(within(dialog).getByText("3 renders are not rated yet. Rating each one tells the next version what to fix.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Train anyway" }));
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Try again");
    expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/test");

    await user.click(screen.getByRole("button", { name: "Retrain with my notes" }));
    dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Train anyway" }));
    expect(startTraining).toHaveBeenLastCalledWith("wf-1", { target_ids: ["target-1"] });
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/train"));
  });

  it("asks before moving on to Publish while renders are unrated, and stays to rate them", async () => {
    const user = userEvent.setup();
    state.runs = [run("succeeded")];
    panel.unrated = 1;
    panel.total = 4;
    renderStage();
    // The verdict says how far the rating has got.
    expect(screen.getByText("3 of 4 renders rated.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Continue to publish" }));
    let dialog = await screen.findByRole("alertdialog", { name: "Continue without rating every render?" });
    await user.click(within(dialog).getByRole("button", { name: "Rate them first" }));
    expect(updateWorkflow).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Continue to publish" }));
    dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Continue anyway" }));
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/publish"));
  });
});
