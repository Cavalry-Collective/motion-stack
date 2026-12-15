import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTarget, startTraining, terminateRun } from "@/services/training";
import type { Checkpoint, Run, TrainingTarget } from "@/services/training";
import { updateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";
import { renderRouted as render } from "@/test-utils";

import { TrainStage } from "./TrainStage";

const connectionsState = vi.hoisted(() => ({ runpod: true, planner: true }));
vi.mock("@/services/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/settings")>()),
  getSettings: vi.fn(async () => ({
    tokens: {},
    endpoints: {},
    defaults: {},
    connections: { ...connectionsState, plannerProvider: "grok" },
  })),
}));
vi.mock("@/services/training", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/training")>()),
  createTarget: vi.fn(),
  startTraining: vi.fn(),
  terminateRun: vi.fn(),
}));
vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  updateWorkflow: vi.fn(),
}));
vi.mock("./TestPanel", () => ({ TestPanel: () => <p>test panel</p> }));

const PARAMS = { epochs: 10, repeats: 10, network_dim: 16, alpha: 16, lr: 1e-4, resolution: 1024, batch_size: 1, scheduler: "constant", optimizer: "adamw8bit", precision: "bf16", save_every: 2 };
const CHECKPOINTS = [
  { id: "sdxl-1.0", pageUrl: "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0", display: "SDXL 1.0 base", family: "sdxl", base: true, note: null },
  { id: "example-sdxl-finetune", pageUrl: "https://civitai.com/models/100001", display: "Example SDXL fine-tune", family: "sdxl", base: false, note: null },
  { id: "flux-1-dev", pageUrl: "https://huggingface.co/black-forest-labs/FLUX.1-dev", display: "FLUX.1 dev", family: "flux", base: true, note: null },
] as Checkpoint[];

const state = vi.hoisted(() => ({
  targets: { status: "ready" as "loading" | "error" | "ready", targets: [] as unknown[], catalog: null as unknown, error: null as unknown },
  runs: [] as unknown[],
  runsStatus: "ready" as "loading" | "error" | "ready",
  runsError: null as unknown,
  reloadTargets: vi.fn(),
  reloadRuns: vi.fn(),
}));
vi.mock("../wizard/use-targets", () => ({ useTargets: () => ({ ...state.targets, reload: state.reloadTargets }) }));
const reviewNotes = vi.hoisted(() => ({ batches: [] as unknown[] }));
vi.mock("../wizard/use-previews", () => ({ usePreviews: () => ({ status: "ready", batches: reviewNotes.batches, error: null, reload: vi.fn() }) }));
vi.mock("../wizard/use-runs", () => ({ useRuns: () => ({ status: state.runsStatus, runs: state.runs, error: state.runsError, reload: state.reloadRuns }) }));

const target = (checkpointId: string, display: string): TrainingTarget =>
  ({ id: `target-${checkpointId}`, family: "sdxl", checkpointId, checkpointDisplay: display, params: PARAMS, outputName: `ava_${checkpointId}` }) as unknown as TrainingTarget;
const run = (status: Run["status"], overrides: Partial<Run> = {}) =>
  ({ id: `run-${status}`, targetId: "target-sdxl-1.0", runNumber: 1, status, progress: null, files: null, error: null, jobId: null, createdAt: "2026-10-25T10:00:00.000Z", updatedAt: "2026-10-25T10:10:00.000Z", ...overrides }) as Run;

const workflow = { id: "wf-1", name: "Ava", family: "sdxl", triggerWord: "ava_lora", itemSummary: { total: 20, captioned: 20, byStatus: {} } } as unknown as WorkflowDetail;
const shell = { applyWorkflow: vi.fn(), setSaveState: vi.fn(), refresh: vi.fn(async () => undefined) };

function Address() {
  return <span data-testid="address">{useLocation().pathname}</span>;
}

function renderStage(lora: WorkflowDetail = workflow) {
  return render(
    <Routes>
      <Route path="*" element={<><TrainStage workflow={lora} {...shell} /><Address /></>} />
    </Routes>,
    { route: "/w/wf-1/train" },
  );
}

const primary = () => screen.getAllByRole("button").find((button) => button.className.includes("bg-primary"))!;

