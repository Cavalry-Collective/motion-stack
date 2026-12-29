import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { deleteItem, expandWorkflow, regenerateItem, runCaptions } from "@/services/dataset";
import type { DatasetItem } from "@/services/dataset";
import { terminateJob } from "@/services/jobs";
import type { Job } from "@/services/jobs";
import {
  generatePlan,
  removePlanSlot,
  updatePlanComposition,
  updatePlannerPrompt,
  updatePlanSettings,
  updateWorkflow,
} from "@/services/workflows";
import type { Plan, PlanSlot, Workflow, WorkflowDetail } from "@/services/workflows";
import { ApiError, REQUEST_TIMEOUT_CODE } from "@/services/api-error";
import { StaleHoldArea } from "@/lib/stale-hold";
import { renderRouted as render } from "@/test-utils";

import { DatasetStage } from "./DatasetStage";

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  generatePlan: vi.fn(),
  regeneratePlanSlot: vi.fn(),
  removePlanSlot: vi.fn(),
  setPlanSlotSkipped: vi.fn(),
  updatePlanComposition: vi.fn(),
  updatePlanSettings: vi.fn(),
  updatePlannerPrompt: vi.fn(),
  updatePlanSlot: vi.fn(),
  updateWorkflow: vi.fn(),
}));
vi.mock("@/services/dataset", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/dataset")>()),
  deleteItem: vi.fn(),
  expandWorkflow: vi.fn(),
  regenerateItem: vi.fn(),
  runCaptions: vi.fn(),
  updateItem: vi.fn(),
}));
vi.mock("@/services/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/jobs")>()),
  terminateJob: vi.fn(),
}));
vi.mock("@/services/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/settings")>()),
  getSettings: vi.fn(() => new Promise(() => {})),
}));

const datasetItems = vi.hoisted(() => ({
  state: { status: "ready" as "loading" | "error" | "ready", items: [] as unknown[], jobs: [] as unknown[], error: null as unknown, isStale: false },
  reload: vi.fn(),
}));
vi.mock("../wizard/use-dataset-items", () => ({
  useDatasetItems: () => ({ ...datasetItems.state, totalRecords: datasetItems.state.items.length, reload: datasetItems.reload }),
}));

const slot = (slotId: string, band: "close" | "bust" | "body", overrides: Partial<PlanSlot> = {}): PlanSlot => ({
  slotId,
  label: slotId,
  instruction: "",
  handEdited: false,
  skipped: false,
  skipReason: null,
  needsInstruction: true,
  skipOverride: null,
  operation: "edit",
  sourceReferenceId: "ref-1",
  sourceReferencePosition: 1,
  changes: [],
  band,
  attributes: band === "body" ? { pose: "walking", viewpoint: "front", context: "studio" } : { viewpoint: "front", expression: "neutral" },
  defaults: null,
  tuned: false,
  ...overrides,
});

function plan(slots: PlanSlot[], overrides: Partial<Plan> = {}): Plan {
  return {
    id: "plan-1",
    workflowId: "wf-1",
    model: null,
    axes: [],
    imageCount: slots.length,
    recipe: { size: "standard" },
    plannerPrompt: null,
    plannerPromptDefault: "The SDXL default.",
    slots,
    generatedAt: null,
    createdAt: "2026-10-25T00:00:00.000Z",
    updatedAt: "2026-10-25T00:00:00.000Z",
    ...overrides,
  };
}

const COMPOSED = plan([slot("S01", "close"), slot("S02", "bust"), slot("S03", "body")]);
/** Enough planned images to train on (dataset-zip.js: at least ten). */
const TRAINABLE = plan(
  Array.from({ length: 12 }, (_, index) => slot(`S${String(index + 1).padStart(2, "0")}`, (["close", "bust", "body"] as const)[index % 3])),
);
const written = (source: Plan) =>
  plan(
    source.slots.map((each) => ({ ...each, instruction: `Turn ${each.slotId} to the light.`, needsInstruction: false })),
    { generatedAt: "2026-10-25T00:00:00.000Z" },
  );
const WRITTEN = written(COMPOSED);

function lora(overrides: Partial<WorkflowDetail> = {}): WorkflowDetail {
  return {
    id: "wf-1",
    name: "Ava",
    triggerWord: "ava_lora",
    type: "character",
    family: "sdxl",
    sourceMode: "dataset_expand",
    currentStep: "plan",
    description: null,
    clothingMode: "plain_fitted",
    clothingDescription: null,
    recommendedWeight: null,
    effort: null,
    testPrompts: null,
    createdAt: "2026-10-20T09:00:00.000Z",
    updatedAt: "2026-10-24T09:00:00.000Z",
    references: [{ id: "ref-1", position: 1, url: "/ref.png", thumbnailUrl: null, label: null }] as WorkflowDetail["references"],
    plan: COMPOSED,
    itemSummary: { total: 0, captioned: 0, byStatus: {} },
    trained: false,
    targets: [],
    testPromptsDefault: [],
    publishedOn: [],
    ...overrides,
  };
}

const item = (slotId: string, overrides: Partial<DatasetItem> = {}) =>
  ({
    id: `item-${slotId}`,
    slotId,
    label: slotId,
    status: "generated",
    url: `https://cdn.test/${slotId}.png`,
    thumbnailUrl: null,
    caption: `a portrait ${slotId}`,
    currentVersionId: `v1-${slotId}`,
    instruction: `Turn ${slotId} to the light.`,
    error: null,
    ...overrides,
  }) as DatasetItem;

/** Rendered images S04 onward, so the three planned slots stay free for each test's own. */
const trainableItems = (count: number) =>
  Array.from({ length: count }, (_, index) => item(`S${String(index + 4).padStart(2, "0")}`));

function Address() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="address">{location.search}</span>
      {/* The browser's Back button, which MemoryRouter has no chrome for. */}
      <button type="button" onClick={() => void navigate(-1)}>
        Back
      </button>
    </>
  );
}

/** The studio shell on a reload: the stored LoRA first, then the fetched one, remounted. */
function StoredThenFresh() {
  const [fresh, setFresh] = useState(false);
  return (
    <>
      <StaleHoldArea stale={!fresh}>
        <DatasetStage key={String(fresh)} workflow={lora({ plan: fresh ? WRITTEN : null })} {...shell} />
      </StaleHoldArea>
      <Address />
      <button type="button" onClick={() => setFresh(true)}>
        Fresh LoRA arrives
      </button>
    </>
  );
}

