import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/services/api-error";
import { setListedRenders } from "@/services/preview";
import { clearPublish, draftListing, recordPublish } from "@/services/publishing";
import type { Publish } from "@/services/publishing";
import { duplicateWorkflow } from "@/services/workflows";
import type { Workflow, WorkflowDetail } from "@/services/workflows";
import { renderRouted as render } from "@/test-utils";

import { PublishStage, nextVersionLabel } from "./PublishStage";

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
vi.mock("@/services/publishing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/publishing")>()),
  draftListing: vi.fn(),
  recordPublish: vi.fn(),
  clearPublish: vi.fn(),
}));
vi.mock("@/services/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workflows")>()),
  duplicateWorkflow: vi.fn(),
}));
vi.mock("@/services/preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/preview")>()),
  setListedRenders: vi.fn(),
}));

type DeliverablesState = { status: "loading" | "error" | "ready"; deliverables: unknown; examples: unknown[]; batches?: unknown[]; error: unknown };
const deliverables = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    state: { status: "ready", deliverables: null, examples: [], batches: [], error: null } as DeliverablesState,
    reload: vi.fn(),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** A reload answering while the screen is open. */
    arrive(next: DeliverablesState) {
      this.state = next;
      listeners.forEach((listener) => listener());
    },
  };
});
vi.mock("../wizard/use-deliverables", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useDeliverables: () => {
      const state = useSyncExternalStore(deliverables.subscribe, () => deliverables.state);
      return { ...state, batches: state.batches ?? [], reload: deliverables.reload };
    },
  };
});

const LISTING = {
  name: "Ava — character LoRA (SDXL)",
  description: "Ava as an SDXL character LoRA.",
  tags: ["character", "ava"],
  recommended: { weight_range: "0.7-0.9", steps: 30, cfg: 7, sampler: "dpmpp_2m_karras" },
  example_prompts: ["ava_lora, portrait, soft window light"],
  trigger_word: "ava_lora",
};
const TARGET = {
  targetId: "target-1",
  family: "sdxl",
  checkpointId: "sdxl-1.0",
  checkpointDisplay: "SDXL 1.0 base",
  outputName: "ava_sdxl",
  params: { network_dim: 16, epochs: 10 },
  runId: "run-1",
  runNumber: 1,
  final: { pathname: "workflows/wf-1/runs/run-1/ava_sdxl.safetensors", url: "/files/ava_sdxl.safetensors" },
  intermediates: [],
  samples: [],
  metrics: null,
  promptSnippet: "<lora:ava_sdxl:0.8> ava_lora",
};
const published = (destination: string, remoteUrl: string) =>
  ({ id: `pub-${destination}`, destination, status: "succeeded", remoteUrl, error: null, listing: {}, workflowId: "wf-1", createdAt: "", updatedAt: "" }) as Publish;

const workflow = { id: "wf-1", name: "Ava", triggerWord: "ava_lora", references: [{}, {}, {}], itemSummary: { total: 24, captioned: 24, byStatus: {} } } as unknown as WorkflowDetail;

const setSaveState = vi.fn();
const refresh = vi.fn(async () => undefined);
const SERVER_ERROR = () => new ApiError({ code: "INTERNAL", message: "Something went wrong", status: 500 });

