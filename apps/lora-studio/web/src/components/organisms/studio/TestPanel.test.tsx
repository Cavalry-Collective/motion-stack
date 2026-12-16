import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { ConfirmProvider } from "@/components/molecules/ConfirmDialog";
import { formatDateTime } from "@/lib/format-date";
import { createPreview, deletePreviewBatch, rateRender, suggestPrompt } from "@/services/preview";
import type { PreviewBatch } from "@/services/preview";
import type { TrainingTarget } from "@/services/training";
import { renderRouted as render } from "@/test-utils";

import { TestPanel } from "./TestPanel";

vi.mock("./reference-image", () => ({
  readReferenceImage: vi.fn(async () => ({ data: "cGhvdG8=", contentType: "image/jpeg", previewUrl: "data:image/jpeg;base64,cGhvdG8=" })),
}));

vi.mock("@/services/preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/preview")>()),
  createPreview: vi.fn(),
  deletePreviewBatch: vi.fn(),
  rateRender: vi.fn(),
  suggestPrompt: vi.fn(),
}));

const previews = vi.hoisted(() => ({ state: { status: "ready", batches: [] as unknown[], error: null as unknown }, reload: vi.fn() }));
vi.mock("../wizard/use-dataset-items", () => ({
  useDatasetItems: () => ({
    items: [
      { id: "item-1", url: "/item-1.png", thumbnailUrl: "/item-1-small.webp" },
      { id: "item-2", url: "/item-2.png", thumbnailUrl: null },
    ],
  }),
}));
vi.mock("../wizard/use-previews", () => ({ usePreviews: () => ({ ...previews.state, reload: previews.reload }) }));

/** The image prompt is folded under the results until the creator asks for it. */
function openOwnPrompt() {
  fireEvent.click(screen.getByRole("button", { name: "Render your own prompt" }));
}

const target = (family: TrainingTarget["family"]) =>
  ({ id: "target-1", family, checkpointId: "sdxl-1.0", checkpointDisplay: "SDXL 1.0 base" }) as TrainingTarget;

beforeEach(() => {
  vi.clearAllMocks();
  previews.state = { status: "ready", batches: [], error: null };
});

