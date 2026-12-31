import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/services/api-error";
import { runCaptions, uploadItems } from "@/services/dataset";
import type { DatasetItem } from "@/services/dataset";
import { listJobs } from "@/services/jobs";
import { addReference, createWorkflow, refineReference, removeReference, updateWorkflow } from "@/services/workflows";
import type { Reference, Workflow, WorkflowDetail } from "@/services/workflows";
import { renderRouted as render } from "@/test-utils";

import { SubjectStage } from "./SubjectStage";

vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  createWorkflow: vi.fn(),
  updateWorkflow: vi.fn(),
  addReference: vi.fn(),
  removeReference: vi.fn(),
  refineReference: vi.fn(),
}));

vi.mock("@/services/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/jobs")>()),
  listJobs: vi.fn(async () => []),
}));

vi.mock("@/services/dataset", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/dataset")>()),
  uploadItems: vi.fn(),
  deleteItem: vi.fn(),
  runCaptions: vi.fn(),
}));

// Canvas does not exist in jsdom; the downscale has its own suite.
vi.mock("../wizard/downscale-image", () => ({ downscaleForUpload: async (file: File) => file }));

const datasetItems = vi.hoisted(() => ({
  state: { status: "ready" as "loading" | "error" | "ready", items: [] as unknown[], error: null as unknown },
  reload: vi.fn(),
}));
vi.mock("../wizard/use-dataset-items", () => ({
  useDatasetItems: () => ({ ...datasetItems.state, totalRecords: datasetItems.state.items.length, jobs: [], reload: datasetItems.reload }),
}));

const createMock = vi.mocked(createWorkflow);
const updateMock = vi.mocked(updateWorkflow);
const addReferenceMock = vi.mocked(addReference);
const removeReferenceMock = vi.mocked(removeReference);
const refineReferenceMock = vi.mocked(refineReference);
const uploadMock = vi.mocked(uploadItems);
const captionsMock = vi.mocked(runCaptions);

function lora(overrides: Partial<WorkflowDetail> = {}): WorkflowDetail {
  return {
    id: "wf-1",
    name: "Ava",
    triggerWord: null,
    type: "character",
    family: "sdxl",
    sourceMode: "dataset_expand",
    currentStep: "start",
    description: null,
    clothingMode: "plain_fitted",
    clothingDescription: null,
    recommendedWeight: null,
    effort: null,
    testPrompts: null,
    createdAt: "2026-10-20T09:00:00.000Z",
    updatedAt: "2026-10-24T09:00:00.000Z",
    references: [],
    plan: null,
    itemSummary: { total: 0, captioned: 0, byStatus: {} },
    trained: false,
    targets: [],
    testPromptsDefault: [],
    publishedOn: [],
    ...overrides,
  };
}

function reference(position: number): Reference {
  return {
    id: `ref-${position}`,
    position,
    url: `https://cdn.test/ref-${position}.png`,
    thumbnailUrl: null,
    label: null,
  } as Reference;
}

function item(index: number): DatasetItem {
  return { id: `item-${index}`, url: `https://cdn.test/item-${index}.png`, label: null } as DatasetItem;
}

function Address() {
  const location = useLocation();
  return (
    <>
      <span data-testid="address">{location.pathname + location.search}</span>
      <span data-testid="handoff">{JSON.stringify(location.state ?? null)}</span>
    </>
  );
}

const shell = { refresh: vi.fn(async () => undefined), applyWorkflow: vi.fn(), setSaveState: vi.fn() };

function renderStage(workflow: WorkflowDetail | null) {
  return render(
    <Routes>
      <Route
        path="*"
        element={
          <>
            <SubjectStage workflow={workflow} {...shell} />
            <Address />
          </>
        }
      />
    </Routes>,
    { route: workflow ? `/w/${workflow.id}/subject` : "/w/new/subject" },
  );
}

const primary = () => screen.getAllByRole("button").find((button) => button.className.includes("bg-primary"))!;

beforeEach(() => {
  vi.clearAllMocks();
  datasetItems.state = { status: "ready", items: [], error: null };
  updateMock.mockImplementation(async (id, patch) => ({ ...lora({ id }), ...patch }) as unknown as Workflow);
});