function Address() {
  const location = useLocation();
  return (
    <>
      <span data-testid="address">{location.pathname}</span>
      <span data-testid="query">{location.search}</span>
    </>
  );
}
function renderStage(stageWorkflow: WorkflowDetail = workflow) {
  return render(
    <Routes>
      <Route path="*" element={<><PublishStage workflow={stageWorkflow} setSaveState={setSaveState} refresh={refresh} /><Address /></>} />
    </Routes>,
    { route: "/w/wf-1/publish" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  deliverables.state = { status: "ready", deliverables: { workflowId: "wf-1", triggerWord: "ava_lora", targets: [TARGET], publishes: [] }, examples: [], error: null };
  vi.mocked(draftListing).mockResolvedValue(LISTING);
});
afterEach(() => vi.unstubAllGlobals());

describe("PublishStage", () => {
  it("puts the file, the listing images, the listing and the destinations on one screen", async () => {
    const user = userEvent.setup();
    vi.mocked(setListedRenders).mockRejectedValueOnce(SERVER_ERROR()).mockResolvedValue(["r1.png"]);
    const batch = (id: string, runId: string, pathnames: string[]) => ({
      id,
      targetId: "target-1",
      status: "succeeded",
      listed: [],
      ratings: [],
      createdAt: "2026-12-01T10:00:00.000Z",
      request: { run_id: runId, renders: pathnames.map(() => ({ prompt: "ava_lora, portrait", lora_weight: 0.8 })) },
      results: { renders: pathnames.map((pathname) => ({ pathname, url: `/${pathname}`, seed: 1, lora_weight: 0.8 })) },
    });
    // Only the version that ships offers its images.
    deliverables.state = { ...deliverables.state, batches: [batch("b-1", "run-1", ["r0.png", "r1.png"]), batch("b-0", "run-0", ["old.png"])] };
    renderStage();
    expect(screen.getByText("ava_sdxl.safetensors")).toBeTruthy();
    // The file says which version ships, as picked on Review.
    expect(screen.getByText("Version 1 · SDXL 1.0 base · dim 16 · 10 epochs")).toBeTruthy();
    for (const download of screen.getAllByRole("link", { name: "Download" })) expect(download.getAttribute("href")).toBe("/files/ava_sdxl.safetensors");

    // Listing images are a plain grid: no prompts, no thumbs, one toggle per image.
    const images = screen.getByRole("heading", { name: "Listing images" }).closest("[data-publish-card]") as HTMLElement;
    // The images are picked before the listing is written, so they come first.
    const listingHeading = screen.getByRole("heading", { name: /^Listing$/ });
    expect(images.compareDocumentPosition(listingHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(images).getAllByRole("button").length).toBe(2);
    expect(within(images).queryByText("ava_lora, portrait")).toBe(null);
    expect(within(images).getByText("Pick the images the listing shows. With none picked, it shows them all.")).toBeTruthy();
    const second = within(images).getByRole("button", { name: "Add image 2 to the listing" });
    await user.click(second);
    // A failed save puts the pick back and offers a retry.
    expect(await within(images).findByText("Couldn't update the listing images.")).toBeTruthy();
    expect(second.getAttribute("aria-pressed")).toBe("false");
    await user.click(within(images).getByRole("button", { name: /try again/i }));
    expect(setListedRenders).toHaveBeenLastCalledWith("wf-1", "b-1", ["r1.png"]);
    expect(within(images).getByRole("button", { name: "Take image 2 off the listing" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(images).getByText("1 image picked for the listing")).toBeTruthy();
    expect(deliverables.reload).toHaveBeenCalled();

    expect(screen.getByRole("heading", { name: "Listing" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Destinations" })).toBeTruthy();
    expect(screen.getByText("<lora:ava_sdxl:0.8> ava_lora")).toBeTruthy();
    expect(screen.getByText("References").nextElementSibling?.textContent).toBe("3");

    // When Review shipped an earlier checkpoint, the file says so and only that
    // checkpoint's renders are offered.
    const atEpoch = (id: string, epochs: number[]) => ({
      ...batch(id, "run-1", epochs.map((epoch) => `${id}-e${epoch}.png`)),
      request: { run_id: "run-1", source: "training", renders: epochs.map((epoch) => ({ prompt: "ava_lora, portrait", lora_weight: 0.8, epoch })) },
      results: { renders: epochs.map((epoch) => ({ pathname: `${id}-e${epoch}.png`, url: `/${id}-e${epoch}.png`, seed: 1, lora_weight: 0.8, epoch })) },
    });
    deliverables.state = {
      ...deliverables.state,
      deliverables: { ...deliverables.state.deliverables!, targets: [{ ...TARGET, final: { ...TARGET.final!, epoch: 4, final: false } }] },
      batches: [atEpoch("t", [2, 4, 10])],
    };
    cleanup();
    renderStage();
    expect(screen.getByText("Version 1, epoch 4 · SDXL 1.0 base · dim 16 · 10 epochs")).toBeTruthy();
    const earlier = screen.getByRole("heading", { name: "Listing images" }).closest("[data-publish-card]") as HTMLElement;
    expect(within(earlier).getAllByRole("button").map((button) => button.querySelector("img")?.getAttribute("src"))).toEqual(["/t-e4.png"]);
  });

  it("leaves References out of the summary for an uploaded dataset", () => {
    renderStage({ ...workflow, sourceMode: "upload_dataset", references: [] });
    expect(screen.getByText("24 images")).toBeTruthy();
    expect(screen.queryByText("References")).toBe(null);
  });

  it("drafts a listing into editable fields", async () => {
    const user = userEvent.setup();
    vi.mocked(draftListing).mockRejectedValueOnce(SERVER_ERROR());
    renderStage();
    const listingCardDraft = () => screen.getAllByRole("button", { name: "Draft listing" }).find((button) => !button.closest("section"))!;
    await user.click(listingCardDraft());
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't draft the listing.");
    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(((await screen.findByRole("textbox", { name: "Title" })) as HTMLInputElement).value).toBe(LISTING.name);
    expect(setSaveState).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Description" }) as HTMLTextAreaElement).value).toBe(LISTING.description);
    expect((screen.getByRole("textbox", { name: "Tags" }) as HTMLInputElement).value).toBe("character, ava");
    expect((screen.getByRole("textbox", { name: "Example prompt" }) as HTMLInputElement).value).toBe(LISTING.example_prompts[0]);
  });

  it("keeps an edited listing in this browser across a reload", async () => {
    const user = userEvent.setup();
    const { unmount } = renderStage();
    await user.click(screen.getAllByRole("button", { name: "Draft listing" }).find((button) => !button.closest("section"))!);
    const title = await screen.findByRole("textbox", { name: "Title" });
    await user.clear(title);
    await user.type(title, "Ava, edited");
    unmount();

    renderStage();
    expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("Ava, edited");
    expect(draftListing).toHaveBeenCalledTimes(1);
  });

  it("opens the hand-off on every site, ticks off each step done, and copies a field", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const { unmount } = renderStage();
    const civitai = await screen.findByRole("region", { name: "civitai" });
    expect(await within(civitai).findByText("Download the file")).toBeTruthy();
    const toggle = within(civitai).getByRole("button", { name: "Publish here" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.querySelector(".lucide-chevron-down")).toBeTruthy();

    await user.click(toggle);
    expect(within(civitai).queryByText("Download the file")).toBe(null);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.querySelector(".lucide-chevron-right")).toBeTruthy();
    expect(screen.getByTestId("query").textContent).toBe("?destination=none");
    await user.click(toggle);
    expect(within(civitai).getByText("Download the file")).toBeTruthy();

    await user.click(within(civitai).getByRole("button", { name: "Draft listing" }));
    expect(((await screen.findByRole("textbox", { name: "Title" })) as HTMLInputElement).value).toBe(LISTING.name);
    expect(within(civitai).getByRole("link", { name: "civitai" }).getAttribute("href")).toBe("https://civitai.com/models/create");

    writeText.mockRejectedValueOnce(new Error("denied"));
    await act(async () => user.click(within(civitai).getByRole("button", { name: "Copy Title" })));
    expect(within(civitai).getByRole("alert").textContent).toContain("Couldn't copy. Select the text and copy it instead.");
    await act(async () => user.click(within(civitai).getByRole("button", { name: "Copy Title" })));
    expect(writeText).toHaveBeenCalledWith(LISTING.name);
    expect(within(civitai).getByText("Copied")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBe(null);

    // Each step done turns its number into a tick, said aloud too.
    const steps = () => within(civitai).getAllByRole("listitem");
    expect(steps()[1].textContent).toContain("Copy the listing, done");
    expect(steps()[0].textContent).not.toContain(", done");
    await user.click(within(civitai).getByRole("link", { name: "Download" }));
    await user.click(within(civitai).getByRole("link", { name: "civitai" }));
    expect(steps().slice(0, 3).every((step) => step.textContent?.includes("✓"))).toBe(true);
    expect(steps()[3].textContent).not.toContain("✓");
    // Saving the link finishes the hand-off, so it is the one primary button.
    expect(within(civitai).getByRole("button", { name: "Save link" }).className).toContain("bg-primary");

    // A creator back from the site's tab finds the ticks where they left them.
    unmount();
    renderStage();
    const civitaiAgain = await screen.findByRole("region", { name: "civitai" });
    expect(within(civitaiAgain).getAllByRole("listitem")[0].textContent).toContain("Download the file, done");

    // No site needs an API key for the hand-off: tensor.art opens its steps too.
    const tensor = screen.getByRole("region", { name: "tensor.art" });
    await user.click(within(tensor).getByRole("button", { name: "Publish here" }));
    expect(within(tensor).getByText("Download the file")).toBeTruthy();
    expect(within(tensor).getByRole("textbox", { name: "Model link on tensor.art" })).toBeTruthy();
  });

  it("records a pasted link, shows the LoRA live, and Duplicate as v2 opens the new LoRA's Subject", async () => {
    const user = userEvent.setup();
    vi.mocked(recordPublish).mockRejectedValueOnce(SERVER_ERROR()).mockResolvedValue(published("civitai", "https://civitai.com/models/1000001"));
    vi.mocked(duplicateWorkflow).mockResolvedValue({ id: "wf-2" } as Workflow);
    const { unmount } = renderStage();
    const civitai = await screen.findByRole("region", { name: "civitai" });
    await user.type(await within(civitai).findByRole("textbox", { name: "Model link on civitai" }), "https://civitai.com/models/1000001");
    await user.click(within(civitai).getByRole("button", { name: "Save link" }));
    const failure = await within(civitai).findByRole("alert");
    expect(failure.textContent).toContain("Couldn't save the link.");
    expect(setSaveState).not.toHaveBeenCalledWith("error");
    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(recordPublish).toHaveBeenLastCalledWith("wf-1", "civitai", "https://civitai.com/models/1000001", undefined);
    await waitFor(() => expect(deliverables.reload).toHaveBeenCalled());
    expect(setSaveState).toHaveBeenLastCalledWith("saved");
    // The LoRA is re-read so the stage rail marks Publish done at once.
    expect(refresh).toHaveBeenCalled();
    // The link landing while the screen is open plays the arrival: the card rises in and
    // the mark's red block drops onto its three bars.
    act(() =>
      deliverables.arrive({ ...deliverables.state, deliverables: { ...(deliverables.state.deliverables as object), publishes: [published("civitai", "https://civitai.com/models/1000001")] } }),
    );
    const landed = (await screen.findByRole("heading", { name: "Ava is live on civitai" })).closest("[data-arrived]");
    expect(landed).toBeTruthy();
    await waitFor(() => expect(landed!.querySelectorAll("rect[data-set]").length).toBe(4));
    expect(within(screen.getByRole("region", { name: "civitai" })).getByRole("button", { name: "Clear link" })).toBeTruthy();
    unmount();

    (deliverables.state.deliverables as { publishes: Publish[] }).publishes = [published("civitai", "https://civitai.com/models/1000001")];
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) } });
    renderStage();
    // Opened already live, the card is drawn whole and still.
    expect((await screen.findByRole("heading", { name: "Ava is live on civitai" })).closest("[data-arrived]")).toBe(null);
    await act(async () => user.click(screen.getByRole("button", { name: "Copy link" })));
    expect(screen.getByRole("alert").textContent).toContain("Couldn't copy. Select the text and copy it instead.");
    await user.click(screen.getByRole("button", { name: "Duplicate as v2" }));
    await waitFor(() => expect(screen.getByTestId("address").textContent).toBe("/w/wf-2/subject"));
  });

  it("refuses another site's link with the reason in the creator's language, and records nothing", async () => {
    const user = userEvent.setup();
    const refused = (code: string) =>
      new ApiError({ code: "VALIDATION_FAILED", message: "English from the server", status: 400, details: [{ field: "remote_url", message: code }] });
    vi.mocked(recordPublish).mockRejectedValueOnce(refused("wrong_site")).mockRejectedValueOnce(refused("not_a_link")).mockRejectedValue(refused("something_new"));
    renderStage();
    const civitai = await screen.findByRole("region", { name: "civitai" });
    const field = await within(civitai).findByRole("textbox", { name: "Model link on civitai" });
    await user.click(within(civitai).getByRole("button", { name: "Save link" }));
    expect(within(civitai).getByText("Paste the link to your model's page on civitai.")).toBeTruthy();
    expect(recordPublish).not.toHaveBeenCalled();
    // The field itself is marked and takes the cursor back, so the eye lands on what to fix.
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);

    await user.type(field, "https://tensor.art/models/1{Enter}");
    expect(await within(civitai).findByText("That link is not on civitai. Paste the link to your model's page there.")).toBeTruthy();
    await user.type(field, "{Enter}");
    expect(await within(civitai).findByText("That is not a link.")).toBeTruthy();
    // A reason this screen does not know yet reads as a plain failure, never the server's English.
    await user.type(field, "{Enter}");
    expect(await within(civitai).findByText("Couldn't save the link.")).toBeTruthy();
    expect(screen.queryByText("English from the server")).toBe(null);
    expect(deliverables.reload).not.toHaveBeenCalled();
    expect(setSaveState).toHaveBeenLastCalledWith("idle");
  });

  it("clears a recorded link after asking, and offers a retry under Clear link when it fails", async () => {
    const user = userEvent.setup();
    vi.mocked(clearPublish).mockRejectedValueOnce(SERVER_ERROR()).mockResolvedValue(published("civitai", ""));
    (deliverables.state.deliverables as { publishes: Publish[] }).publishes = [published("civitai", "https://civitai.com/models/1000001")];
    renderStage();
    await user.click(await screen.findByRole("button", { name: "Clear link" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("The LoRA will no longer show as published here. The model stays on civitai.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Clear link" }));
    expect(clearPublish).toHaveBeenCalledWith("wf-1", "civitai");
    const civitai = screen.getByRole("region", { name: "civitai" });
    const failure = await within(civitai).findByRole("alert");
    expect(failure.textContent).toContain("Couldn't clear the link. Try again.");
    expect(setSaveState).not.toHaveBeenCalledWith("error");
    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(clearPublish).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alertdialog")).toBe(null);
    await waitFor(() => expect(within(civitai).queryByRole("alert")).toBe(null));
  });

  it("says the file is still loading, or offers a retry when it cannot load, without calling it missing", async () => {
    deliverables.state = { status: "loading", deliverables: null, examples: [], error: null };
    const loading = renderStage();
    expect(await within(await screen.findByRole("region", { name: "civitai" })).findByText("Download the file")).toBeTruthy();
    expect(screen.queryByText("No trained file yet")).toBe(null);
    loading.unmount();

    deliverables.state = { status: "error", deliverables: null, examples: [], error: new Error("boom") };
    renderStage();
    const civitai = await screen.findByRole("region", { name: "civitai" });
    expect(await within(civitai).findByText("The file couldn't load. Try again in Files.")).toBeTruthy();
    expect(screen.queryByText("No trained file yet")).toBe(null);
    await userEvent.setup().click(screen.getByRole("button", { name: /try again/i }));
    expect(deliverables.reload).toHaveBeenCalled();
  });
});

it("names the next version from the current one", () => {
  expect(nextVersionLabel("Ava")).toBe("v2");
  expect(nextVersionLabel("Ava v2")).toBe("v3");
});