const shell = { refresh: vi.fn(async () => undefined), applyWorkflow: vi.fn(), setSaveState: vi.fn() };

function renderStage(workflow: WorkflowDetail, search = "") {
  return render(
    <Routes>
      <Route
        path="*"
        element={
          <>
            <DatasetStage workflow={workflow} {...shell} />
            <Address />
          </>
        }
      />
    </Routes>,
    { route: `/w/wf-1/dataset${search}` },
  );
}

const primary = () => screen.getAllByRole("button").find((button) => button.className.includes("bg-primary"))!;
const band = (name: string) => screen.getByRole("region", { name });

beforeEach(() => {
  vi.clearAllMocks();
  datasetItems.state = { status: "ready", items: [], jobs: [], error: null, isStale: false };
  vi.mocked(updateWorkflow).mockImplementation(async (id, patch) => ({ ...lora({ id }), ...patch }) as unknown as Workflow);
});

describe("Compose", () => {
  it("composes a character from the fixed shot mix, says how it splits, and offers no Focus control", async () => {
    vi.mocked(updatePlanComposition).mockResolvedValue(COMPOSED);
    renderStage(lora({ plan: null }));
    // A first visit composes the plan at the LoRA's effort; the mix is the server's.
    expect(updatePlanComposition).toHaveBeenCalledWith("wf-1", {});
    expect(await screen.findByText("1 close-up · 1 bust · 1 full body")).toBeTruthy();
    expect(screen.queryByRole("slider")).toBe(null);
    expect(within(band("Bust")).getAllByRole("button")).toHaveLength(1);

    // Effort is set on Subject, so Advanced no longer offers it.
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.queryByRole("radiogroup", { name: "Effort" })).toBeNull();

    // A planned image leaves at once with Undo, as a generated one does, and focus moves
    // to the tile that takes its place. The plan changes only once Undo has passed.
    const user = userEvent.setup();
    await user.click(within(band("Bust")).getByRole("button"));
    await user.click(await screen.findByRole("button", { name: "Remove image" }));
    expect(within(band("Bust")).queryAllByRole("button")).toHaveLength(0);
    await waitFor(() => expect(document.activeElement?.id).toBe("dataset-tile-S03"));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(within(band("Bust")).getAllByRole("button")).toHaveLength(1);
    expect(removePlanSlot).not.toHaveBeenCalled();

    // Opening another tile sends a pending removal first, since the slots renumber, and
    // the drawer follows the picked tile to its new number.
    vi.mocked(removePlanSlot).mockResolvedValueOnce(plan([slot("S01", "close"), slot("S02", "body")]));
    await user.click(within(band("Bust")).getByRole("button"));
    await user.click(await screen.findByRole("button", { name: "Remove image" }));
    await user.click(within(band("Full body")).getByRole("button"));
    expect(removePlanSlot).toHaveBeenCalledWith("wf-1", "S02");
    await waitFor(() => expect(screen.getByTestId("address").textContent).toContain("image=S02"));
    expect(screen.queryByRole("button", { name: "Undo" })).toBe(null);
    await user.click(screen.getByRole("button", { name: "Close" }));

    // So does any other change to the plan.
    vi.mocked(removePlanSlot).mockResolvedValueOnce(plan([slot("S01", "body")]));
    vi.mocked(generatePlan).mockResolvedValue(written(plan([slot("S01", "body")])));
    await user.click(within(band("Close-up")).getByRole("button"));
    await user.click(await screen.findByRole("button", { name: "Remove image" }));
    await user.click(screen.getByRole("button", { name: "Edit shot prompts first" }));
    await waitFor(() => expect(generatePlan).toHaveBeenCalled());
    expect(removePlanSlot).toHaveBeenLastCalledWith("wf-1", "S01");
    expect(vi.mocked(removePlanSlot).mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(generatePlan).mock.invocationCallOrder[0]);
  });

  it("keeps Continue to train in the header, off with its reason, until there are images", () => {
    renderStage(lora({ plan: TRAINABLE }));
    expect(primary().textContent).toBe("Continue to train");
    expect(primary().matches(":disabled")).toBe(true);
    const reason = document.getElementById(primary().getAttribute("aria-describedby")!)!;
    expect(reason.textContent).toBe("Generate the dataset first");
    // The reason is on screen, not only announced.
    expect(reason.className).not.toContain("sr-only");
  });

  it("Edit shot prompts first writes a prompt for every planned image and stops on them", async () => {
    const trainableWritten = written(TRAINABLE);
    vi.mocked(generatePlan).mockResolvedValue(trainableWritten);
    renderStage(lora({ plan: TRAINABLE }));

    await userEvent.setup().click(screen.getByRole("button", { name: "Edit shot prompts first" }));

    expect(generatePlan).toHaveBeenCalledWith("wf-1", { preserveHandEdited: true });
    expect(expandWorkflow).not.toHaveBeenCalled();
    for (const each of trainableWritten.slots) expect(await screen.findByText(each.instruction)).toBeTruthy();
    expect(screen.getByTestId("address").textContent).toBe("?phase=instructions");
    // The set also carries the unedited photo, so the bar names it beside the count.
    expect(screen.getByText(new RegExp(`^${trainableWritten.slots.length} shot prompts \\+ your photo`))).toBeTruthy();
    // From the prompts, the same red action generates.
    expect(screen.getByRole("button", { name: "Generate dataset" }).className).toContain("bg-primary");
    expect(screen.getByText("13 images · ~5 min")).toBeTruthy();
  });

  it("Generate dataset writes the shot prompts and starts the images in one press, and a refused start offers Try again in the bar", async () => {
    const user = userEvent.setup();
    vi.mocked(generatePlan).mockResolvedValue(written(TRAINABLE));
    vi.mocked(expandWorkflow)
      .mockRejectedValueOnce(new ApiError({ code: "BATCH_SUBMIT_FAILED", message: "RunPod responded with 409.", status: 502 }))
      .mockResolvedValue([]);
    renderStage(lora({ plan: TRAINABLE }));

    await user.click(screen.getByRole("button", { name: "Generate dataset" }));
    expect(generatePlan).toHaveBeenCalledWith("wf-1", { preserveHandEdited: true });
    const refused = await screen.findByRole("alert");
    expect(refused.textContent).toContain("Couldn't start generating.");
    // In the bar above the images, where the action was pressed, not under the header.
    const headerRow = screen.getByRole("heading", { level: 1, name: "Dataset" }).parentElement!.parentElement!;
    expect(headerRow.contains(refused)).toBe(false);
    await user.click(within(refused).getByRole("button", { name: "Try again" }));

    expect(generatePlan).toHaveBeenCalledTimes(1);
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "review" });
    expect(expandWorkflow).toHaveBeenCalledTimes(2);
    expect(datasetItems.reload).toHaveBeenCalled();
  });

  it("lands on the shot prompts when the browser animates the new plan a frame later", async () => {
    // Browsers run a view transition's update after the current frame. A phase set beside
    // it used to meet the old plan first and be put back to Compose.
    const later = (update: () => void) => {
      const done = new Promise<void>((resolve) => setTimeout(() => (update(), resolve()), 50));
      return { ready: done, finished: done, updateCallbackDone: done, skipTransition: () => {} };
    };
    Object.defineProperty(document, "startViewTransition", { value: later, configurable: true });
    try {
      const trainableWritten = written(TRAINABLE);
      vi.mocked(generatePlan).mockResolvedValue(trainableWritten);
      renderStage(lora({ plan: TRAINABLE }), "?phase=compose");

      await userEvent.setup().click(screen.getByRole("button", { name: "Edit shot prompts first" }));

      expect(await screen.findByText(trainableWritten.slots[0].instruction)).toBeTruthy();
      await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("?phase=instructions"));
    } finally {
      delete (document as { startViewTransition?: unknown }).startViewTransition;
    }
  });

  it("plans another type from its coverage axes, the image count following the chosen values", async () => {
    vi.mocked(updatePlanSettings).mockImplementation(async (_id, patch) => plan([], { axes: patch.axes ?? [], recipe: null }));
    renderStage(lora({ type: "object", plan: plan([], { recipe: null, axes: [{ name: "viewpoint", values: ["front view", "front-right quarter view", "right side view"] }, { name: "setting", values: ["plain studio backdrop", "tabletop indoors", "on a shelf", "outdoors"] }, { name: "lighting", values: ["soft diffuse light", "daylight"] }] }) }));
    await userEvent.setup().click(within(screen.getByRole("group", { name: "lighting values" })).getByRole("button", { name: "daylight" }));

    expect(updatePlanSettings).toHaveBeenCalledWith("wf-1", expect.objectContaining({ image_count: 12 }));
  });

  it("refuses more images than a dataset may hold, and says so beside Generate dataset", () => {
    const axes = [
      { name: "viewpoint", values: ["front", "3/4 front", "side", "rear", "top-down", "low angle"] },
      { name: "setting", values: ["plain studio backdrop", "tabletop indoors", "held in a hand", "in use", "outdoors", "on a shelf"] },
      { name: "framing", values: ["medium", "wide in scene"] },
    ];
    renderStage(lora({ type: "object", plan: plan([], { recipe: null, axes }) }));
    const generate = screen.getByRole("button", { name: "Generate dataset" });
    expect(generate.matches(":disabled")).toBe(true);
    expect(document.getElementById(generate.getAttribute("aria-describedby")!)!.textContent).toBe("50 images at most");
  });

  it("asks for at least ten images, since training needs them", () => {
    renderStage(lora());
    const generate = screen.getByRole("button", { name: "Generate dataset" });
    expect(generate.matches(":disabled")).toBe(true);
    expect(document.getElementById(generate.getAttribute("aria-describedby")!)!.textContent).toBe("At least 10 images");
  });

  it("keeps the composition fixed once images exist, and shows it", () => {
    datasetItems.state.items = WRITTEN.slots.map((each) => item(each.slotId));
    renderStage(lora({ plan: WRITTEN, itemSummary: { total: 3, captioned: 3, byStatus: {} } }), "?phase=compose");
    expect(screen.getByText("Locked")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Generate dataset" })).toBe(null);
    expect(screen.getByRole("button", { name: "Review images" })).toBeTruthy();
  });

  it("dresses a character in a skin-toned base layer unless the creator describes other clothing, until images exist", async () => {
    const user = userEvent.setup();
    const { unmount } = renderStage(lora());
    expect(screen.getByRole("radio", { name: "Base layer" }).getAttribute("aria-checked")).toBe("true");

    // Custom waits for words: the planner needs something to dress the subject in.
    await user.click(screen.getByRole("radio", { name: "Custom" }));
    expect(updateWorkflow).not.toHaveBeenCalled();
    const described = screen.getByRole("textbox", { name: "Clothing to use" });
    await user.click(described);
    await user.tab();
    expect(screen.getByText("Describe the clothing to use, or pick another option.")).toBeTruthy();
    expect(updateWorkflow).not.toHaveBeenCalled();

    await user.type(described, "a black wetsuit{Enter}");
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { clothing_mode: "custom", clothing_description: "a black wetsuit" });
    await user.click(screen.getByRole("radio", { name: "Original" }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { clothing_mode: "keep" });
    unmount();

    // Generated images keep what they wear, so the choice is locked.
    datasetItems.state.items = WRITTEN.slots.map((each) => item(each.slotId));
    const withImages = renderStage(lora({ plan: WRITTEN, itemSummary: { total: 3, captioned: 3, byStatus: {} } }), "?phase=compose");
    expect(screen.getByRole("radio", { name: "Custom" }).matches(":disabled")).toBe(true);
    withImages.unmount();

    // Only a character is asked: elsewhere clothing is the concept or part of the scene.
    datasetItems.state.items = [];
    renderStage(lora({ type: "object", plan: plan([], { recipe: null, axes: [] }) }));
    expect(screen.queryByRole("radio", { name: "Base layer" })).toBe(null);
  });

  it("asks for a reference before anything can be planned, once, with the way to add one", () => {
    renderStage(lora({ references: [], plan: null }));
    expect(screen.getAllByText("Add a reference photo first")).toHaveLength(1);
    // The header holds no primary to repeat it.
    expect(primary()).toBeUndefined();
    expect(screen.getByRole("link", { name: "Go to Subject" }).getAttribute("href")).toBe("/w/wf-1/subject");
  });
});