describe("SubjectStage on a new LoRA", () => {
  it("collects everything the dataset needs on one screen, and names a gap at its field on Continue", async () => {
    const user = userEvent.setup();
    renderStage(null);

    expect(screen.getByRole("heading", { level: 1, name: "Subject" })).toBeTruthy();
    // A LoRA's name, not a person's: the browser offers no autofill.
    expect(screen.getByRole("textbox", { name: "Name" }).getAttribute("autocomplete")).toBe("off");
    expect(screen.getByRole("textbox", { name: "Trigger word" })).toBeTruthy();
    const types = within(screen.getByRole("group", { name: "Type" })).getAllByRole("radio");
    expect(types).toHaveLength(7);
    expect(screen.getByRole("radio", { name: /Character/ })).toHaveProperty("checked", true);
    // Character is the proven type; every other type is marked Experimental.
    expect(types.map((radio) => /Experimental/.test(radio.closest("label")!.textContent!))).toEqual([
      false, true, true, true, true, true, true,
    ]);
    expect(screen.getByRole("radiogroup", { name: "Base model family" })).toBeTruthy();
    // Effort starts at Standard; what each level costs sits behind the help mark, with no counts.
    const effort = screen.getByRole("radiogroup", { name: "Effort" });
    expect(within(effort).getByRole("radio", { name: "Standard" }).getAttribute("aria-checked")).toBe("true");
    const effortHelp = document.getElementById(effort.getAttribute("aria-describedby")!)!;
    expect(effortHelp.textContent).toContain("Low · Quickest and cheapest. Rougher results.");
    expect(effortHelp.textContent).not.toMatch(/\d/);
    expect(screen.getByRole("radiogroup", { name: "Source" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Reference photos" })).toBeTruthy();
    // Continue stays the action; what it still needs is its description, not a visible note.
    expect(screen.getByRole("button", { name: "Continue to dataset" })).toBe(primary());
    expect(primary().matches(":disabled")).toBe(false);
    const missing = document.getElementById(primary().getAttribute("aria-describedby")!)!;
    expect(missing.textContent).toBe("Add a name");
    expect(missing.className).toBe("sr-only");
    expect(screen.queryByRole("alert")).toBe(null);
    // A photo can come before the name.
    expect(screen.getByText("PNG or JPEG · 5 slots left")).toBeTruthy();
    expect(screen.getByLabelText("Add a reference").matches(":disabled")).toBe(false);

    // Pressed with no name, Continue takes the creator to the field and says what to do there.
    await user.click(primary());
    const name = screen.getByRole("textbox", { name: "Name" });
    expect(document.activeElement).toBe(name);
    const nameError = screen.getByRole("alert");
    expect(nameError.textContent).toBe("Add a name");
    expect(name.getAttribute("aria-describedby")).toContain(nameError.id);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    // Filled in, the message goes; the next gap waits for the next press.
    await user.type(name, "M");
    expect(screen.queryByRole("alert")).toBe(null);
  });

  it("takes a photo before the name, creating the LoRA as Untitled LoRA", async () => {
    const user = userEvent.setup();
    let finishCreate: (created: Workflow) => void = () => undefined;
    createMock.mockReturnValue(new Promise((resolve) => (finishCreate = resolve)));
    addReferenceMock.mockResolvedValue(reference(1));
    renderStage(null);

    await user.upload(screen.getByLabelText("Add a reference"), new File(["x"], "front.png", { type: "image/png" }));
    // The photo shows as a pending tile from the pick, while the create is still out,
    // and the drop area goes rather than spinning first.
    expect(await screen.findByText("front.png")).toBeTruthy();
    expect(screen.getByText("Uploading")).toBeTruthy();
    expect(screen.queryByText("Drop photos here")).toBe(null);
    finishCreate({ ...lora({ id: "wf-untitled", name: "Untitled LoRA" }) } as Workflow);

    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-untitled/subject"));
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ name: "Untitled LoRA" }));
    expect(addReferenceMock).toHaveBeenCalledWith("wf-untitled", expect.any(File));
  });

  it("takes a photo as soon as the name has text, and creates the LoRA before sending it", async () => {
    const user = userEvent.setup();
    createMock.mockResolvedValue({ ...lora({ id: "wf-new", name: "Mei" }) } as Workflow);
    addReferenceMock.mockResolvedValue(reference(1));
    renderStage(null);
    const browse = screen.getByLabelText("Add a reference");

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Mei");
    // Still in the name field: nothing is saved yet, but the screen has moved on.
    expect(createMock).not.toHaveBeenCalled();
    expect(screen.getByText("Add at least one reference photo")).toBeTruthy();
    await user.upload(browse, new File(["x"], "front.png", { type: "image/png" }));

    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-new/subject"));
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(addReferenceMock).toHaveBeenCalledWith("wf-new", expect.any(File));
    expect(createMock.mock.invocationCallOrder[0]).toBeLessThan(addReferenceMock.mock.invocationCallOrder[0]);
    const handoff = JSON.parse(screen.getByTestId("handoff").textContent ?? "null");
    expect(handoff.workflow.references).toEqual([reference(1)]);
  });

  it("suggests the trigger word from the name until the creator types one", async () => {
    const user = userEvent.setup();
    createMock.mockReturnValue(new Promise(() => {}));
    renderStage(null);
    const trigger = screen.getByRole("textbox", { name: "Trigger word" }) as HTMLInputElement;

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Mei Ling");
    expect(trigger.value).toBe("meiling_lora");

    await user.clear(trigger);
    await user.type(trigger, "m31");
    await user.type(screen.getByRole("textbox", { name: "Name" }), " Two");
    expect(trigger.value).toBe("m31");
  });

  it("creates the LoRA when the name is left, then moves the address to it", async () => {
    const user = userEvent.setup();
    createMock.mockResolvedValue({ ...lora({ id: "wf-new", name: "Mei" }) } as Workflow);
    renderStage(null);

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Mei");
    await user.tab();

    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-new/subject"));
    expect(createMock).toHaveBeenCalledWith({
      name: "Mei",
      type: "character",
      family: "sdxl",
      effort: "standard",
      trigger_word: "mei_lora",
      description: null,
    });
    expect(updateMock).toHaveBeenCalledWith("wf-new", { source_mode: "dataset_expand" });
    const handoff = JSON.parse(screen.getByTestId("handoff").textContent ?? "null");
    expect(handoff.workflow.id).toBe("wf-new");
    expect(handoff.focus).toBe("lora-trigger");
  });

  it("still creates the LoRA when the creator leaves by a link, but does not pull them back", async () => {
    const user = userEvent.setup();
    let finishCreate: (created: Workflow) => void = () => undefined;
    createMock.mockReturnValue(new Promise((resolve) => (finishCreate = resolve)));
    const { router } = renderStage(null);

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Mei");
    await user.tab();
    expect(createMock).toHaveBeenCalledTimes(1);
    await act(async () => router.navigate("/"));
    await act(async () => finishCreate({ ...lora({ id: "wf-new", name: "Mei" }) } as Workflow));

    expect(screen.getByTestId("address").textContent).toBe("/");
  });

  it("saves a choice made while the create was out before moving on", async () => {
    let finishCreate: (created: Workflow) => void = () => undefined;
    createMock.mockReturnValue(new Promise((resolve) => (finishCreate = resolve)));
    renderStage(null);

    const name = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Mei" } });
    fireEvent.blur(name);
    fireEvent.click(screen.getByRole("radio", { name: /Clothing/ }));
    finishCreate(lora({ id: "wf-new", name: "Mei" }) as Workflow);

    await waitFor(() =>
      expect(updateMock).toHaveBeenCalledWith("wf-new", { source_mode: "dataset_expand", type: "clothing" }),
    );
  });

  it("keeps the screen and says why when the create fails", async () => {
    const user = userEvent.setup();
    createMock.mockRejectedValue(
      new ApiError({ code: "UNKNOWN", message: "Couldn't create this LoRA.", status: 500, correlationId: "corr-9" }),
    );
    renderStage(null);

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Mei");
    await user.tab();

    expect(await screen.findByText("Couldn't create this LoRA.")).toBeTruthy();
    expect(screen.getByText(/corr-9/)).toBeTruthy();
    expect(screen.getByTestId("address").textContent).toBe("/w/new/subject");

    createMock.mockResolvedValue({ ...lora({ id: "wf-new", name: "Mei" }) } as Workflow);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-new/subject"));
  });
});

