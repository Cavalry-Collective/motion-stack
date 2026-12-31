import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { rateRender, suggestPrompt } from "@/services/preview";
import type { PreviewBatch } from "@/services/preview";
import { createTarget, getRetrainProposal, shipRun, startTraining, terminateRun } from "@/services/training";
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
  shipRun: vi.fn(),
  getRetrainProposal: vi.fn(),
}));
vi.mock("@/services/preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/preview")>()),
  rateRender: vi.fn(async () => undefined),
  suggestPrompt: vi.fn(async () => "ava_lora, standing at a station"),
}));
vi.mock("./reference-image", () => ({
  readReferenceImage: vi.fn(async () => ({ data: "abc", contentType: "image/png", previewUrl: "" })),
}));
vi.mock("@/services/publishing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/publishing")>()),
  getDeliverables: vi.fn(async () => ({
    workflowId: "wf-1",
    triggerWord: "ava_lora",
    targets: [{ targetId: "target-sdxl-1.0", final: { pathname: "ava.safetensors", epoch: 4, url: "/files/ava.safetensors" } }],
    gpuSpend: {},
    publishes: [],
  })),
}));
vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  updateWorkflow: vi.fn(),
}));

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
  batches: [] as unknown[],
  previewsStatus: "ready" as "loading" | "ready",
}));
vi.mock("../wizard/use-previews", () => ({ usePreviews: () => ({ status: state.previewsStatus, batches: state.batches, error: null, reload: vi.fn() }) }));
vi.mock("../wizard/use-targets", () => ({ useTargets: () => ({ ...state.targets, reload: state.reloadTargets }) }));
vi.mock("../wizard/use-runs", () => ({ useRuns: () => ({ status: state.runsStatus, runs: state.runs, error: state.runsError, reload: state.reloadRuns }) }));

const target = (checkpointId: string, display: string): TrainingTarget =>
  ({ id: `target-${checkpointId}`, family: "sdxl", checkpointId, checkpointDisplay: display, params: PARAMS, outputName: `ava_${checkpointId}` }) as unknown as TrainingTarget;
const run = (status: Run["status"], overrides: Partial<Run> = {}) =>
  ({ id: `run-${status}`, targetId: "target-sdxl-1.0", runNumber: 1, status, progress: null, files: null, error: null, jobId: null, trainedWith: null, createdAt: "2026-10-25T10:00:00.000Z", updatedAt: "2026-10-25T10:10:00.000Z", ...overrides }) as Run;

const WORDS = ["A portrait in soft daylight", "Walking through a busy night market"];
/** The trainer's test of a run: each prompt at epochs 2 and 4, at weights 0.6, 0.8 and 1.0. */
function trainingTest(runId: string, ratings: PreviewBatch["ratings"] = [], likeness?: (epoch: number, weight: number) => number): PreviewBatch {
  const renders = [2, 4].flatMap((epoch) =>
    WORDS.flatMap((words, index) => [0.6, 0.8, 1.0].map((weight) => ({ prompt: `ava_lora, prompt ${index}`, description: words, lora_weight: weight, epoch }))),
  );
  const scores = likeness
    ? Object.fromEntries(renders.map((render, index) => [`${runId}/${index}.png`, likeness(render.epoch, render.lora_weight)]))
    : undefined;
  return {
    id: `batch-${runId}`,
    workflowId: "wf-1",
    targetId: "target-sdxl-1.0",
    request: { renders, run_id: runId, source: "training" },
    results: {
      renders: renders.map((render, index) => ({ pathname: `${runId}/${index}.png`, lora_weight: render.lora_weight, epoch: render.epoch, url: `/files/${runId}/${index}.png` })),
      ...(scores ? { likeness: scores } : {}),
    },
    status: "succeeded",
    jobId: null,
    listed: [],
    ratings,
    createdAt: "2026-10-25T10:30:00.000Z",
    updatedAt: "2026-10-25T10:30:00.000Z",
  };
}

const workflow = { id: "wf-1", name: "Ava", family: "sdxl", triggerWord: "ava_lora", recommendedWeight: null, itemSummary: { total: 20, captioned: 20, byStatus: {} } } as unknown as WorkflowDetail;
const shell = { applyWorkflow: vi.fn(), setSaveState: vi.fn(), refresh: vi.fn(async () => undefined) };

function Address() {
  const location = useLocation();
  return (
    <>
      <span data-testid="address">{location.pathname}</span>
      <span data-testid="query">{location.search}</span>
    </>
  );
}