describe("TestPanel", () => {
  it("shows the results first, then turns the creator's words, or an image, into a prompt rendered at three weights on one seed", async () => {
    const user = userEvent.setup();
    let written: (prompt: string) => void = () => {};
    vi.mocked(suggestPrompt).mockReturnValueOnce(new Promise((resolve) => (written = resolve)));
    vi.mocked(createPreview).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({} as PreviewBatch);
    render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} />);
    // The results come before the prompt box, which is folded until asked for, and Render is
    // not the stage's primary action.
    const results = screen.getByRole("heading", { name: "Results" });
    expect(screen.queryByRole("textbox", { name: "Image prompt" })).toBe(null);
    openOwnPrompt();
    const promptBox = screen.getByRole("textbox", { name: "Image prompt" });
    expect(results.compareDocumentPosition(promptBox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Surprise me" })).toBe(null);
    // The sampler settings wait behind Advanced, and the model's prompt behind its own link.
    expect(screen.queryByRole("spinbutton", { name: "Steps" })).toBe(null);
    expect(screen.queryByRole("textbox", { name: "Prompt" })).toBe(null);

    const words = screen.getByRole("textbox", { name: "Image prompt" });
    const renderButton = screen.getByRole("button", { name: "Render" });
    expect(renderButton.matches(":disabled")).toBe(true);
    await user.type(words, "walking down a rainy street, at night");

    await user.click(renderButton);
    // While busy, Render keeps its label, spins, and ignores a second press.
    expect(renderButton.getAttribute("aria-busy")).toBe("true");
    await user.click(renderButton);
    expect(suggestPrompt).toHaveBeenCalledTimes(1);
    expect(suggestPrompt).toHaveBeenCalledWith("wf-1", { description: "walking down a rainy street, at night"});
    written("ava_lora, 1person, walking, rain, street, night");

    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't start rendering.");
    expect(failure.parentElement!.contains(renderButton)).toBe(true);
    vi.mocked(suggestPrompt).mockResolvedValueOnce("ava_lora, 1person, walking, rain, street, night");
    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(createPreview).toHaveBeenCalledTimes(2));
    const [, body] = vi.mocked(createPreview).mock.calls[1];
    expect(body.description).toBe("walking down a rainy street, at night");
    expect(body.renders.map((render) => render.lora_weight)).toEqual([0.6, 0.8, 1.0]);
    expect(new Set(body.renders.map((render) => render.seed)).size).toBe(1);
    expect(body.renders[0]).toEqual(expect.objectContaining({ prompt: "ava_lora, 1person, walking, rain, street, night", steps: 30, cfg: 7 }));
    expect(previews.reload).toHaveBeenCalled();

    // The written prompt can be read and edited; an edited prompt is sent as it is.
    await user.click(screen.getByRole("button", { name: "See or edit the prompt" }));
    expect(screen.getByText("Danbooru tags")).toBeTruthy();
    const prompt = screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement;
    expect(prompt.value).toBe("ava_lora, 1person, walking, rain, street, night");
    await user.type(prompt, ", umbrella");
    await user.click(renderButton);
    await waitFor(() => expect(createPreview).toHaveBeenCalledTimes(3));
    expect(suggestPrompt).toHaveBeenCalledTimes(2);
    expect(vi.mocked(createPreview).mock.calls[2][1]).toEqual(
      expect.not.objectContaining({ description: expect.anything() }),
    );
    expect(vi.mocked(createPreview).mock.calls[2][1].renders[0].prompt).toBe("ava_lora, 1person, walking, rain, street, night, umbrella");

    // Advanced holds the settings.
    await user.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByRole("spinbutton", { name: "Steps" })).toBeTruthy();

    // An image becomes words added after the creator's own, without a second trigger word;
    // the image itself is not kept, since the render works from words alone.
    vi.mocked(suggestPrompt).mockResolvedValueOnce("ava_lora, 1person, sitting, window light");
    await user.upload(screen.getByLabelText("Create prompt from image"), new File(["photo"], "pose.jpg", { type: "image/jpeg" }));
    await waitFor(() =>
      expect(suggestPrompt).toHaveBeenLastCalledWith("wf-1", { reference_image: { data: "cGhvdG8=", content_type: "image/jpeg" } }),
    );
    expect((words as HTMLTextAreaElement).value).toBe("walking down a rainy street, at night, 1person, sitting, window light");
    expect(screen.getByText("Words from your image were added to the prompt.")).toBeTruthy();
    expect(screen.getAllByRole("img").map((image) => image.getAttribute("alt"))).toEqual(["One of your training photos"]);
  });

  it("starts from the words and prompt the newest render used", async () => {
    previews.state.batches = [
      { id: "b2", targetId: "target-1", status: "succeeded", listed: [], ratings: [], createdAt: "2026-12-01T10:02:00.000Z", request: { description: "on a beach in a red dress", renders: [{ prompt: "ava_lora, red dress, beach" }] }, results: { renders: [] } },
      { id: "b1", targetId: "target-1", status: "succeeded", listed: [], ratings: [], createdAt: "2026-12-01T10:01:00.000Z", request: { renders: [{ prompt: "ava_lora, older" }] }, results: { renders: [] } },
    ];
    render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} />);
    openOwnPrompt();
    expect((screen.getByRole("textbox", { name: "Image prompt" }) as HTMLTextAreaElement).value).toBe("on a beach in a red dress");
    await userEvent.setup().click(screen.getByRole("button", { name: "See or edit the prompt" }));
    expect((screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement).value).toBe("ava_lora, red dress, beach");
  });

  it("keeps what the creator typed when the renders load after it", async () => {
    const user = userEvent.setup();
    vi.mocked(suggestPrompt).mockResolvedValue("ava_lora, 1person, park, dusk");
    vi.mocked(createPreview).mockResolvedValue({} as PreviewBatch);
    previews.state = { status: "loading", batches: [], error: null };
    const panel = <ConfirmProvider><TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} /></ConfirmProvider>;
    const { rerender } = render(panel);
    rerender(panel);
    openOwnPrompt();
    await user.type(screen.getByRole("textbox", { name: "Image prompt" }), "standing in a park at dusk");

    previews.state = {
      status: "ready",
      batches: [{ id: "b1", targetId: "target-1", status: "succeeded", listed: [], ratings: [], createdAt: "2026-12-01T10:01:00.000Z", request: { renders: [{ prompt: "ava_lora, trainer sample" }] }, results: { renders: [] } }],
      error: null,
    };
    rerender(<ConfirmProvider><TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} /></ConfirmProvider>);
    expect((screen.getByRole("textbox", { name: "Image prompt" }) as HTMLTextAreaElement).value).toBe("standing in a park at dusk");

    await user.click(screen.getByRole("button", { name: "Render" }));
    await waitFor(() => expect(createPreview).toHaveBeenCalled());
    expect(suggestPrompt).toHaveBeenCalledWith("wf-1", { description: "standing in a park at dusk"});
    expect(vi.mocked(createPreview).mock.calls[0][1].description).toBe("standing in a park at dusk");
  });

  it("shows each result beside a training photo with its weight, and rates them for the retrain", async () => {
    const user = userEvent.setup();
    const decision = vi.fn((notes: { notes: number; thumbsDown: number }) => <p>{`decision ${notes.thumbsDown}`}</p>);
    const sweep = [0.6, 0.8, 1.0].map((weight, index) => ({ pathname: `r${index}.png`, url: `/r${index}.png`, seed: 41, lora_weight: weight }));
    previews.state.batches = [
      { id: "batch-0", targetId: "target-1", status: "queued", jobId: "job-0", listed: [], ratings: [], createdAt: new Date().toISOString(), request: { description: "in the snow", renders: [0.6, 0.8, 1.0].map((weight) => ({ prompt: "ava_lora, snow", lora_weight: weight })) }, results: null },
    ];
    const panel = <ConfirmProvider><TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} decision={decision} /></ConfirmProvider>;
    // renderRouted's rerender drops its router wrapper, so the panel mounts for good on the first rerender.
    const { rerender } = render(panel);
    rerender(panel);
    // A render in progress sits on top with the creator's words and where the GPU is.
    const waiting = screen.getByRole("group", { name: /^Renders from / });
    expect(within(waiting).getByText(/^Waiting for a GPU \(/).parentElement!.textContent).toMatch(/^Rendering… · Waiting for a GPU \(/);
    expect(within(waiting).getByText("in the snow")).toBeTruthy();
    // One training photo sits beside the Results heading, not in every row.
    expect(within(waiting).queryByRole("img", { name: "One of your training photos" })).toBe(null);
    expect(screen.getByRole("img", { name: "One of your training photos" }).getAttribute("src")).toBe("/item-1-small.webp");
    // Nothing to judge yet, so the verdict waits.
    expect(decision).not.toHaveBeenCalled();

    // A batch arriving swaps the rows inside a view transition, so it lands on top. The
    // browser runs the update after taking its snapshot, a task later.
    const startViewTransition = vi.fn((update: () => void) => {
      const updateCallbackDone = new Promise<void>((resolve) => setTimeout(() => resolve(update())));
      return { ready: updateCallbackDone, finished: updateCallbackDone, updateCallbackDone };
    });
    Object.defineProperty(document, "startViewTransition", { value: startViewTransition, configurable: true });
    onTestFinished(() => {
      delete (document as { startViewTransition?: unknown }).startViewTransition;
    });
    previews.state.batches = [
      { id: "batch-1", targetId: "target-1", status: "succeeded", listed: ["r1.png"], ratings: [], createdAt: new Date().toISOString(), request: { description: "on a beach at dusk", renders: sweep.map((render) => ({ prompt: "ava_lora, 1person, beach at dusk", lora_weight: render.lora_weight })) }, results: { renders: sweep } },
    ];
    rerender(<ConfirmProvider><TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} decision={decision} /></ConfirmProvider>);
    expect(startViewTransition).toHaveBeenCalledOnce();
    // Until the browser has its snapshot, the rows stay as they were.
    expect(screen.queryByText("on a beach at dusk")).toBe(null);
    await screen.findByText("on a beach at dusk");
    const row = screen.getByRole("group", { name: /^Renders from / });

    // The row says whether it is the trainer's test or the creator's own render.
    expect(within(row).getByText(/^Your render · /)).toBeTruthy();
    // The row shows the creator's words; the model's prompt is one tap away.
    expect(within(row).queryByText("ava_lora, 1person, beach at dusk")).toBe(null);
    await user.click(within(row).getByRole("button", { name: "See prompt" }));
    expect(within(row).getByText("ava_lora, 1person, beach at dusk")).toBeTruthy();

    // The training photo can be swapped for another.
    await user.click(screen.getByRole("button", { name: "Show another" }));
    expect(screen.getByRole("img", { name: "One of your training photos" }).getAttribute("src")).toBe("/item-2.png");

    // Each render shows its weight under it, and nothing on Review picks for the listing.
    expect(within(row).getAllByText(/^Weight /).map((label) => label.textContent)).toEqual(["Weight 0.6", "Weight 0.8", "Weight 1.0"]);
    expect(within(row).queryByRole("button", { name: /listing/ })).toBe(null);
    expect(decision).toHaveBeenLastCalledWith({ notes: 0, thumbsDown: 0 });

    // A thumb rates one render and a second press takes it back; a note is saved when
    // the field is left. The verdict counts what goes with a retrain.
    const down = within(row).getByRole("button", { name: "Thumbs down for weight 1.0" });
    await user.click(down);
    expect(rateRender).toHaveBeenLastCalledWith("wf-1", "batch-1", { pathname: "r2.png", rating: -1, feedback: null });
    expect(down.getAttribute("aria-pressed")).toBe("true");
    expect(decision).toHaveBeenLastCalledWith({ notes: 0, thumbsDown: 1 });
    await user.type(within(row).getByRole("textbox", { name: "Feedback for weight 1.0" }), "face too soft{Enter}");
    expect(rateRender).toHaveBeenLastCalledWith("wf-1", "batch-1", { pathname: "r2.png", rating: -1, feedback: "face too soft" });
    expect(decision).toHaveBeenLastCalledWith({ notes: 1, thumbsDown: 1 });
    expect(within(row).getByRole("button", { name: "face too soft" })).toBeTruthy();
    await user.click(down);
    expect(rateRender).toHaveBeenLastCalledWith("wf-1", "batch-1", { pathname: "r2.png", rating: null, feedback: "face too soft" });
    expect(down.getAttribute("aria-pressed")).toBe("false");

    // Each finished run is a version. The newest shows open and ships by default; an
    // earlier one folds away with its own renders, and can be picked to ship instead.
    const onShip = vi.fn(async () => {});
    previews.state.batches = [
      ...previews.state.batches,
      { id: "batch-old", targetId: "target-1", status: "succeeded", jobId: null, listed: [], ratings: [], createdAt: new Date().toISOString(), request: { run_id: "run-1", source: "training", description: "first try", renders: [{ prompt: "ava_lora, first", lora_weight: 0.8 }] }, results: { renders: [{ pathname: "o.png", url: "/o.png", seed: 1, lora_weight: 0.8 }] } },
    ];
    const versions = [{ runId: "run-3", runNumber: 3, createdAt: "" }, { runId: "run-1", runNumber: 1, createdAt: "" }];
    rerender(<ConfirmProvider><TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} decision={decision} versions={versions} onShip={onShip} /></ConfirmProvider>);
    const latest = screen.getByRole("region", { name: "Version 3" });
    expect(within(latest).getByText("✓ Ships on Publish")).toBeTruthy();
    expect(within(latest).queryByText("first try")).toBe(null);
    await user.click(await screen.findByRole("button", { name: "Version 1" }));
    expect(screen.getByText("first try")).toBeTruthy();
    expect(screen.getByText(/^Training test · /)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Ship this version" }));
    expect(onShip).toHaveBeenCalledWith("run-1", null);

    // The trainer renders its test at every checkpoint it saved. Review compares them at
    // one weight, shows the one that ships below, and can ship an earlier one instead.
    const atEpoch = (epoch: number) => [0.6, 0.8, 1.0].map((weight) => ({ prompt: "ava_lora, cafe", lora_weight: weight, epoch }));
    const resultsAt = (epoch: number) => [0.6, 0.8, 1.0].map((weight) => ({ pathname: `e${epoch}-${weight}.png`, url: `/e${epoch}-${weight}.png`, seed: 7, lora_weight: weight, epoch }));
    const checkpointTest = { id: "batch-test", targetId: "target-1", status: "succeeded", jobId: null, listed: [], ratings: [], createdAt: new Date().toISOString(), request: { run_id: "run-3", source: "training", renders: [...atEpoch(2), ...atEpoch(4)] }, results: { renders: [...resultsAt(2), ...resultsAt(4)] } };
    previews.state.batches = [checkpointTest];
    const withCheckpoints = (props: { shippedRunId?: string; shippedEpoch?: number }) => (
      <ConfirmProvider><TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} decision={decision} versions={versions} onShip={onShip} {...props} /></ConfirmProvider>
    );
    rerender(withCheckpoints({}));
    const checkpoints = await screen.findByRole("radiogroup", { name: "Checkpoints" });
    const epochs = within(checkpoints).getAllByRole("radio");
    expect(epochs.map((epoch) => epoch.textContent)).toEqual(["Epoch 2", "Epoch 4 · ships"]);
    expect(epochs[1]!.getAttribute("aria-checked")).toBe("true");
    // Each column shows the prompt at the middle weight.
    expect(epochs[0]!.querySelector("img")!.getAttribute("src")).toBe("/e2-0.8.png");
    const shownRow = () => screen.getByRole("group", { name: /^Renders from / });
    expect(within(shownRow()).getByText(/^Training test · Epoch 4 · /)).toBeTruthy();
    // Only the checkpoint on screen asks to be rated.
    expect(within(shownRow()).getAllByText(/^Weight /)).toHaveLength(3);

    await user.click(epochs[0]!);
    expect(within(shownRow()).getByText(/^Training test · Epoch 2 · /)).toBeTruthy();
    expect(shownRow().querySelector("img")!.getAttribute("src")).toBe("/e2-0.6.png");
    await user.click(screen.getByRole("button", { name: "Ship epoch 2" }));
    expect(onShip).toHaveBeenLastCalledWith("run-3", 2);

    // Once it ships, Review opens on it and says so.
    rerender(withCheckpoints({ shippedRunId: "run-3", shippedEpoch: 2 }));
    expect(await screen.findByText("✓ Epoch 2 ships on Publish")).toBeTruthy();
    expect(within(screen.getByRole("radiogroup", { name: "Checkpoints" })).getAllByRole("radio").map((epoch) => epoch.textContent)).toEqual(["Epoch 2 · ships", "Epoch 4"]);
  });

  it("deletes a settled batch behind a confirm, keeping the keyboard's place", async () => {
    const user = userEvent.setup();
    vi.mocked(deletePreviewBatch).mockRejectedValueOnce(new Error("offline")).mockResolvedValue();
    // The two settled batches were made two seconds apart, inside one minute.
    const finishedAt = "2026-12-01T10:00:00.000Z";
    const failedAt = "2026-12-01T10:00:02.000Z";
    previews.state.batches = [
      { id: "batch-3", targetId: "target-1", status: "queued", jobId: "job-3", listed: [], ratings: [], createdAt: "2026-12-01T10:05:00.000Z", request: { renders: [{ seed: 7 }] }, results: null },
      {
        id: "batch-2",
        targetId: "target-1",
        status: "succeeded",
        listed: [], ratings: [],
        createdAt: finishedAt,
        // The trainer's test: two prompts, each at three weights.
        request: {
          source: "training",
          renders: ["ava_lora, portrait", "ava_lora, night market"].flatMap((prompt) => [0.6, 0.8, 1.0].map((lora_weight) => ({ prompt, lora_weight, seed: 11 }))),
        },
        results: {
          renders: [0, 1, 2, 3, 4, 5].map((index) => ({ pathname: `r${index}.png`, url: `/r${index}.png`, seed: 11, lora_weight: [0.6, 0.8, 1.0][index % 3] })),
        },
      },
      { id: "batch-1", targetId: "target-1", status: "failed", listed: [], ratings: [], createdAt: failedAt, request: { renders: [] }, results: { error: "CUDA out of memory" } },
    ];
    render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} />);

    // A batch still rendering offers no delete; the finished and the failed one do, each
    // named by its time. Batches inside one minute show their seconds to tell them apart.
    const finishedDate = formatDateTime(finishedAt, { seconds: true });
    const failedDate = formatDateTime(failedAt, { seconds: true });
    expect(finishedDate).not.toBe(failedDate);
    expect(screen.getAllByRole("button", { name: /^Delete batch from / }).map((button) => button.getAttribute("aria-label"))).toEqual([
      `Delete batch from ${finishedDate}`,
      `Delete batch from ${failedDate}`,
    ]);
    expect(screen.getByText("These renders failed.")).toBeTruthy();
    // A batch of several prompts shows a row per prompt, with one Delete for the batch.
    const promptRows = screen.getAllByRole("group", { name: `Renders from ${finishedDate}` });
    expect(promptRows.map((row) => within(row).queryByText(/^ava_lora, /)?.textContent)).toEqual(["ava_lora, portrait", "ava_lora, night market"]);
    expect(promptRows.map((row) => within(row).getAllByText(/^Weight /).length)).toEqual([3, 3]);

    // Cancelling puts focus back on the control that asked.
    const deleteFinished = screen.getByRole("button", { name: `Delete batch from ${finishedDate}` });
    await user.click(deleteFinished);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(deleteFinished));

    // The confirm names what goes: the image count and the batch's time.
    await user.click(deleteFinished);
    const confirmBatch = await screen.findByRole("alertdialog", { name: `Delete 6 images from ${finishedDate}?` });
    expect(within(confirmBatch).getByText("They are removed from Review. You can't undo this.")).toBeTruthy();
    await user.click(within(confirmBatch).getByRole("button", { name: "Delete batch" }));
    expect(deletePreviewBatch).toHaveBeenCalledWith("wf-1", "batch-2");
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't delete the batch.");

    // Once it goes, focus moves on to the next batch's Delete batch.
    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.queryByRole("button", { name: `Delete batch from ${finishedDate}` })).toBe(null));
    const deleteFailed = screen.getByRole("button", { name: /^Delete batch from / });
    await waitFor(() => expect(document.activeElement).toBe(deleteFailed));
    expect(previews.reload).toHaveBeenCalledTimes(1);

    // With no delete left after it, focus lands on the Results heading.
    await user.click(deleteFailed);
    await user.click(within(await screen.findByRole("alertdialog", { name: /^Delete the failed batch from / })).getByRole("button", { name: "Delete batch" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Results" })));
  });

  it("says when there is nothing rendered yet, and offers a retry when the renders cannot load", async () => {
    const { unmount } = render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} />);
    expect(screen.getByText("No renders yet")).toBeTruthy();
    unmount();

    previews.state = { status: "error", batches: [], error: new Error("boom") };
    render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /try again/i }));
    expect(previews.reload).toHaveBeenCalled();
  });
});