describe("Instructions", () => {
  const edited = plan(WRITTEN.slots.map((each, index) => ({ ...each, handEdited: index === 0 })), { generatedAt: "2026-10-25T00:00:00.000Z" });

  it("rewrites every shot prompt only through the guidance dialog, keeps edits unless asked, and keeps Compose in reach", async () => {
    sessionStorage.clear();
    const user = userEvent.setup();
    let answer: (written: Plan) => void = () => {};
    vi.mocked(generatePlan).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    vi.mocked(generatePlan).mockResolvedValue(edited);
    const first = renderStage(lora({ plan: edited }));
    expect(screen.getByText("1 edited")).toBeTruthy();
    // No plain rewrite of everything sits beside it.
    expect(screen.queryByRole("button", { name: "Regenerate all" })).toBe(null);
    expect(screen.queryByRole("button", { name: "Reset all" })).toBe(null);

    const rewrite = screen.getByRole("button", { name: "Rewrite shot prompts…" });
    await user.click(rewrite);
    let dialog = await screen.findByRole("dialog", { name: "Rewrite shot prompts" });
    expect(within(dialog).getByText(/Keep every shot outdoors in soft daylight/)).toBeTruthy();
    // Cancel sends nothing and puts focus back on the button that opened it.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(generatePlan).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(rewrite));

    await user.click(rewrite);
    dialog = await screen.findByRole("dialog", { name: "Rewrite shot prompts" });
    await user.type(within(dialog).getByRole("textbox", { name: /Guidance for the AI/ }), "  Keep every shot outdoors  ");
    await user.click(within(dialog).getByRole("button", { name: "Rewrite shot prompts" }));
    expect(generatePlan).toHaveBeenCalledWith("wf-1", { preserveHandEdited: true, guidance: "Keep every shot outdoors" });
    expect(screen.getByRole("status").textContent).toBe("Writing shot prompts…");
    answer(edited);
    await waitFor(() => expect(screen.queryByText("Writing shot prompts…")).toBe(null));

    // The next opening starts from the last guidance; an empty box rewrites without it,
    // and the tick box gives up the creator's edits.
    await user.click(rewrite);
    dialog = await screen.findByRole("dialog", { name: "Rewrite shot prompts" });
    const box = within(dialog).getByRole("textbox", { name: /Guidance for the AI/ }) as HTMLTextAreaElement;
    expect(box.value).toBe("Keep every shot outdoors");
    await user.clear(box);
    await user.click(within(dialog).getByRole("checkbox", { name: "Also rewrite the 1 shot prompt you edited" }));
    await user.click(within(dialog).getByRole("button", { name: "Rewrite shot prompts" }));
    await waitFor(() => expect(generatePlan).toHaveBeenLastCalledWith("wf-1", { preserveHandEdited: false, guidance: undefined }));

    // The bar says what they were written for, and Compose is one press away.
    await waitFor(() => expect(screen.getByText("3 shot prompts + your photo · Base layer clothing")).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "Change composition" }));
    expect(screen.getByTestId("address").textContent).toBe("?phase=compose");
    expect(screen.getByRole("radio", { name: "Base layer" }).getAttribute("aria-checked")).toBe("true");

    // Back returns to the prompts as they were.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rewrite shot prompts…" })).toBeTruthy());
    first.unmount();
  });

  it("keeps a LoRA's own planner instructions, and resets them to the default", async () => {
    const user = userEvent.setup();
    vi.mocked(updatePlannerPrompt)
      .mockResolvedValueOnce({ ...WRITTEN, plannerPrompt: "Mine." })
      .mockResolvedValueOnce({ ...WRITTEN, plannerPrompt: null });
    renderStage(lora({ plan: WRITTEN }), "?advanced=1");

    const field = screen.getByRole("textbox", { name: "Planner instructions for this LoRA" }) as HTMLTextAreaElement;
    expect(field.value).toBe("The SDXL default.");
    await user.clear(field);
    await user.type(field, "Mine.");
    await user.click(screen.getByRole("button", { name: "Use for this LoRA" }));
    expect(updatePlannerPrompt).toHaveBeenCalledWith("wf-1", "Mine.");

    await user.click(await screen.findByRole("button", { name: "Reset to default" }));
    expect(updatePlannerPrompt).toHaveBeenLastCalledWith("wf-1", null);
    await waitFor(() => expect(field.value).toBe("The SDXL default."));
  });
});