function renderStage(lora: WorkflowDetail = workflow, route = "/w/wf-1/train") {
  return render(
    <Routes>
      <Route path="*" element={<><TrainStage workflow={lora} {...shell} /><Address /></>} />
    </Routes>,
    { route },
  );
}

const primary = () => screen.getAllByRole("button").find((button) => button.className.includes("bg-primary"))!;

beforeEach(() => {
  vi.clearAllMocks();
  state.targets = { status: "ready", targets: [], catalog: { data: CHECKPOINTS, defaults: { sdxl: PARAMS, flux: PARAMS, krea: PARAMS } }, error: null };
  state.runs = [];
  state.batches = [];
  state.previewsStatus = "ready";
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
    // Before the paid press, the chosen row says what training takes: time, cost and steps, and its recipe.
    const chosenRow = screen.getByRole("radio", { name: "SDXL 1.0 base" }).closest("tr")!;
    expect(within(chosenRow).getByText("10 epochs · rank 16 · learning rate 1e-4 · 1024px")).toBeTruthy();
    expect(within(chosenRow).getAllByText(/^~\d+ min · \$\d+\.\d{2}$/).length).toBeGreaterThan(0);
    expect(within(chosenRow).getByText(/^[\d,]+ steps$/)).toBeTruthy();
    vi.mocked(startTraining).mockReturnValue(new Promise(() => {}));
    await userEvent.setup().click(primary());
    expect(startTraining).toHaveBeenCalledWith("wf-1", { target_ids: ["target-sdxl-1.0"] });
    // While it starts, the button spins but keeps its words, so it keeps its width.
    expect(primary().getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("button", { name: "Train for SDXL 1.0 base" })).toBe(primary());
    unmount2();

    // The post-training test lists its default prompts like any other, each in the same box
    // as Review's: they can be edited, removed or added to, and Reset goes back to the defaults.
    const user = userEvent.setup();
    const unmount3 = renderStage({ ...workflow, testPrompts: null, testPromptsDefault: ["ava_lora, portrait", "ava_lora, at a night market"] } as WorkflowDetail).unmount;
    expect(screen.getByRole("heading", { name: "Post-training image test" })).toBeTruthy();
    const values = () => screen.getAllByRole("textbox", { name: /^Prompt \d$/ }).map((box) => (box as HTMLTextAreaElement).value);
    expect(values()).toEqual(["ava_lora, portrait", "ava_lora, at a night market"]);
    expect(screen.getAllByText("Drop an image here")).toHaveLength(2);
    expect(screen.getAllByLabelText("Create prompt from image")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Reset to defaults" })).toBe(null);
    await user.type(screen.getByRole("textbox", { name: "Prompt 1" }), ", smiling");
    await user.click(screen.getByRole("button", { name: "Remove prompt 2" }));
    await user.click(screen.getByRole("button", { name: "Add a prompt" }));
    await user.type(screen.getByRole("textbox", { name: "Prompt 2" }), "ava_lora on a beach");
    await waitFor(() => expect(updateWorkflow).toHaveBeenLastCalledWith("wf-1", { test_prompts: ["ava_lora, portrait, smiling", "ava_lora on a beach"] }), { timeout: 2000 });
    // Four is the most one test renders; the last prompt cannot be removed.
    await user.click(screen.getByRole("button", { name: "Add a prompt" }));
    await user.click(screen.getByRole("button", { name: "Add a prompt" }));
    expect(screen.queryByRole("button", { name: "Add a prompt" })).toBe(null);
    expect(screen.getByText("4 prompts is the most one test renders.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect(values()).toEqual(["ava_lora, portrait", "ava_lora, at a night market"]);
    expect(updateWorkflow).toHaveBeenLastCalledWith("wf-1", { test_prompts: null });
    await user.click(screen.getByRole("button", { name: "Remove prompt 2" }));
    expect(screen.queryByRole("button", { name: "Remove prompt 1" })).toBe(null);
    // A dropped or pasted image replaces the prompt. A text paste stays text.
    const prompt = screen.getByRole("textbox", { name: "Prompt 1" });
    const pose = new File(["pixels"], "pose.png", { type: "image/png" });
    fireEvent.drop(screen.getByText("Drop an image here"), { dataTransfer: { files: [pose], items: [] } });
    await waitFor(() => expect((prompt as HTMLTextAreaElement).value).toBe("ava_lora, standing at a station"));
    expect(suggestPrompt).toHaveBeenCalledTimes(1);
    fireEvent.paste(prompt, {
      clipboardData: {
        files: [],
        items: [{ kind: "file", type: "image/png", getAsFile: () => new File(["pixels"], "shot.png", { type: "image/png" }) }],
      },
    });
    await waitFor(() => expect(suggestPrompt).toHaveBeenCalledTimes(2));
    expect((prompt as HTMLTextAreaElement).value).toBe("ava_lora, standing at a station");
    fireEvent.paste(prompt, { clipboardData: { files: [], items: [{ kind: "string", type: "text/plain", getAsFile: () => null }] } });
    expect(suggestPrompt).toHaveBeenCalledTimes(2);
    expect((prompt as HTMLTextAreaElement).value).toBe("ava_lora, standing at a station");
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
    // Pressing Train moves the view and focus to the new run's progress card once it is drawn.
    state.runs = [];
    vi.mocked(startTraining).mockResolvedValue(undefined as never);
    const starting = renderStage();
    await user.click(primary());
    state.runs = [run("running", { progress: { pct: 25 } })];
    await act(async () => starting.router.navigate("/w/wf-1/train?poll"));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Training Version 1" }).closest("[aria-live]"));
    // When the run finishes, its card goes, and focus moves on to the results' heading.
    state.runs = [run("succeeded")];
    state.batches = [trainingTest("run-succeeded")];
    await act(async () => starting.router.navigate("/w/wf-1/train?done"));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "How does it look?" }));
    starting.unmount();
    state.batches = [];

    state.runs = [run("running", { progress: { pct: 25 } })];
    const { unmount } = renderStage();
    // The table names the run as training; the progress itself shows once, in the header and its card.
    const chosenCell = screen.getByText("SDXL 1.0 base", { selector: "label" }).closest("td")!;
    expect(within(chosenCell).getByText("Training")).toBeTruthy();
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(screen.getByRole("radio", { name: "Example SDXL fine-tune" }).matches(":disabled")).toBe(true);
    // The header carries the progress as text beside Stop, its only button.
    const headerActions = screen.getByRole("button", { name: "Stop training" }).parentElement!;
    expect(within(headerActions).getByText("25% · ~30 min left")).toBeTruthy();
    expect(within(headerActions).getAllByRole("button")).toHaveLength(1);
    unmount();

    // The progress card counts epochs and steps, and lists what the run learns from by technical name.
    state.runs = [run("running", { progress: { phase: "train", pct: 30, epoch: 3, total: 10, step: 480, totalSteps: 1600 } })];
    const progress = renderStage();
    const card = screen.getByRole("heading", { name: "Training Version 1" }).closest("[aria-live]")!;
    expect(within(card as HTMLElement).getByText("Epoch 3 of 10 · step 480 / 1,600")).toBeTruthy();
    for (const [term, value] of [["Dataset", "20 images"], ["Base model", "SDXL 1.0 base"], ["Rank", "16"], ["Learning rate", "1e-4"], ["Batch size", "1"], ["Checkpoint every", "2 epochs"]]) {
      const cell = within(card as HTMLElement).getByText(term).closest("div")!;
      expect(cell.querySelector("dd")!.textContent).toBe(value);
    }
    expect(within(card as HTMLElement).getAllByRole("button", { name: /^More about / })).toHaveLength(8);
    await user.pointer({ keys: "[TouchA]", target: within(card as HTMLElement).getByRole("button", { name: "More about Rank" }) });
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/higher rank holds more detail/);
    progress.unmount();

    // Before any training step, the header says where the GPU worker is.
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

  it("reviews a trained version: rate its renders, find a fix for a thumbs-down, and continue to publish", async () => {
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

    state.batches = [trainingTest("run-succeeded")];
    renderStage();
    // Picked automatically: the latest checkpoint at weight 0.8, with a pill per saved checkpoint.
    expect(screen.getByRole("heading", { name: "How does it look?" })).toBeTruthy();
    expect(screen.getByText("Version 1 · picked: epoch 4 at weight 0.8")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "E2" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "E4 ✓ picked" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Picked automatically: the latest checkpoint at weight 0.8. Choose another checkpoint or weight to change it.")).toBeTruthy();
    // Each test prompt is captioned in the creator's own words, with a render per weight.
    const matrix = screen.getByRole("table", { name: "Test renders at epoch 4" });
    expect(within(matrix).getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual(WORDS.map((words) => `${words}Show the prompt`));
    expect(within(matrix).getAllByRole("img")).toHaveLength(6);
    // The prompt the model was given is one press away, not only in a tooltip.
    await user.click(within(matrix).getAllByRole("button", { name: "Show the prompt" })[0]);
    expect(within(matrix).getByText("ava_lora, prompt 0")).toBeTruthy();
    // Every header names its weight, then its action or the pick, so the columns start level.
    expect(within(matrix).getAllByRole("columnheader").slice(1).map((cell) => cell.textContent)).toEqual(["Weight 0.6Use 0.6", "Weight 0.8✓ picked", "Weight 1.0Use 1.0"]);
    expect((await screen.findByRole("link", { name: "Download E4 (.safetensors)" })).getAttribute("href")).toBe("/files/ava.safetensors");
    // The checkpoint on view and the open comparison live in the address, so a refresh keeps them.
    await user.click(screen.getByRole("radio", { name: "E2" }));
    await user.click(screen.getByRole("button", { name: "Compare checkpoints side by side" }));
    expect(screen.getByTestId("query").textContent).toBe("?epoch=2&compare=1");
    cleanup();
    renderStage(workflow, "/w/wf-1/train?epoch=2&compare=1");
    expect(screen.getByRole("table", { name: "Test renders at epoch 2" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Checkpoints side by side" })).toBeTruthy();
    cleanup();

    // Once the test is scored against the creator's photo, each pill shows its checkpoint's
    // likeness and the pick follows it: epoch 2 is within 0.03 of epoch 4's best, and keeps
    // it at the lowest weight.
    state.batches = [trainingTest("run-succeeded", [], (epoch, weight) => (epoch === 2 ? 0.88 : 0.8 + weight * 0.1))];
    renderStage();
    expect(screen.getByText("Version 1 · picked: epoch 2 at weight 0.6")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "E2 ✓ picked · likeness 0.88" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "E4 · likeness 0.90" })).toBeTruthy();
    expect(
      screen.getByText("Picked automatically: the earliest checkpoint within 0.03 of the best likeness score, at the lowest weight that keeps it."),
    ).toBeTruthy();
    cleanup();
    state.batches = [trainingTest("run-succeeded")];
    renderStage();

    // A thumbs-down saves at once and opens What's wrong right under its row, on the first reason.
    await user.click(screen.getByRole("button", { name: `Thumbs down: ${WORDS[0]}, weight 0.8` }));
    expect(rateRender).toHaveBeenLastCalledWith("wf-1", "batch-run-succeeded", { pathname: "run-succeeded/7.png", rating: -1, reason: null, feedback: null });
    const panel = screen.getByRole("region", { name: "What's wrong?" });
    expect(document.activeElement).toBe(within(panel).getByRole("radio", { name: "Weak likeness (underfit)" }));
    // The reasons are one choice: the arrow keys move between them.
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(within(panel).getByRole("radio", { name: "Rigid, ignores the prompt (overfit)" }));
    // Esc closes it.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "What's wrong?" })).toBe(null);

    // The reason and note go with the rating, then a checkpoint or weight already saved is offered first.
    await user.click(screen.getByRole("button", { name: `Thumbs down: ${WORDS[1]}, weight 0.8` }));
    await user.click(screen.getByRole("radio", { name: "Weak likeness (underfit)" }));
    await user.type(screen.getByRole("textbox", { name: "Note · optional" }), "jaw is off");
    await user.click(screen.getByRole("button", { name: "Find a fix" }));
    expect(rateRender).toHaveBeenLastCalledWith("wf-1", "batch-run-succeeded", { pathname: "run-succeeded/10.png", rating: -1, reason: "likeness", feedback: "jaw is off" });
    // The offer opens where the panel was, under its row, with focus on its action.
    const offer = within(screen.getByRole("table", { name: "Test renders at epoch 4" })).getByRole("region", { name: /^Try epoch 4 at 1.0:/ });
    expect(document.activeElement).toBe(within(offer).getByRole("button", { name: "Use epoch 4 at 1.0" }));

    // Declined, it proposes Version 2 with the one change the reason maps to.
    vi.mocked(getRetrainProposal).mockResolvedValue({
      reason: "likeness", kind: "retrain", family: "sdxl", version: 2, photoRepeats: 3,
      steps: { from: 1600, to: 1920 }, lr: { from: 1e-4, to: 1e-4 }, capped: false, suggestsDatasetFix: false,
    });
    await user.click(screen.getByRole("button", { name: "Not better, train again" }));
    expect(await screen.findByText("Train Version 2: 20% more steps (1,600 → 1,920), your photos and face crops repeated 3×")).toBeTruthy();
    expect(screen.getByText(/Version 1 stays, so you can keep it\./)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Train Version 2" })));
    vi.mocked(startTraining).mockResolvedValue(undefined as never);
    await user.click(screen.getByRole("button", { name: "Train Version 2" }));
    expect(startTraining).toHaveBeenCalledWith("wf-1", { target_ids: ["target-sdxl-1.0"], reason: "likeness" });
    cleanup();

    // A dataset gap has no retrain: it sends the creator to Dataset.
    vi.mocked(getRetrainProposal).mockResolvedValue({
      reason: "angle", kind: "dataset", family: "sdxl", version: 2, photoRepeats: 0,
      steps: { from: 1600, to: 1600 }, lr: { from: 1e-4, to: 1e-4 }, capped: false, suggestsDatasetFix: false,
    });
    renderStage();
    await user.click(screen.getByRole("button", { name: "Train again…" }));
    await user.click(screen.getByRole("radio", { name: "Fails at this angle (dataset gap)" }));
    await user.click(screen.getByRole("button", { name: "Find a fix" }));
    expect(await screen.findByRole("link", { name: "Go to Dataset" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Train Version/ })).toBe(null);
    cleanup();

    // Continue to publish asks first while renders of the pick are unrated; Rate first stays.
    renderStage();
    await user.click(screen.getByRole("button", { name: "Continue to publish" }));
    expect(screen.getByText("6 of 6 renders are unrated. Publish E4 at weight 0.8 anyway?")).toBeTruthy();
    await user.click(screen.getByRole("menuitem", { name: "Rate first" }));
    expect(screen.queryByText(/renders are unrated/)).toBe(null);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: `Thumbs up: ${WORDS[0]}, weight 0.6` }));

    // Publish anyway ships the pick; a failure says so next to the button, and Try again moves on.
    vi.mocked(updateWorkflow).mockRejectedValueOnce(new Error("offline"));
    await user.click(screen.getByRole("button", { name: "Continue to publish" }));
    await user.click(screen.getByRole("menuitem", { name: "Publish anyway" }));
    expect(shipRun).toHaveBeenCalledWith("target-sdxl-1.0", "run-succeeded", 4);
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't move on to publishing.");
    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "deliver" });
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/publish"));
    cleanup();

    // Two versions: Version 2 beside Version 1 on the prompt rated down there.
    state.runs = [run("succeeded"), run("succeeded", { id: "run-2", runNumber: 2 })];
    state.batches = [
      trainingTest("run-2"),
      trainingTest("run-succeeded", [{ pathname: "run-succeeded/10.png", rating: -1, reason: "likeness", feedback: null }]),
    ];
    renderStage();
    const compare = screen.getByRole("table", { name: "Is Version 2 better?" });
    expect(within(compare).getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual([WORDS[1]]);
    // Keep Version 1 turns itself off, so focus moves to the line that names what ships.
    await user.click(screen.getByRole("button", { name: "Keep Version 1" }));
    expect(shipRun).toHaveBeenLastCalledWith("target-sdxl-1.0", "run-succeeded", 4);
    expect(document.activeElement?.textContent).toMatch(/^Version \d ships on Publish\.$/);
    await user.click(screen.getByRole("button", { name: "Publish Version 2" }));
    expect(shipRun).toHaveBeenLastCalledWith("target-sdxl-1.0", "run-2", 4);
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/publish"));
    cleanup();

    // Try your own prompt: Render with nothing described says what it needs and focuses the box.
    state.runs = [run("succeeded")];
    state.batches = [trainingTest("run-succeeded")];
    renderStage();
    expect(screen.getByText("Your renders appear here, at weights 0.6, 0.8 and 1.0.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Render" }));
    expect(screen.getByText("Describe what you want, or start from a picture.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Your scene" }));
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

    // The results draw their own shape while the test renders load, with no actions until they arrive.
    state.targets = { status: "ready", targets: [target("sdxl-1.0", "SDXL 1.0 base")], catalog: { data: CHECKPOINTS, defaults: { sdxl: PARAMS } }, error: null };
    state.runs = [run("succeeded")];
    state.previewsStatus = "loading";
    const results = renderStage();
    expect(screen.getByRole("heading", { name: "How does it look?" })).toBeTruthy();
    expect(screen.getAllByRole("status").some((status) => status.textContent === "Loading…")).toBe(true);
    expect(screen.queryByRole("button", { name: "Train again…" })).toBe(null);
    results.unmount();

    state.targets = { status: "error", targets: [], catalog: null, error: new Error("boom") };
    state.runs = [];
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