beforeEach(() => {
  vi.clearAllMocks();
  state.targets = { status: "ready", targets: [], catalog: { data: CHECKPOINTS, defaults: { sdxl: PARAMS, flux: PARAMS, krea: PARAMS } }, error: null };
  state.runs = [];
  state.runsStatus = "ready";
  state.runsError = null;
  vi.mocked(updateWorkflow).mockImplementation(async (id, patch) => ({ id, ...patch }) as unknown as Workflow);
});

describe("TrainStage", () => {
  it("offers only the family's checkpoints, one at a time, names the choice on the primary action, and keeps an optional test prompt", async () => {
    const { unmount } = renderStage();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Open Example SDXL fine-tune on Civitai" }).getAttribute("href")).toBe(
      "https://civitai.com/models/100001",
    );
    expect(primary().textContent).toBe("Pick a checkpoint");
    expect(primary().matches(":disabled")).toBe(true);

    // The checkpoint's link out opens its page without choosing it; its name chooses it.
    await userEvent.setup().click(screen.getByRole("link", { name: "Open Example SDXL fine-tune on Civitai" }));
    expect(createTarget).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByText("Example SDXL fine-tune"));
    expect(createTarget).toHaveBeenCalledWith("wf-1", { checkpoint_id: "example-sdxl-finetune" });
    unmount();

    state.targets.targets = [target("sdxl-1.0", "SDXL 1.0 base")];
    const { unmount: unmount2 } = renderStage();
    expect(screen.getByRole("radio", { name: "SDXL 1.0 base" })).toHaveProperty("checked", true);
    expect(screen.getByRole("button", { name: "Train for SDXL 1.0 base" })).toBe(primary());
    vi.mocked(startTraining).mockReturnValue(new Promise(() => {}));
    await userEvent.setup().click(primary());
    expect(startTraining).toHaveBeenCalledWith("wf-1", { target_ids: ["target-sdxl-1.0"] });
    // While it starts, the button spins but keeps its words, so it keeps its width.
    expect(primary().getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("button", { name: "Train for SDXL 1.0 base" })).toBe(primary());
    unmount2();

    // The post-training test renders the first caption unless the creator writes their
    // own prompt, in the same box as Review's, plus one unseen setting; Reset goes back to the caption.
    const user = userEvent.setup();
    const unmount3 = renderStage({ ...workflow, testPrompt: null, testPromptDefault: "ava_lora, portrait", testPromptNewSetting: "ava_lora, at a night market" } as WorkflowDetail).unmount;
    expect(screen.getByRole("heading", { name: "Post-training image test · optional" })).toBeTruthy();
    // The second prompt every version renders is shown beside it, so Review's rows match.
    expect(screen.getByText("ava_lora, at a night market")).toBeTruthy();
    const prompt = screen.getByRole("textbox", { name: "Image prompt" });
    expect(prompt.getAttribute("placeholder")).toBe("ava_lora, portrait");
    expect(screen.getByRole("button", { name: "Create prompt from image" })).toBeTruthy();
    await user.type(prompt, "ava_lora on a beach");
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { test_prompt: "ava_lora on a beach" }), { timeout: 2000 });
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect((prompt as HTMLTextAreaElement).value).toBe("");
    await waitFor(() => expect(updateWorkflow).toHaveBeenLastCalledWith("wf-1", { test_prompt: null }), { timeout: 2000 });
    unmount3();

    // With no RunPod key, training cannot start; the action opens RunPod's connection instead.
    connectionsState.runpod = false;
    try {
      renderStage();
      const connect = await screen.findByRole("link", { name: "Connect RunPod" });
      expect(connect.getAttribute("href")).toBe("/settings?section=connections&platform=runpod&from=%2Fw%2Fwf-1%2Ftrain");
      expect(screen.queryByRole("button", { name: /^Train for/ })).toBeNull();
    } finally {
      connectionsState.runpod = true;
    }
  });

  it("shows a clicked checkpoint as chosen at once, and lets it go if the save fails", async () => {
    let answer: { reject: (cause: unknown) => void } = { reject: () => {} };
    vi.mocked(createTarget).mockReturnValue(new Promise((_, reject) => (answer = { reject })));
    renderStage();

    await userEvent.setup().click(screen.getByRole("radio", { name: "Example SDXL fine-tune" }));
    expect(screen.getByRole("radio", { name: "Example SDXL fine-tune" })).toHaveProperty("checked", true);

    answer.reject(new Error("offline"));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Example SDXL fine-tune" })).toHaveProperty("checked", false));
  });

  it("shows progress while training, and Stop ends it so the checkpoint can be chosen again", async () => {
    const user = userEvent.setup();
    state.targets.targets = [target("sdxl-1.0", "SDXL 1.0 base")];
    state.runs = [run("running", { progress: { pct: 25 } })];
    const { unmount } = renderStage();
    // The checkpoint's own line carries the progress on a phone, where the Status column is hidden.
    const chosenCell = screen.getByText("SDXL 1.0 base").closest("td")!;
    expect(within(chosenCell).getByText("25% · ~30 min left")).toBeTruthy();
    expect(within(chosenCell).getByRole("progressbar")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Example SDXL fine-tune" }).matches(":disabled")).toBe(true);
    // The header carries the same progress as text beside Stop, its only button.
    const headerActions = screen.getByRole("button", { name: "Stop training" }).parentElement!;
    expect(within(headerActions).getByText("25% · ~30 min left")).toBeTruthy();
    expect(within(headerActions).getAllByRole("button")).toHaveLength(1);
    unmount();

    // Before any training step, the run says where the GPU worker is, in the header and the table alike.
    for (const [runState, overrides, line] of [
      ["queued", {}, /^Waiting for a GPU \(/],
      ["running", { progress: { phase: "start" } }, /^GPU worker started$/],
      ["running", { progress: { phase: "download" } }, /^Downloading the model and files$/],
      ["running", { progress: { phase: "train", pct: 0, epoch: 0, total: 10 } }, /^Loading the model$/],
      ["running", { progress: { phase: "train", pct: 30, epoch: 3, total: 10, etaSeconds: 420 } }, /^Epoch 3 of 10 · 30% · ~7 min left$/],
      ["running", { progress: { phase: "upload" } }, /^Saving the results$/],
    ] as const) {
      state.runs = [run(runState, overrides as Partial<Run>)];
      const stage = renderStage();
      expect(within(screen.getByText("SDXL 1.0 base").closest("td")!).getByText(line)).toBeTruthy();
      expect(within(screen.getByRole("button", { name: "Stop training" }).parentElement!).getByText(line)).toBeTruthy();
      stage.unmount();
    }

    state.runs = [run("running", { progress: { pct: 25 } })];
    renderStage();
    await user.click(screen.getByRole("button", { name: "Stop training" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("The run ends now and nothing from it is kept. Training again starts from the beginning.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Stop training" }));
    expect(terminateRun).toHaveBeenCalledWith("run-running");
    expect(shell.setSaveState).not.toHaveBeenCalled();
    cleanup();

    state.runs = [run("terminated")];
    const stopped = renderStage();
    expect(screen.getAllByText("Stopped").length).toBeGreaterThan(0);
    expect(screen.getByRole("radio", { name: "Example SDXL fine-tune" }).matches(":disabled")).toBe(false);
    // After a stopped or failed run, the primary action says it trains again.
    expect(primary().textContent).toBe("Train again");
    stopped.unmount();

    state.runs = [run("failed", { error: "inference_failed: CUDA out of memory" })];
    renderStage();
    expect(primary().textContent).toBe("Train again");
    const failure = screen.getAllByText(/^The GPU ran out of memory/)[0];
    expect(failure.textContent).toBe("The GPU ran out of memory. Train again; if it fails twice, lower the resolution in Training parameters.");
    // The place it names is a link to the same settings as the table's own link.
    expect(within(failure).getByRole("link", { name: "Training parameters" }).getAttribute("href")).toBe(
      screen.getAllByRole("link", { name: "Training parameters" })[0].getAttribute("href"),
    );
    expect(screen.queryByText(/CUDA/)).toBe(null);
  });

  it("moves on to Review once trained, saying so next to the button when that fails, or trains again with the notes from Review in view", async () => {
    const user = userEvent.setup();
    state.targets.targets = [target("sdxl-1.0", "SDXL 1.0 base")];
    // A run that finishes while the screen is open re-reads the LoRA, so the stage
    // rail marks Train done without a reload.
    state.runs = [run("running")];
    const training = renderStage();
    state.runs = [run("succeeded")];
    await act(async () => training.router.navigate("/w/wf-1/train?poll"));
    expect(shell.refresh).toHaveBeenCalledTimes(1);
    training.unmount();

    // The thumbs-down and notes left on Review sit above Train again; a thumbs-up does not.
    reviewNotes.batches = [
      {
        id: "batch-1",
        ratings: [
          { pathname: "r0.png", rating: 1, feedback: null },
          { pathname: "r2.png", rating: -1, feedback: "face too soft" },
        ],
        results: { renders: [0.6, 0.8, 1.0].map((weight, index) => ({ pathname: `r${index}.png`, url: `/r${index}.png`, lora_weight: weight })) },
      },
    ];
    vi.mocked(updateWorkflow).mockRejectedValueOnce(new Error("offline"));
    renderStage();
    expect(screen.getAllByText("Trained").length).toBeGreaterThan(0);
    const notes = screen.getByRole("heading", { name: "Your notes from Review" }).closest("div")!.parentElement!;
    expect(within(notes).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Weight 1.0 · Thumbs downface too soft"]);
    // Rendering lives on the Review stage, not here.
    expect(screen.queryByText("test panel")).toBe(null);

    await user.click(screen.getByRole("button", { name: "Continue to review" }));
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't move on to review.Try again");
    expect(failure.parentElement!.contains(screen.getByRole("button", { name: "Continue to review" }))).toBe(true);
    expect(shell.setSaveState).not.toHaveBeenCalled();

    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "preview" });
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/test"));
    cleanup();

    // Once trained, the same checkpoint can train again from here, after a confirm, since
    // it spends GPU credit. Continue to review stays the one primary action.
    renderStage();
    const again = screen.getByRole("button", { name: "Train again" });
    expect(again.className.includes("bg-primary")).toBe(false);
    expect(primary().textContent).toBe("Continue to review");
    await user.click(again);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/same dataset and checkpoint/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Train again" }));
    await waitFor(() => expect(startTraining).toHaveBeenCalledWith("wf-1", { target_ids: ["target-sdxl-1.0"] }));
  });

  it("shows a LoRA from before one checkpoint per LoRA on its first target, naming the others", () => {
    state.targets.targets = [target("sdxl-1.0", "SDXL 1.0 base"), target("example-sdxl-finetune", "Example SDXL fine-tune")];
    renderStage();
    expect(screen.getByText("Also trained on this LoRA before: Example SDXL fine-tune")).toBeTruthy();
    for (const radio of screen.getAllByRole("radio")) expect(radio.matches(":disabled")).toBe(true);
  });

  it("draws the table's place while loading, and a retry when the checkpoints cannot load", async () => {
    state.targets = { status: "loading", targets: [], catalog: null, error: null };
    const { unmount } = renderStage();
    expect(screen.getByRole("heading", { name: "Checkpoints" })).toBeTruthy();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    unmount();

    state.targets = { status: "error", targets: [], catalog: null, error: new Error("boom") };
    renderStage();
    expect(within(screen.getByRole("heading", { name: "Checkpoints" }).closest("div")!.parentElement!).getByText("Couldn't load the checkpoints.")).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: /try again/i }));
    expect(state.reloadTargets).toHaveBeenCalled();
  });

  it("offers no Train action until the runs are known, and a retry when they cannot load", async () => {
    state.targets.targets = [target("sdxl-1.0", "SDXL 1.0 base")];
    state.runsStatus = "loading";
    const { unmount } = renderStage();
    expect(screen.queryByRole("button", { name: /^Train for/ })).toBe(null);
    unmount();

    state.runsStatus = "error";
    state.runsError = new Error("boom");
    renderStage();
    expect(screen.getByText("Couldn't load this LoRA's training runs, so its status is unknown.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Train for/ })).toBe(null);
    for (const radio of screen.getAllByRole("radio")) expect(radio.matches(":disabled")).toBe(true);
    await userEvent.setup().click(screen.getByRole("button", { name: /try again/i }));
    expect(state.reloadRuns).toHaveBeenCalled();
  });
});