describe("Generating", () => {
  const batch = { id: "job-batch", type: "dataset_batch", status: "running" } as Job;

  it("fills images in as they finish under a progress summary with the time left, and Stop ends the batch", async () => {    datasetItems.state.items = [item("S01"), item("S02", { status: "generating", url: null }), item("S03", { status: "pending", url: null })];
    datasetItems.state.jobs = [batch];
    const { unmount } = renderStage(lora({ plan: WRITTEN, itemSummary: { total: 3, captioned: 0, byStatus: {} } }));

    // The bar shows the progress and Stop; the header keeps Continue, off until the set is made.
    expect(screen.getByText("1 of 3 generated")).toBeTruthy();
    expect(primary().textContent).toBe("Continue to train");
    expect(primary().matches(":disabled")).toBe(true);
    expect(document.getElementById(primary().getAttribute("aria-describedby")!)!.textContent).toBe("Generating 1 of 3…");
    expect(screen.getAllByText("Waiting")).toHaveLength(2);
    expect(screen.getByText("~1 min left")).toBeTruthy();
    // A composed plan splits the bar by band, so the creator sees which part is ready.
    const bands = within(screen.getByRole("group", { name: "1 of 3 generated" }));
    expect(bands.getByRole("progressbar", { name: "Close-up 1/1" }).getAttribute("aria-valuenow")).toBe("100");
    expect(bands.getByRole("progressbar", { name: "Bust 0/1" }).getAttribute("aria-valuenow")).toBe("0");
    expect(bands.getByRole("progressbar", { name: "Full body 0/1" })).toBeTruthy();

    await userEvent.setup().click(screen.getByRole("button", { name: "Stop generating" }));
    expect(terminateJob).toHaveBeenCalledWith("job-batch");
    unmount();

    // Once every image is in, the summary says the set is complete.
    datasetItems.state.items = [item("S01"), item("S02"), item("S03"), item("R01", { label: "reference photo", instruction: null })];
    const complete = renderStage(lora({ plan: WRITTEN, itemSummary: { total: 4, captioned: 0, byStatus: {} } }));
    expect(screen.getByText(/^All \d generated$/)).toBeTruthy();
    // The unedited reference photo is part of the set, but not one of the tiles.
    expect(screen.getAllByRole("button", { name: /^Open / })).toHaveLength(3);
    complete.unmount();

    // The estimate knows nothing of the GPU queue, so it is not given while the batch waits.
    datasetItems.state.items = [item("S01"), item("S02", { status: "pending", url: null })];
    datasetItems.state.jobs = [{ ...batch, status: "queued", progress: null, createdAt: new Date(Date.now() - 90_000).toISOString() } as Job];
    renderStage(lora({ plan: WRITTEN, itemSummary: { total: 2, captioned: 0, byStatus: {} } }));

    expect(screen.getByText("Waiting for GPU (1 min)")).toBeTruthy();
    expect(screen.queryByText(/min left/)).toBe(null);
  });
});

