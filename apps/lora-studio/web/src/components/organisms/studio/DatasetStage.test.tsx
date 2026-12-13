import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { expandWorkflow, regenerateItem, runCaptions, updateItem } from "@/services/dataset";
import type { DatasetItem } from "@/services/dataset";
import { terminateJob } from "@/services/jobs";
import type { Job } from "@/services/jobs";
import {
  generatePlan,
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
    recipe: { focus: 50 },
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
    createdAt: "2026-10-20T09:00:00.000Z",
    updatedAt: "2026-10-24T09:00:00.000Z",
    references: [{ id: "ref-1", position: 1, url: "/ref.png", thumbnailUrl: null, label: null }] as WorkflowDetail["references"],
    plan: COMPOSED,
    itemSummary: { total: 0, captioned: 0, byStatus: {} },
    trained: false,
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
  it("re-bands the planned images while the slider moves, and Effort under Advanced narrows or widens the set", async () => {
    vi.mocked(updatePlanComposition).mockResolvedValue(
      plan([slot("S01", "close"), slot("S02", "body"), slot("S03", "body")]),
    );
    renderStage(lora());
    expect(within(band("Bust")).getAllByRole("button")).toHaveLength(1);

    fireEvent.keyDown(screen.getByRole("slider"), { key: "PageUp" });

    expect(updatePlanComposition).toHaveBeenCalledWith("wf-1", { focus: 60, size: "standard" });
    await waitFor(() => expect(within(band("Full body")).getAllByRole("button")).toHaveLength(2));
    expect(within(band("Bust")).queryAllByRole("button")).toHaveLength(0);

    // Effort sits under Advanced. Standard is the default; Max keeps the Focus position.
    expect(screen.queryByRole("radiogroup", { name: "Effort" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(within(screen.getByRole("radiogroup", { name: "Effort" })).getByRole("radio", { name: "Standard" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Low" }));
    expect(updatePlanComposition).toHaveBeenLastCalledWith("wf-1", { focus: 60, size: "low" });
    fireEvent.click(screen.getByRole("radio", { name: "Max" }));
    await waitFor(() => expect(updatePlanComposition).toHaveBeenLastCalledWith("wf-1", { focus: 60, size: "max" }));
    // The same Advanced row closes it again.
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByRole("button", { name: "Advanced" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("radiogroup", { name: "Effort" })).toBeNull();
  });

  it("writes an instruction for every planned image and shows each under its tile", async () => {
    const trainableWritten = written(TRAINABLE);
    vi.mocked(generatePlan).mockResolvedValue(trainableWritten);
    renderStage(lora({ plan: TRAINABLE }));

    await userEvent.setup().click(screen.getByRole("button", { name: "Write instructions" }));

    expect(generatePlan).toHaveBeenCalledWith("wf-1", { preserveHandEdited: true });
    for (const each of trainableWritten.slots) expect(await screen.findByText(each.instruction)).toBeTruthy();
    expect(screen.getByTestId("address").textContent).toBe("?phase=instructions");
    // The set also carries the unedited photo, so the bar names it beside the count.
    expect(screen.getByText(new RegExp(`^${trainableWritten.slots.length} instructions \\+ your photo`))).toBeTruthy();
  });

  it("steers the instructions with the creator's guidance, kept for the next write in this tab", async () => {
    sessionStorage.clear();
    const user = userEvent.setup();
    let answer: (written: Plan) => void = () => {};
    vi.mocked(generatePlan).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    vi.mocked(generatePlan).mockResolvedValue(written(TRAINABLE));
    const first = renderStage(lora({ plan: TRAINABLE }));
    const writeMenu = screen.getByRole("button", { name: "More ways to write instructions" });

    await user.click(writeMenu);
    await user.click(await screen.findByRole("menuitem", { name: "Write with guidance…" }));
    const dialog = await screen.findByRole("dialog", { name: "Write instructions with guidance" });
    expect(within(dialog).getByText(/Keep every shot outdoors in soft daylight; avoid close-ups/)).toBeTruthy();
    // An empty box keeps the button pressable; the press says what to write and sends nothing.
    const box = within(dialog).getByRole("textbox", { name: "Guidance for the AI" });
    await user.click(within(dialog).getByRole("button", { name: "Write instructions" }));
    const required = "Write a sentence of guidance first, for example the light or the setting you want.";
    expect(within(dialog).getByText(required)).toBeTruthy();
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(box);
    expect(generatePlan).not.toHaveBeenCalled();
    await user.type(box, "x");
    expect(within(dialog).queryByText(required)).toBe(null);
    await user.clear(box);

    // Cancel sends nothing, and puts focus back on the arrow that opened the menu.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBe(null);
    expect(generatePlan).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(writeMenu));

    await user.click(writeMenu);
    await user.click(await screen.findByRole("menuitem", { name: "Write with guidance…" }));
    await user.type(screen.getByRole("textbox", { name: "Guidance for the AI" }), "  Keep every shot outdoors  ");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Write instructions" }));

    expect(generatePlan).toHaveBeenCalledWith("wf-1", { preserveHandEdited: true, guidance: "Keep every shot outdoors" });
    // While it writes, focus is on the main half, which keeps its words and size; the
    // spinner takes the arrow's place.
    const writeMain = primary();
    await waitFor(() => expect(document.activeElement).toBe(writeMain));
    expect(writeMain.textContent).toBe("Write instructions");
    expect(writeMain.getAttribute("aria-busy")).toBe("true");
    expect(writeMenu.getAttribute("aria-busy")).toBe("true");
    answer(written(TRAINABLE));
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("?phase=instructions"));

    // A second try offers the same guidance again, instead of quietly dropping it.
    const regenerateMenu = screen.getByRole("button", { name: "More ways to regenerate" });
    await user.click(regenerateMenu);
    await user.click(await screen.findByRole("menuitem", { name: "Regenerate with guidance…" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(regenerateMenu));
    await user.click(regenerateMenu);
    await user.click(await screen.findByRole("menuitem", { name: "Regenerate with guidance…" }));
    expect((screen.getByRole("textbox", { name: "Guidance for the AI" }) as HTMLTextAreaElement).value).toBe("Keep every shot outdoors");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Regenerate all" }));
    expect(generatePlan).toHaveBeenLastCalledWith("wf-1", { preserveHandEdited: true, guidance: "Keep every shot outdoors" });
    first.unmount();

    // Back on Compose for this LoRA, the last guidance is there to change.
    renderStage(lora({ plan: TRAINABLE }), "?phase=compose");
    await user.click(screen.getByRole("button", { name: "More ways to write instructions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Write with guidance…" }));
    expect((screen.getByRole("textbox", { name: "Guidance for the AI" }) as HTMLTextAreaElement).value).toBe("Keep every shot outdoors");
  });

  it("lands on Instructions when the browser animates the new plan a frame later", async () => {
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

      await userEvent.setup().click(screen.getByRole("button", { name: "Write instructions" }));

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

  it("refuses more images than a dataset may hold, and says so on the button", () => {
    const axes = [
      { name: "viewpoint", values: ["front", "3/4 front", "side", "rear", "top-down", "low angle"] },
      { name: "setting", values: ["plain studio backdrop", "tabletop indoors", "held in a hand", "in use", "outdoors", "on a shelf"] },
      { name: "framing", values: ["medium", "wide in scene"] },
    ];
    renderStage(lora({ type: "object", plan: plan([], { recipe: null, axes }) }));
    expect(primary().textContent).toBe("50 images at most");
    expect(primary().matches(":disabled")).toBe(true);
  });

  it("asks for at least ten images, since training needs them", () => {
    renderStage(lora());
    expect(primary().textContent).toBe("At least 10 images");
    expect(primary().matches(":disabled")).toBe(true);
    // Guidance cannot get round what blocks the plain write.
    expect(screen.getByRole("button", { name: "More ways to write instructions" }).matches(":disabled")).toBe(true);
  });

  it("keeps the composition fixed once images exist, and shows it", () => {
    datasetItems.state.items = WRITTEN.slots.map((each) => item(each.slotId));
    renderStage(lora({ plan: WRITTEN, itemSummary: { total: 3, captioned: 3, byStatus: {} } }), "?phase=compose");
    expect(screen.getByText("Locked")).toBeTruthy();
    expect(screen.getByRole("slider").getAttribute("data-disabled")).not.toBe(null);
    expect(primary().textContent).toBe("Review images");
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

  it("regenerates all while keeping the creator's edits, only Reset all gives them up, and Compose stays in reach", async () => {
    const user = userEvent.setup();
    vi.mocked(generatePlan).mockResolvedValue(edited);
    renderStage(lora({ plan: edited }));
    expect(screen.getByText("1 edited")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Regenerate all" }));
    expect(generatePlan).toHaveBeenLastCalledWith("wf-1", { preserveHandEdited: true });

    await user.click(screen.getByRole("button", { name: "Reset all" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Rewrite the 1 instruction you edited?" });
    expect(within(dialog).getByText("Your edits are replaced with newly written instructions.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Rewrite 1 instruction" }));
    await waitFor(() => expect(generatePlan).toHaveBeenLastCalledWith("wf-1", { preserveHandEdited: false }));

    // The bar says what they were written for, and Compose is one press away.
    expect(screen.getByText("3 instructions + your photo · Balanced · Base layer clothing")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Change composition" }));
    expect(screen.getByTestId("address").textContent).toBe("?phase=compose");
    expect(screen.getByRole("slider")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Base layer" }).getAttribute("aria-checked")).toBe("true");

    // Back returns to the instructions as they were.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Regenerate all" })).toBeTruthy());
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

  it("states the count and the time on Generate, starts the images, and a refused start shows full width with Try again", async () => {
    const user = userEvent.setup();
    vi.mocked(expandWorkflow)
      .mockRejectedValueOnce(new ApiError({ code: "BATCH_SUBMIT_FAILED", message: "RunPod responded with 409.", status: 502 }))
      .mockResolvedValue([]);
    renderStage(lora({ plan: written(TRAINABLE) }));
    // Twelve planned images and the reference photo generation adds to them.
    expect(primary().textContent).toBe("Generate 13 images · ~5 min");

    await user.click(primary());
    const refused = await screen.findByRole("alert");
    expect(refused.textContent).toContain("Couldn't start generating.");
    // Its own band below the header, not squeezed under the header's buttons.
    const headerRow = screen.getByRole("heading", { level: 1, name: "Dataset" }).parentElement!.parentElement!;
    expect(headerRow.contains(primary())).toBe(true);
    expect(headerRow.contains(refused)).toBe(false);
    await user.click(within(refused).getByRole("button", { name: "Try again" }));

    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "review" });
    expect(expandWorkflow).toHaveBeenCalledWith("wf-1");
    expect(datasetItems.reload).toHaveBeenCalled();
  });
});

describe("Generating", () => {
  const batch = { id: "job-batch", type: "dataset_batch", status: "running" } as Job;

  it("fills images in as they finish under a progress summary with the time left, and Stop ends the batch", async () => {    datasetItems.state.items = [item("S01"), item("S02", { status: "generating", url: null }), item("S03", { status: "pending", url: null })];
    datasetItems.state.jobs = [batch];
    const { unmount } = renderStage(lora({ plan: WRITTEN, itemSummary: { total: 3, captioned: 0, byStatus: {} } }));

    // The bar shows the progress; the header holds only Stop, never a dead status button.
    expect(screen.getByText("1 of 3 generated")).toBeTruthy();
    expect(primary()).toBeUndefined();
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
    // The unedited reference photo is part of the set, and its tile says so.
    const reference = screen.getByRole("button", { name: "Open Your photo, unedited" }).closest("figure, li, div")!.parentElement!;
    expect(within(reference).getByText("Your photo")).toBeTruthy();
    complete.unmount();

    // The estimate knows nothing of the GPU queue, so it is not given while the batch waits.
    datasetItems.state.items = [item("S01"), item("S02", { status: "pending", url: null })];
    datasetItems.state.jobs = [{ ...batch, status: "queued", progress: null, createdAt: new Date().toISOString() } as Job];
    renderStage(lora({ plan: WRITTEN, itemSummary: { total: 2, captioned: 0, byStatus: {} } }));

    expect(screen.getByText(/^Waiting for GPU \(/)).toBeTruthy();
    expect(screen.queryByText(/min left/)).toBe(null);
  });
});

describe("Generating, after a retry", () => {
  it("stays in Review with captions in view while one image is redone, and says where it is", () => {
    datasetItems.state.items = [item("S01", { status: "generating" }), item("S02")];
    datasetItems.state.jobs = [
      { id: "job-item", type: "dataset_item", status: "queued", progress: null, createdAt: new Date().toISOString() } as Job,
    ];
    renderStage(lora({ plan: WRITTEN, itemSummary: { total: 2, captioned: 2, byStatus: {} } }));

    expect(screen.queryByRole("button", { name: "Stop generating" })).toBe(null);
    expect(screen.getByText("a portrait S02")).toBeTruthy();
    expect(screen.getByText(/^Waiting for GPU \(/)).toBeTruthy();
  });

  it("does not offer Continue while the images are still loading and some are generating", () => {
    datasetItems.state = { status: "loading", items: [], jobs: [], error: null, isStale: false };
    renderStage(lora({ plan: WRITTEN, itemSummary: { total: 3, captioned: 0, byStatus: { generating: 2, generated: 1 } } }));
    expect(screen.queryByRole("button", { name: "Continue to training" })).toBe(null);
    expect(screen.getByRole("button", { name: "Stop generating" })).toBeTruthy();
  });
});

describe("Review", () => {
  const reviewing = (items: DatasetItem[]) => {
    datasetItems.state.items = items;
    return lora({ plan: WRITTEN, currentStep: "review", itemSummary: { total: items.length, captioned: items.length, byStatus: {} } });
  };

  it("retries only the failed images, and Continue takes the creator to what is left to fix", async () => {
    const user = userEvent.setup();
    vi.mocked(regenerateItem).mockResolvedValue({} as DatasetItem);
    renderStage(reviewing([...trainableItems(11), item("S02", { status: "failed", url: null, error: "stopped" })]));

    expect(primary().textContent).toBe("Continue to training");
    expect(primary().matches(":disabled")).toBe(false);
    expect(document.getElementById(primary().getAttribute("aria-describedby")!)!.textContent).toBe("Retry or remove 1 failed image");
    await user.click(primary());
    expect(updateWorkflow).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry failed" }));
    expect(screen.getByText("Retry or remove 1 failed image", { selector: "[role=status]" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry failed" }));

    expect(regenerateItem).toHaveBeenCalledTimes(1);
    expect(regenerateItem).toHaveBeenCalledWith("item-S02", { instruction: "Turn S02 to the light." });
  });

  it("says what went wrong with a failed image in words the creator can act on", async () => {
    renderStage(reviewing([item("S01", { status: "failed", url: null, error: "invalid_output: The worker returned no output pathname" })]));
    await userEvent.setup().click(screen.getAllByRole("button", { name: /^Open / })[0]);
    expect(screen.getByText(/lost this request/)).toBeTruthy();
    expect(screen.queryByText(/invalid_output/)).toBe(null);
  });

  it("re-renders one image from its drawer, never drops an edited instruction silently, and keeps it when the redo is refused", async () => {
    const user = userEvent.setup();
    vi.mocked(regenerateItem).mockResolvedValue({} as DatasetItem);
    renderStage(reviewing([item("S01"), item("S02"), item("S03", { caption: null })]));

    await user.click(screen.getAllByRole("button", { name: /^Open / })[1]);
    const instruction = screen.getByRole("textbox", { name: "Instruction" }) as HTMLTextAreaElement;
    await user.type(instruction, " Smile.");
    expect(screen.getByText("Changed. Used when you regenerate.")).toBeTruthy();

    // Opening another image asks first; Keep editing stays with the change.
    await user.click(screen.getAllByRole("button", { name: /^Open / })[0]);
    const dialog = await screen.findByRole("alertdialog", { name: "Discard your instruction change?" });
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
    expect(failure.textContent).toContain("Couldn't regenerate this image. Your instruction is kept.");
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
    const correction = screen.getByRole("textbox", { name: "How should this image change?" }) as HTMLTextAreaElement;
    await user.type(correction, "Cover the ears with hair.");
    await user.click(refine);

    // A failure keeps the words and says so beside Refine, and closing now would lose them.
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't refine this image. Your text is kept.");
    expect(refine.parentElement!.parentElement!.contains(failure)).toBe(true);
    expect(correction.value).toBe("Cover the ears with hair.");
    await user.click(screen.getByRole("button", { name: "Close" }));
    const discard = await screen.findByRole("alertdialog", { name: "Discard your instruction change?" });
    await user.click(within(discard).getByRole("button", { name: "Keep editing" }));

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
    // The slot's description names the drawer; its id is the small print under it.
    const drawer = await screen.findByRole("region", { name: "front" });
    expect(within(drawer).getByRole("heading", { name: "front" })).toBeTruthy();
    expect(within(drawer).getByText("S02")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(drawer));

    // Escape inside the instruction belongs to the field and keeps the drawer open.
    await user.click(within(drawer).getAllByRole("textbox")[0]);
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

  it("keeps an edited caption, and shows the trigger word once whether or not the caption starts with it", async () => {
    const user = userEvent.setup();
    vi.mocked(updateItem).mockRejectedValueOnce(new Error("boom")).mockResolvedValue({} as DatasetItem);
    renderStage(reviewing([item("S01"), item("S02"), item("S03", { caption: "ava_lora, a portrait S03" })]));
    expect(screen.getAllByText("ava_lora,")).toHaveLength(3);
    expect(screen.getByText((_, element) => element?.tagName === "P" && element.textContent === "ava_lora, a portrait S03")).toBeTruthy();

    await user.click(screen.getAllByRole("button", { name: /^Open / })[2]);
    expect((screen.getByRole("textbox", { name: "Caption" }) as HTMLTextAreaElement).value).toBe("ava_lora, a portrait S03");
    expect(screen.queryByText("ava_lora", { exact: true })).toBe(null);

    await user.click(screen.getAllByRole("button", { name: /^Open / })[0]);
    // The drawer swaps to the next image after the click, not during it. A caption without
    // the trigger word says, in its label, that training adds it.
    const withNote = { name: "Caption · training adds ava_lora first" };
    await waitFor(() => expect((screen.getByRole("textbox", withNote) as HTMLTextAreaElement).value).toBe("a portrait S01"));
    const caption = screen.getByRole("textbox", withNote) as HTMLTextAreaElement;
    expect(screen.getByText("ava_lora", { exact: true })).toBeTruthy();
    await user.clear(caption);
    await user.type(caption, "a smiling portrait");
    await user.tab();
    expect(updateItem).toHaveBeenCalledWith("item-S01", { caption: "a smiling portrait" });

    // A failed save is reported under the caption, and goes when the drawer closes.
    const failure = await screen.findByRole("alert");
    expect(caption.parentElement!.parentElement!.contains(failure)).toBe(true);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getAllByRole("button", { name: /^Open / })[0]);
    await screen.findByRole("textbox", withNote);
    expect(screen.queryByRole("alert")).toBe(null);
  });

  it("does not continue to training with fewer images than training needs, and says why when pressed", async () => {
    const user = userEvent.setup();
    renderStage(reviewing([item("S01"), item("S02"), item("S03")]));
    expect(primary().getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(primary().getAttribute("aria-describedby")!)!.textContent).toBe("At least 10 images");
    expect(screen.queryByRole("status")).toBe(null);

    // Nothing on screen clears this blocker, so the press answers with the reason itself.
    await user.click(primary());
    expect(screen.getByRole("status").textContent).toBe("At least 10 images");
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
    expect(primary().textContent).toBe("Continue to training");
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
    await user.click(screen.getByRole("button", { name: "Continue to training" }));
    expect(updateWorkflow).toHaveBeenCalledWith("wf-1", { current_step: "targets" });
  });

  it("rewrites every caption after a confirm that names the count, and a stalled run offers Try again", async () => {
    const user = userEvent.setup();
    // Clearing a caption is what the next read of the list shows.
    vi.mocked(updateItem).mockImplementation(async (id) => {
      datasetItems.state.items = (datasetItems.state.items as DatasetItem[]).map((each) =>
        each.id === id ? { ...each, caption: null } : each,
      );
      return {} as DatasetItem;
    });
    vi.mocked(runCaptions)
      .mockRejectedValueOnce(new ApiError({ code: REQUEST_TIMEOUT_CODE, message: "timed out", status: 0 }))
      .mockResolvedValueOnce({} as Awaited<ReturnType<typeof runCaptions>>);
    renderStage(reviewing(trainableItems(12)));

    await user.click(screen.getByRole("button", { name: "Rewrite captions" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Rewrite all 12 captions?" });
    expect(within(dialog).getByText("Captions you edited are replaced too.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Rewrite 12 captions" }));

    await waitFor(() => expect(runCaptions).toHaveBeenCalledWith("wf-1", { style: "natural_language", scope: "missing", overwrite_edited: true }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("This is taking longer than usual.");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(runCaptions).toHaveBeenCalledTimes(2));
    // One run per press: the captions the rewrite cleared do not start a run of their own.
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

      // The sheet is modal, so the page under it is inert to the pointer and hidden from
      // assistive tech; the browser's Back still reaches it.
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

    // A first visit composes the plan; until it lands the primary keeps its name.
    datasetItems.state = { status: "ready", items: [], jobs: [], error: null, isStale: false };
    const composing = renderStage(lora({ plan: null }));
    expect(updatePlanComposition).toHaveBeenCalled();
    expect(primary().textContent).toBe("Write instructions");
    expect(primary().matches(":disabled")).toBe(true);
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
    expect(screen.getByRole("button", { name: "Regenerate all" })).toBeTruthy();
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
    await waitFor(() => expect(screen.getByRole("button", { name: "Regenerate all" })).toBeTruthy());
    expect(screen.getByTestId("address").textContent).toBe("?phase=instructions");
  });
});