describe("SubjectStage on a saved LoRA", () => {
  it("opens a reference photo and sends a change to replace it", async () => {
    const user = userEvent.setup();
    vi.mocked(listJobs).mockResolvedValue([]);
    refineReferenceMock.mockResolvedValue({
      id: "job-1",
      type: "reference_edit",
      subjectId: "ref-1",
      runpodRequestId: null,
      status: "queued",
      progress: null,
      error: null,
      createdAt: "2026-10-25T00:00:00.000Z",
      updatedAt: "2026-10-25T00:00:00.000Z",
    });
    renderStage(lora({ currentStep: "references", references: [{ ...reference(1), workflowId: "wf-1" }] }));

    await user.click(screen.getByRole("button", { name: "Edit reference 1" }));
    const panel = screen.getByRole("region", { name: "Edit reference 1" });
    expect(within(panel).getByText("Edits this photo only. The result replaces it.")).toBeTruthy();
    expect(within(panel).getByRole("link").getAttribute("href")).toBe("https://cdn.test/ref-1.png");
    expect(within(panel).getByRole("button", { name: "Remove" })).toBeTruthy();
    const field = within(panel).getByRole("textbox", { name: "Refine this photo (optional)" });
    const refine = within(panel).getByRole("button", { name: "Refine" });
    expect(refine).toHaveProperty("disabled", true);

    await user.type(field, "Soften the light");
    await user.click(refine);
    expect(refineReferenceMock).toHaveBeenCalledWith("ref-1", "Soften the light");
  });

  it("names what is missing beside Continue, takes the creator there on press, and waits for a photo on its way", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    function RefreshingStage() {
      const [workflow, setWorkflow] = useState(lora());
      return (
        <SubjectStage
          workflow={workflow}
          {...shell}
          refresh={async () => setWorkflow(lora({ references: [reference(1)] }))}
        />
      );
    }
    render(
      <Routes>
        <Route
          path="*"
          element={
            <>
              <RefreshingStage />
              <Address />
            </>
          }
        />
      </Routes>,
      { route: "/w/wf-1/subject" },
    );
    expect(screen.getByRole("button", { name: "Continue to dataset" })).toBe(primary());
    expect(screen.getByText("Add at least one reference photo").className).toBe("sr-only");

    await user.click(primary());

    expect(document.activeElement).toBe(screen.getByLabelText("Add a reference"));
    // Named under the photos, where the creator now is, not only to a screen reader.
    expect(screen.getByRole("alert").textContent).toBe("Add at least one reference photo");
    expect(updateMock).not.toHaveBeenCalled();

    // Pressed while a photo is still uploading, Continue waits for it in place.
    let finishUpload: (added: Reference) => void = () => undefined;
    addReferenceMock.mockReturnValueOnce(new Promise((resolve) => (finishUpload = resolve)));
    await user.upload(screen.getByLabelText("Add a reference"), new File(["x"], "front.png", { type: "image/png" }));
    scrollIntoView.mockClear();
    await user.click(primary());
    // The label stays; the spinner and the status line say it is waiting.
    expect(screen.getByRole("button", { name: "Continue to dataset" })).toBe(primary());
    expect(primary().getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Waiting for upload…");
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();

    finishUpload(reference(1));
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/dataset"));
    expect(screen.queryByText("Add at least one reference photo")).toBe(null);
    expect(updateMock).toHaveBeenCalledWith("wf-1", { current_step: "plan", trigger_word: "ava_lora" });
  });

  it("uploads a reference and offers no slot past the fifth", async () => {
    const user = userEvent.setup();
    function NameThenReload() {
      const [workflow, setWorkflow] = useState(lora());
      return (
        <>
          <button type="button" onClick={() => setWorkflow((current) => lora({ ...current, name: "Ava 2" }))}>
            Rename on the server
          </button>
          <button type="button" onClick={() => setWorkflow(lora())}>
            Reload the LoRA
          </button>
          <SubjectStage workflow={workflow} {...shell} />
          <Address />
        </>
      );
    }
    const named = render(
      <Routes>
        <Route path="*" element={<NameThenReload />} />
      </Routes>,
      { route: "/w/wf-1/subject" },
    );
    const nameBox = () => screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
    // A reload that carries a new saved name still fills a field the creator has not changed.
    await user.click(screen.getByRole("button", { name: "Rename on the server" }));
    expect(nameBox().value).toBe("Ava 2");
    await user.type(nameBox(), " Lin");
    // The photo upload reloads the LoRA with the name from before this edit. The typed name stays.
    await user.click(screen.getByRole("button", { name: "Reload the LoRA" }));
    expect(nameBox().value).toBe("Ava 2 Lin");
    named.unmount();

    let finishFourth: (value: Reference) => void = () => {};
    addReferenceMock
      .mockResolvedValueOnce({ ...reference(3), workflowId: "wf-1" })
      .mockReturnValueOnce(new Promise((resolve) => (finishFourth = resolve)));
    const { unmount } = renderStage(lora({ references: [reference(1), reference(2)] }));

    await user.upload(screen.getByLabelText("Add a reference"), [
      new File(["x"], "three.png", { type: "image/png" }),
      new File(["y"], "four.png", { type: "image/png" }),
    ]);
    expect(addReferenceMock).toHaveBeenCalledWith("wf-1", expect.any(File));
    // Each photo re-reads the LoRA as it lands, so the stage rail counts it before the
    // rest of the batch is in.
    await waitFor(() => expect(shell.refresh).toHaveBeenCalledTimes(1));
    // The photo shows from its own upload answer, before the reloaded LoRA lists it.
    expect(screen.getAllByRole("img", { name: /reference/i })).toHaveLength(3);
    await act(async () => finishFourth({ ...reference(4), workflowId: "wf-1" }));
    expect(screen.getAllByRole("img", { name: /reference/i })).toHaveLength(4);
    unmount();

    // Once a photo is in, the next is added from a tile at the end of the row, not the
    // drop area. A drop skips the picker's file filter; a GIF is refused before anything is sent.
    addReferenceMock.mockClear();
    const { unmount: unmountDrop } = renderStage(lora({ references: [reference(1)] }));
    expect(screen.queryByText("Drop photos here")).toBe(null);
    expect(screen.getByText("4 slots left", { exact: false })).toBeTruthy();
    // A file named .png that the browser cannot decode is refused too, before it can
    // become a broken tile.
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async (file: File) => {
        if (file.name === "broken.png") throw new DOMException("not an image", "InvalidStateError");
        return { close: () => undefined };
      }),
    );
    fireEvent.drop(screen.getByText("Add photo").closest("label")!, {
      dataTransfer: {
        files: [
          new File(["g"], "anim.gif", { type: "image/gif" }),
          new File(["not an image"], "broken.png", { type: "image/png" }),
        ],
      },
    });
    expect(
      await screen.findByText("anim.gif was not added: GIF files are not accepted. Choose a PNG or JPEG image."),
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "anim.gif was not added: GIF files are not accepted. Choose a PNG or JPEG image." +
        "broken.png was not added: it could not be read as an image.",
    );
    expect(addReferenceMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    unmountDrop();

    renderStage(lora({ references: [1, 2, 3, 4, 5].map(reference) }));
    expect(screen.getAllByRole("img")).toHaveLength(5);
    expect(screen.queryByLabelText("Add a reference")).toBe(null);
  });

  it("removes a photo behind a confirm that names the action, then hands focus to the next one", async () => {
    const user = userEvent.setup();
    removeReferenceMock.mockResolvedValue(undefined as Awaited<ReturnType<typeof removeReference>>);
    function RefreshingStage() {
      const [workflow, setWorkflow] = useState(lora({ references: [1, 2, 3].map(reference) }));
      return (
        <SubjectStage
          workflow={workflow}
          {...shell}
          refresh={async () => {
            const removed = new Set(removeReferenceMock.mock.calls.map(([id]) => id));
            setWorkflow((previous) => ({ ...previous, references: previous.references.filter((ref) => !removed.has(ref.id)) }));
          }}
        />
      );
    }
    render(
      <>
        <RefreshingStage />
        <Address />
      </>,
      { route: "/w/wf-1/subject" },
    );
    const removeButtons = () => screen.getAllByRole("button", { name: "Remove" });

    await user.click(removeButtons()[1]);
    const dialog = screen.getByRole("alertdialog", { name: "Remove this reference?" });
    expect(within(dialog).getByText("This can't be undone.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
    expect(removeReferenceMock).toHaveBeenCalledWith("ref-2");
    // Focus moves to the Remove button now in the removed photo's place.
    await waitFor(() => expect(document.activeElement).toBe(removeButtons()[1]));

    // With no photo after it, focus goes to the tile that adds one.
    await user.click(removeButtons()[1]);
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Add a reference")));

    // The phone sheet covers the tile, so Remove in the panel uses the same confirm.
    await user.click(screen.getByRole("button", { name: "Edit reference 1" }));
    const panel = screen.getByRole("region", { name: "Edit reference 1" });
    await user.click(within(panel).getByRole("button", { name: "Remove" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(removeReferenceMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/subject?reference=ref-1");

    await user.click(within(panel).getByRole("button", { name: "Remove" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Edit reference 1" })).toBeNull();
      expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/subject");
    });
    expect(removeReferenceMock).toHaveBeenCalledWith("ref-1");
  });

  it("continues to the plan once a reference is in, with a retry beside it if that fails", async () => {
    const user = userEvent.setup();
    let failContinue: (cause: unknown) => void = () => undefined;
    updateMock.mockReturnValueOnce(new Promise((_, reject) => (failContinue = reject)));
    renderStage(lora({ references: [reference(1)] }));

    expect(screen.getByRole("button", { name: "Continue to dataset" })).toBe(primary());
    await user.click(primary());
    // Busy, not greyed out: the button keeps its colour and label, and ignores a second press.
    expect(primary().getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("button", { name: "Continue to dataset" })).toBe(primary());
    await user.click(primary());
    expect(updateMock).toHaveBeenCalledTimes(1);

    failContinue(new ApiError({ code: "UNKNOWN", message: "boom", status: 500 }));
    expect(await screen.findByText("Couldn't move on to the dataset.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/dataset"));
    expect(updateMock).toHaveBeenCalledWith("wf-1", { current_step: "plan", trigger_word: "ava_lora" });
    expect(captionsMock).not.toHaveBeenCalled();
  });

  it("saves a type or effort change straight away, and keeps the type once a plan exists", async () => {
    const user = userEvent.setup();
    const { unmount } = renderStage(lora());
    await user.click(screen.getByRole("radio", { name: /Location/ }));
    expect(updateMock).toHaveBeenCalledWith("wf-1", { type: "location" });
    await user.click(screen.getByRole("radio", { name: "Max" }));
    expect(updateMock).toHaveBeenCalledWith("wf-1", { effort: "max" });
    unmount();

    renderStage(lora({ currentStep: "plan", plan: {} as WorkflowDetail["plan"] }));
    expect(screen.getByRole("radio", { name: /Location/ }).matches(":disabled")).toBe(true);
  });

  it("refuses a trigger word that is not one token, without saving it", async () => {
    const user = userEvent.setup();
    renderStage(lora());
    const trigger = screen.getByRole("textbox", { name: "Trigger word" });

    await user.clear(trigger);
    await user.type(trigger, "my trigger word!");
    await user.tab();

    expect(screen.getByText("Use one word: letters, digits and _ only, no spaces.")).toBeTruthy();
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    expect(updateMock).not.toHaveBeenCalled();
    expect(screen.getByText("Use a one-word trigger word")).toBeTruthy();

    await user.clear(trigger);
    await user.type(trigger, "mytrigger");
    expect(screen.queryByText("Use one word: letters, digits and _ only, no spaces.")).toBe(null);
    await user.tab();
    expect(updateMock).toHaveBeenCalledWith("wf-1", { trigger_word: "mytrigger" });
  });

  it("puts a refused change back and says why", async () => {
    const user = userEvent.setup();
    updateMock.mockRejectedValueOnce(
      new ApiError({ code: "WORKFLOW_TYPE_SET", message: "This LoRA already has a dataset plan.", status: 409 }),
    );
    renderStage(lora());

    await user.click(screen.getByRole("radio", { name: /Location/ }));

    expect(await screen.findByText("This LoRA already has a dataset plan.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Character/ })).toHaveProperty("checked", true);
    // The message sits under the control, so the header's save indicator does not repeat it.
    expect(shell.setSaveState).toHaveBeenLastCalledWith("idle");
    expect(shell.setSaveState).not.toHaveBeenCalledWith("error");
  });

  it("fixes the family once the dataset is captioned, and the effort once it is generated", () => {
    renderStage(lora({ currentStep: "trigger", itemSummary: { total: 24, captioned: 24, byStatus: {} } }));
    const flux = within(screen.getByRole("radiogroup", { name: "Base model family" })).getByRole("radio", { name: "Flux" });
    expect(flux.matches(":disabled")).toBe(true);
    expect(within(screen.getByRole("radiogroup", { name: "Effort" })).getByRole("radio", { name: "Low" }).matches(":disabled")).toBe(true);
  });
});

describe("SubjectStage with the creator's own dataset", () => {
  const ownDataset = (count: number) =>
    lora({ sourceMode: "upload_dataset", itemSummary: { total: count, captioned: 0, byStatus: {} } });

  it("counts down to ten images on the primary action", () => {
    datasetItems.state.items = [1, 2, 3].map(item);
    renderStage(ownDataset(3));
    expect(screen.getByRole("heading", { level: 2, name: "Your dataset" })).toBeTruthy();
    expect(screen.getByText("Add 7 more images")).toBeTruthy();
  });

  it("captions the images and opens Dataset on them", async () => {
    const user = userEvent.setup();
    datasetItems.state.items = Array.from({ length: 10 }, (_, index) => item(index));
    captionsMock.mockResolvedValue({} as Awaited<ReturnType<typeof runCaptions>>);
    renderStage(ownDataset(10));

    await user.click(primary());

    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-1/dataset"));
    // The trigger word is saved first, because captions carry it.
    expect(updateMock).toHaveBeenCalledWith("wf-1", { current_step: "captions", trigger_word: "ava_lora" });
    expect(captionsMock).toHaveBeenCalledWith("wf-1", {
      style: "natural_language",
      scope: "missing",
      overwrite_edited: false,
    });
    expect(updateMock.mock.invocationCallOrder[0]).toBeLessThan(captionsMock.mock.invocationCallOrder[0]);
  });

  it("uploads each image in its own request, and refuses any other file before sending it", async () => {
    const user = userEvent.setup({ applyAccept: false });
    uploadMock.mockResolvedValue({} as Awaited<ReturnType<typeof uploadItems>>);
    renderStage(ownDataset(0));

    await user.upload(screen.getByLabelText("Browse files"), [
      new File(["a"], "a.png", { type: "image/png" }),
      new File(["n"], "notes.txt", { type: "text/plain" }),
      new File(["b"], "b.png", { type: "image/png" }),
    ]);

    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(2));
    // Worded as the reference photos word it, and with no error reference.
    expect(screen.getByRole("alert").textContent).toBe(
      "notes.txt was not added: TXT files are not accepted. Choose a PNG, JPEG or WebP image.",
    );
    // The browse button keeps its label while the batch is out.
    expect(screen.getByText("Browse files")).toBeTruthy();
    expect(datasetItems.reload).toHaveBeenCalled();
    expect(shell.refresh).toHaveBeenCalled();
  });

  it("pins the source once images are uploaded", () => {
    renderStage(ownDataset(3));
    const references = within(screen.getByRole("radiogroup", { name: "Source" })).getByRole("radio", {
      name: "Generate from photos",
    });
    expect(references.matches(":disabled")).toBe(true);
  });

  it("draws placeholders while the images load, and a retry when they fail", async () => {
    datasetItems.state = { status: "loading", items: [], error: null };
    const { unmount } = renderStage(ownDataset(3));
    expect(screen.queryByLabelText("Browse files")).toBe(null);
    unmount();

    datasetItems.state = { status: "error", items: [], error: new Error("boom") };
    renderStage(ownDataset(3));
    expect(screen.getByText("Couldn't load your uploads.")).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: /try again/i }));
    expect(datasetItems.reload).toHaveBeenCalled();
  });

  it("offers the drop target with the count on an empty dataset", () => {
    renderStage(ownDataset(0));
    expect(screen.getByLabelText("Browse files")).toBeTruthy();
    expect(screen.getByText("0 images")).toBeTruthy();
  });
});