describe("Generating, after a retry", () => {
  it("stays in Review while one image is redone, and says where it is without counting a wait of seconds", () => {
    datasetItems.state.items = [item("S01", { status: "generating" }), item("S02")];
    datasetItems.state.jobs = [
      { id: "job-item", type: "dataset_item", status: "queued", progress: null, createdAt: new Date().toISOString() } as Job,
    ];
    renderStage(lora({ plan: WRITTEN, itemSummary: { total: 2, captioned: 2, byStatus: {} } }));

    expect(screen.queryByRole("button", { name: "Stop generating" })).toBe(null);
    expect(screen.getAllByRole("button", { name: /^Open / })).toHaveLength(2);
    expect(screen.getByText("Waiting for GPU")).toBeTruthy();
    expect(document.getElementById(primary().getAttribute("aria-describedby")!)!.textContent).toBe("Regenerating 1 image…");
  });

  it("does not offer Continue while the images are still loading and some are generating", () => {
    datasetItems.state = { status: "loading", items: [], jobs: [], error: null, isStale: false };
    renderStage(lora({ plan: WRITTEN, itemSummary: { total: 3, captioned: 0, byStatus: { generating: 2, generated: 1 } } }));
    expect(primary().matches(":disabled")).toBe(true);
    expect(document.getElementById(primary().getAttribute("aria-describedby")!)!.textContent).toBe("Generating 1 of 3…");
  });
});

describe("Review", () => {
  const reviewing = (items: DatasetItem[]) => {
    datasetItems.state.items = items;
    return lora({ plan: WRITTEN, currentStep: "review", itemSummary: { total: items.length, captioned: items.length, byStatus: {} } });
  };

  it("generates the stopped images again, with Continue off and the reason beside it until they are fixed", async () => {
    const user = userEvent.setup();
    vi.mocked(regenerateItem).mockResolvedValue({} as DatasetItem);
    renderStage(reviewing([...trainableItems(11), item("S02", { status: "failed", url: null, error: "stopped" })]));

    // The creator stopped it, so it reads as stopped rather than failed.
    expect(within(band("Bust")).getByText("Stopped")).toBeTruthy();
    expect(screen.queryByText("Failed")).toBe(null);
    expect(primary().textContent).toBe("Continue to train");
    expect(primary().matches(":disabled")).toBe(true);
    expect(document.getElementById(primary().getAttribute("aria-describedby")!)!.textContent).toBe("Generate or remove 1 stopped image");
    await user.click(screen.getByRole("button", { name: "Generate stopped" }));

    expect(regenerateItem).toHaveBeenCalledTimes(1);
    expect(regenerateItem).toHaveBeenCalledWith("item-S02", { instruction: "Turn S02 to the light." });
  });

  it("regenerates or removes one image from its tile or a ticked selection, removal undone from a toast", async () => {
    const user = userEvent.setup();
    vi.mocked(regenerateItem).mockResolvedValue({} as DatasetItem);
    vi.mocked(deleteItem).mockResolvedValue(undefined);
    renderStage(reviewing([item("S01"), item("S02"), item("S03"), ...trainableItems(10)]));

    // Each tile has its own Regenerate and Remove.
    await user.click(screen.getAllByRole("button", { name: /^Regenerate / })[0]);
    expect(regenerateItem).toHaveBeenCalledWith("item-S01", { instruction: "Turn S01 to the light." });

    // Remove takes the image out at once, with Undo in place of a confirm, and focus
    // moves to the tile that takes its place.
    await user.click(screen.getAllByRole("button", { name: /^Remove / })[1]);
    expect(screen.queryByRole("alertdialog")).toBe(null);
    expect(screen.getAllByRole("button", { name: /^Open / })).toHaveLength(12);
    await waitFor(() => expect(document.activeElement?.id).toBe("dataset-tile-S03"));
    // Counts show only for a problem: the set is now under its plan.
    expect(screen.getByText("2 of 3 images. Training works best with all 3.")).toBeTruthy();
    // Undo is a key press away, without travelling to the toast.
    expect((await screen.findByRole("button", { name: "Undo" })).getAttribute("aria-keyshortcuts")).toBe("Control+Z Meta+Z");
    await user.keyboard("{Control>}z{/Control}");
    expect(screen.getAllByRole("button", { name: /^Open / })).toHaveLength(13);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBe(null));
    expect(screen.queryByText(/Training works best/)).toBe(null);
    expect(deleteItem).not.toHaveBeenCalled();

    // Ticked images share Regenerate selected and Remove selected.
    const boxes = screen.getAllByRole("checkbox", { name: /^Select / });
    await user.click(boxes[0]);
    await user.click(boxes[1]);
    expect(screen.getByText("2 selected")).toBeTruthy();
    // The selection's actions ride with the stage's main action, so they stay in reach.
    expect(screen.getByRole("group", { name: "Selected images" }).closest("[data-stage-main-action]")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Regenerate selected" }));
    expect(regenerateItem).toHaveBeenCalledWith("item-S02", { instruction: "Turn S02 to the light." });
    expect(screen.queryByText("2 selected")).toBe(null);

    await user.click(screen.getAllByRole("checkbox", { name: /^Select / })[0]);
    await user.click(screen.getAllByRole("checkbox", { name: /^Select / })[2]);
    await user.click(screen.getByRole("button", { name: "Remove selected" }));
    expect(screen.getAllByRole("button", { name: /^Open / })).toHaveLength(11);
    expect(await screen.findByText("2 images removed")).toBeTruthy();
    // Moving on to training deletes what Undo could still have brought back.
    await user.click(primary());
    await waitFor(() => expect(deleteItem).toHaveBeenCalledTimes(2));
    expect(deleteItem).toHaveBeenCalledWith("item-S01");
    expect(deleteItem).toHaveBeenCalledWith("item-S03");
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "targets" });
  });

  it("says what went wrong with a failed image in words the creator can act on", async () => {
    renderStage(reviewing([item("S01", { status: "failed", url: null, error: "invalid_output: The worker returned no output pathname" })]));
    expect(within(band("Close-up")).getByText("Failed")).toBeTruthy();
    await userEvent.setup().click(screen.getAllByRole("button", { name: /^Open / })[0]);
    expect(screen.getByText(/lost this request/)).toBeTruthy();
    expect(screen.queryByText(/invalid_output/)).toBe(null);
  });

  it("re-renders one image from its drawer, never drops an edited instruction silently, and keeps it when the redo is refused", async () => {
    const user = userEvent.setup();
    vi.mocked(regenerateItem).mockResolvedValue({} as DatasetItem);
    renderStage(reviewing([item("S01"), item("S02"), item("S03", { caption: null })]));

    await user.click(screen.getAllByRole("button", { name: /^Open / })[1]);
    const instruction = screen.getByRole("textbox", { name: "Shot prompt" }) as HTMLTextAreaElement;
    await user.type(instruction, " Smile.");
    expect(screen.getByText("Changed. Used when you regenerate.")).toBeTruthy();

    // Opening another image asks first; Keep editing stays with the change.
    await user.click(screen.getAllByRole("button", { name: /^Open / })[0]);
    const dialog = await screen.findByRole("alertdialog", { name: "Discard your shot prompt change?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(instruction.value).toBe("Turn S02 to the light. Smile.");

    await user.click(screen.getByRole("button", { name: "Undo change" }));
    expect(instruction.value).toBe("Turn S02 to the light.");
    expect(screen.queryByText("Changed. Used when you regenerate.")).toBe(null);

    await user.type(instruction, " Smile.");
    vi.mocked(regenerateItem).mockRejectedValueOnce(new ApiError({ code: "BATCH_SUBMIT_FAILED", message: "RunPod responded with 409.", status: 502 }));
    await user.click(screen.getByRole("button", { name: "Regenerate image" }));
    expect(regenerateItem).toHaveBeenCalledTimes(1);
    expect(regenerateItem).toHaveBeenCalledWith("item-S02", { instruction: "Turn S02 to the light. Smile." });

    // A refused redo names this one image, sits in the footer beside the button, and keeps the instruction.
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't regenerate this image. Your shot prompt is kept.");
    expect(screen.getByRole("button", { name: "Regenerate image" }).parentElement!.parentElement!.contains(failure)).toBe(true);
    expect(instruction.value).toBe("Turn S02 to the light. Smile.");
    await user.click(within(failure).getByRole("button", { name: "Try again" }));
    expect(regenerateItem).toHaveBeenCalledTimes(2);
  });

  it("refines one image with a correction, keeps the words through a failure, and shows the redo in the drawer until it lands", async () => {
    const user = userEvent.setup();
    vi.mocked(regenerateItem)
      .mockRejectedValueOnce(new ApiError({ code: "BATCH_SUBMIT_FAILED", message: "RunPod responded with 409.", status: 502 }))
      .mockResolvedValue({} as DatasetItem);
    renderStage(reviewing([item("S01"), item("S02"), item("S03", { caption: null })]));

    await user.click(screen.getAllByRole("button", { name: /^Open / })[2]);
    // No caption box until captions are written.
    expect(screen.queryByRole("textbox", { name: /^Caption/ })).toBe(null);
    const refine = screen.getByRole("button", { name: "Refine" });
    const drawer = refine.closest("aside")!;
    expect(refine.matches(":disabled")).toBe(true);
    const correction = screen.getByRole("textbox", { name: /Refine this image/ }) as HTMLTextAreaElement;
    expect(screen.getByText("(optional)")).toBeTruthy();
    expect(screen.getByText("Edits this picture only. The shot prompt stays as it is.")).toBeTruthy();
    await user.type(correction, "Cover the ears with hair.");
    await user.click(refine);

    // A failure keeps the words and says so beside Refine, and closing now would lose them.
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't refine this image. Your text is kept.");
    expect(refine.parentElement!.parentElement!.contains(failure)).toBe(true);
    expect(correction.value).toBe("Cover the ears with hair.");
    await user.click(screen.getByRole("button", { name: "Close" }));
    const discard = await screen.findByRole("alertdialog", { name: "Discard what you typed?" });
    await user.click(within(discard).getByRole("button", { name: "Keep editing" }));

    // The photo that is already open asks too, and a shot prompt typed as well still
    // names what was typed rather than only the shot prompt.
    await user.click(screen.getAllByRole("button", { name: /^Open / })[2]);
    const again = await screen.findByRole("alertdialog", { name: "Discard what you typed?" });
    await user.click(within(again).getByRole("button", { name: "Keep editing" }));
    await user.type(screen.getByRole("textbox", { name: "Shot prompt" }), " Smile.");
    await user.click(screen.getByRole("button", { name: "Close" }));
    const both = await screen.findByRole("alertdialog", { name: "Discard what you typed?" });
    await user.click(within(both).getByRole("button", { name: "Keep editing" }));
    await user.click(screen.getByRole("button", { name: "Undo change" }));

    correction.focus();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(regenerateItem).toHaveBeenLastCalledWith("item-S03", { refinement: "Cover the ears with hair." });
    await waitFor(() => expect(regenerateItem).toHaveBeenCalledTimes(2));
    // The drawer shows the redo itself, since the tile may be under it: the picture says
    // Refining and the words stay, read-only, until the new image lands.
    expect(within(drawer).getByText("Refining")).toBeTruthy();
    expect(within(drawer).getByRole("status").textContent).toBe(
      "Refining: “Cover the ears with hair.”. The new image replaces this one when it is ready.",
    );
    expect(correction.value).toBe("Cover the ears with hair.");
    expect(correction.matches(":disabled")).toBe(true);
    // The tile keeps loading after the request returns, until the list shows the redo.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("button", { name: "Regenerate image" }).matches(":disabled")).toBe(true);
    // Focus stayed in the drawer, so Escape still closes it.
    expect(drawer.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(refine.isConnected).toBe(false));
  });

  it("titles the drawer with what the image shows, and Escape hands focus back to the tile", async () => {
    // The picked picture travels from its tile into the drawer and back. jsdom has no
    // view transitions, so the stub records which picture carries the travelling name
    // in the "before" snapshot and in the "after" one.
    const travelled: string[][] = [];
    const named = () =>
      [...document.querySelectorAll("img")]
        .filter((image) => image.style.viewTransitionName === "image-focus")
        .map((image) => (image.hasAttribute("data-drawer-image") ? "drawer" : "tile"));
    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      value: (update: () => Promise<void>) => {
        const before = named();
        const done = Promise.resolve(update()).then(() => void travelled.push([...before, ...named()]));
        return { ready: done, finished: done, updateCallbackDone: done, skipTransition: () => {} };
      },
    });
    Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: () => Promise.resolve() });
    onTestFinished(() => {
      delete (document as { startViewTransition?: unknown }).startViewTransition;
      delete (HTMLImageElement.prototype as { decode?: unknown }).decode;
    });
    const user = userEvent.setup();
    renderStage(reviewing([item("S01"), item("S02"), item("S03")]));

    const tile = screen.getAllByRole("button", { name: /^Open / })[1];
    tile.focus();
    await user.keyboard("{Enter}");
    // The slot's description names the drawer; no slot id is shown.
    const drawer = await screen.findByRole("region", { name: "front" });
    expect(within(drawer).getByRole("heading", { name: "front" })).toBeTruthy();
    expect(within(drawer).queryByText("S02")).toBe(null);
    await waitFor(() => expect(document.activeElement).toBe(drawer));

    // Escape inside the instruction belongs to the field and keeps the drawer open.
    await user.click(within(drawer).getByRole("textbox", { name: "Shot prompt" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("region", { name: "front" })).toBeTruthy();

    drawer.focus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "front" })).toBe(null));
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole("button", { name: /^Open / })[1]));
    // Opening, the tile's picture became the drawer's; closing, it went back. The name is
    // cleared once each transition ends, so no two pictures ever share it.
    await waitFor(() => expect(travelled).toEqual([["tile", "drawer"], ["drawer", "tile"]]));
    expect(named()).toEqual([]);
  });

  it("shows captions read-only in the drawer, each image's likeness under it, and the creator's photo in the bar", async () => {
    const user = userEvent.setup();
    const scores = { identity: 0.91, skin_texture: 0.88, physique: 0.86, style: 0.9 };
    renderStage(
      reviewing([
        item("S01", { fidelity: { pass: true, scores, reasons: [] } }),
        item("S02", { fidelity: { pass: false, scores: { ...scores, identity: 0.64 }, reasons: ["The nose is narrower."] } }),
        item("S03", { caption: "ava_lora, a portrait S03" }),
        item("R01", { label: "reference photo", instruction: null }),
      ]),
    );
    // No caption under any tile, no image count and no way to edit or redo captions.
    expect(screen.queryByText(/a portrait S0/)).toBe(null);
    expect(screen.queryByText(/^[34] images$/)).toBe(null);
    expect(screen.queryByRole("checkbox", { name: "Show captions" })).toBe(null);
    expect(screen.queryByRole("button", { name: "Rewrite captions" })).toBe(null);
    expect(screen.getAllByRole("button", { name: /^Open / })).toHaveLength(3);

    // The likeness check's score sits under each checked image; one still drifted after
    // its automatic re-roll says so, and its drawer names the criterion it fails.
    expect(screen.getByText("Likeness 0.91")).toBeTruthy();
    // What the score means is said once, in words, not in a hover-only title.
    expect(screen.getAllByText(/^How closely this image keeps the person/)).toHaveLength(1);
    expect(document.querySelector('[title^="How closely"]')).toBe(null);
    expect(screen.getByText("Drifted")).toBeTruthy();
    expect(screen.getByText("Likeness 0.64")).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: /^Open / })[1]);
    const check = await screen.findByRole("region", { name: "Likeness check" });
    expect(check.textContent).toContain("Still drifted after one automatic re-roll");
    expect(within(check).getByRole("columnheader", { name: "Score" })).toBeTruthy();
    expect(within(check).getByRole("columnheader", { name: "Result" })).toBeTruthy();
    expect(within(check).getByRole("columnheader", { name: "Minimum" })).toBeTruthy();
    expect(check.textContent).toContain("Identity0.64Below0.80");
    expect(check.textContent).toContain("Skin texture0.88Passes0.70");
    expect(within(check).getByText("Notes")).toBeTruthy();
    expect(check.textContent).toContain("The nose is narrower.");
    const missed = within(check).getByRole("row", { name: /Identity/ });
    expect(within(missed).getByText("0.64").className).toContain("text-warning");

    await user.click(screen.getAllByRole("button", { name: /^Open / })[0]);
    const passed = await screen.findByRole("region", { name: "Likeness check" });
    expect(within(passed).queryByText("Notes")).toBe(null);

    await user.click(screen.getAllByRole("button", { name: /^Open / })[2]);
    expect(await screen.findByText("ava_lora, a portrait S03")).toBeTruthy();
    expect(screen.getByText("Rewritten automatically with the image")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: /Caption/ })).toBe(null);

    // The photo trains with the set; the bar shows it, and it opens like a tile, named the
    // same way and without the shot prompt and Regenerate only a generated image has.
    await user.click(screen.getByRole("button", { name: /^Your photo/ }));
    await waitFor(() => expect(screen.getByTestId("address").textContent).toContain("image=item-R01"));
    const photoDrawer = await screen.findByRole("region", { name: "Your photo" });
    expect(within(photoDrawer).getByRole("heading", { name: "Your photo" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Shot prompt" })).toBe(null);
    expect(screen.queryByRole("button", { name: /^Regenerate image/ })).toBe(null);
  });

  it("does not continue to training with fewer images than training needs, and says why", () => {
    renderStage(reviewing([item("S01"), item("S02"), item("S03")]));
    expect(primary().matches(":disabled")).toBe(true);
    expect(document.getElementById(primary().getAttribute("aria-describedby")!)!.textContent).toBe("At least 10 images");
    expect(updateWorkflow).not.toHaveBeenCalled();
  });

  it("writes a missing caption by itself, shows the run in the bar alone, and then continues to training", async () => {
    const user = userEvent.setup();
    let finish = () => {};
    vi.mocked(runCaptions).mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve({} as Awaited<ReturnType<typeof runCaptions>>))),
    );
    // The images stored from the last visit draw at once, but the run waits for the
    // fresh list: the missing caption may have been written since.
    datasetItems.state.isStale = true;
    const stored = renderStage(reviewing([...trainableItems(11), item("S01", { caption: null })]));
    expect(screen.getAllByRole("button", { name: /^Open / }).length).toBe(12);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runCaptions).not.toHaveBeenCalled();
    stored.unmount();

    datasetItems.state.isStale = false;
    const { unmount } = renderStage(reviewing([...trainableItems(11), item("S01", { caption: null })]));

    await waitFor(() =>
      expect(runCaptions).toHaveBeenCalledWith("wf-1", { style: "natural_language", scope: "missing", overwrite_edited: false }),
    );
    expect(screen.getByText("Writing captions… 11 of 12")).toBeTruthy();
    expect(primary().textContent).toBe("Continue to train");
    expect(primary().matches(":disabled")).toBe(true);
    expect(shell.setSaveState).not.toHaveBeenCalledWith("saving");
    expect(screen.getAllByRole("button", { name: /^Open / })[0].closest("[aria-busy]")).toBe(null);
    finish();
    await waitFor(() => expect(screen.queryByText(/Writing captions/)).toBe(null));
    // An image the run could not caption is not asked about again in a loop.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runCaptions).toHaveBeenCalledTimes(1);
    unmount();

    renderStage(reviewing(trainableItems(12)));
    await user.click(screen.getByRole("button", { name: "Continue to train" }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "targets" });
  });

  it("offers Try again when a caption run stalls", async () => {
    const user = userEvent.setup();
    vi.mocked(runCaptions)
      .mockRejectedValueOnce(new ApiError({ code: REQUEST_TIMEOUT_CODE, message: "timed out", status: 0 }))
      .mockResolvedValueOnce({} as Awaited<ReturnType<typeof runCaptions>>);
    renderStage(reviewing([...trainableItems(11), item("S01", { caption: null })]));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("This is taking longer than usual.");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(runCaptions).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runCaptions).toHaveBeenCalledTimes(2);
  });

  it("opens the drawer as a sheet on a phone, and Back closes it without leaving Dataset", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      const user = userEvent.setup();
      renderStage(reviewing([item("S01"), item("S02"), item("S03")]));

      await user.click(screen.getAllByRole("button", { name: /^Open / })[0]);
      expect(await screen.findByRole("dialog", { name: "front" })).toBeTruthy();
      expect(screen.getByTestId("address").textContent).toContain("image=S01");

      const correction = screen.getByRole("textbox", { name: /Refine this image/ });
      await user.type(correction, "Softer light.");
      // The sheet is modal, so the page under it is inert to the pointer and hidden from
      // assistive tech; the browser's Back still reaches it. Typed text asks first.
      fireEvent.click(screen.getByRole("button", { name: "Back", hidden: true }));
      const discard = await screen.findByRole("alertdialog", { name: "Discard what you typed?" });
      await user.click(within(discard).getByRole("button", { name: "Keep editing" }));
      await waitFor(() => expect(screen.getByTestId("address").textContent).toContain("image=S01"));
      expect(screen.getByRole("dialog", { name: "front" })).toBeTruthy();
      expect((correction as HTMLTextAreaElement).value).toBe("Softer light.");

      fireEvent.click(screen.getByRole("button", { name: "Back", hidden: true }));
      const leave = await screen.findByRole("alertdialog", { name: "Discard what you typed?" });
      await user.click(within(leave).getByRole("button", { name: "Discard" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
      expect(screen.getByTestId("address").textContent).not.toContain("image=");

      await user.click(screen.getAllByRole("button", { name: /^Open / })[0]);
      expect(await screen.findByRole("dialog", { name: "front" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Back", hidden: true }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBe(null));
      expect(screen.getByTestId("address").textContent).not.toContain("image=");
      expect(screen.getByRole("heading", { name: "Dataset", level: 1 })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the four data states and the address", () => {
  it("draws placeholders while the images load, and a retry when they fail", async () => {
    datasetItems.state = { status: "loading", items: [], jobs: [], error: null, isStale: false };
    const { unmount } = renderStage(lora({ plan: WRITTEN, itemSummary: { total: 3, captioned: 0, byStatus: {} } }));
    expect(screen.queryByRole("button", { name: /^Open / })).toBe(null);
    unmount();

    // Nothing is composed on a stored list from the last visit: a plan may exist by now.
    datasetItems.state = { status: "ready", items: [], jobs: [], error: null, isStale: true };
    vi.mocked(updatePlanComposition).mockReturnValue(new Promise(() => {}));
    renderStage(lora({ plan: null })).unmount();
    expect(updatePlanComposition).not.toHaveBeenCalled();

    // A first visit composes the plan; until it lands Generate dataset waits.
    datasetItems.state = { status: "ready", items: [], jobs: [], error: null, isStale: false };
    const composing = renderStage(lora({ plan: null }));
    expect(updatePlanComposition).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Generate dataset" }).matches(":disabled")).toBe(true);
    composing.unmount();

    datasetItems.state = { status: "error", items: [], jobs: [], error: new Error("boom"), isStale: false };
    renderStage(lora({ plan: WRITTEN, itemSummary: { total: 3, captioned: 0, byStatus: {} } }));
    expect(screen.getByText("Couldn't load the images.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rewrite captions" })).toBe(null);
    expect(document.getElementById(primary().getAttribute("aria-describedby")!)!.textContent).toBe("Images didn't load");
    await userEvent.setup().click(screen.getByRole("button", { name: /try again/i }));
    expect(datasetItems.reload).toHaveBeenCalled();
  });

  it("says an uploaded dataset with nothing in it has no images", () => {
    renderStage(lora({ sourceMode: "upload_dataset", references: [], plan: null }));
    expect(screen.getByText("No images yet")).toBeTruthy();
  });

  it("puts an address that names a later phase than the data back to the real one", async () => {
    const { unmount } = renderStage(lora({ plan: WRITTEN }), "?phase=review");
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("?phase=instructions"));
    expect(screen.getByRole("button", { name: "Rewrite shot prompts…" })).toBeTruthy();
    unmount();

    // A reload draws the LoRA stored from the last visit, which may predate the plan.
    // The address waits for the fresh LoRA rather than following the stored one.
    render(
      <Routes>
        <Route path="*" element={<StoredThenFresh />} />
      </Routes>,
      { route: "/w/wf-1/dataset?phase=instructions" },
    );
    await act(async () => {});
    expect(screen.getByTestId("address").textContent).toBe("?phase=instructions");
    fireEvent.click(screen.getByRole("button", { name: "Fresh LoRA arrives" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Rewrite shot prompts…" })).toBeTruthy());
    expect(screen.getByTestId("address").textContent).toBe("?phase=instructions");
  });
});
