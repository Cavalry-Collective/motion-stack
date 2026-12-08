import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { ConfirmProvider } from "@/components/molecules/ConfirmDialog";
import { formatDateTime } from "@/lib/format-date";
import { createPreview, deletePreviewBatch, deletePreviewRender, suggestPrompt } from "@/services/preview";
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
  deletePreviewRender: vi.fn(),
  suggestPrompt: vi.fn(),
}));

const previews = vi.hoisted(() => ({ state: { status: "ready", batches: [] as unknown[], error: null as unknown }, reload: vi.fn() }));
vi.mock("../wizard/use-previews", () => ({ usePreviews: () => ({ ...previews.state, reload: previews.reload }) }));

const target = (family: TrainingTarget["family"]) =>
  ({ id: "target-1", family, checkpointId: "sdxl-1.0", checkpointDisplay: "SDXL 1.0 base" }) as TrainingTarget;

beforeEach(() => {
  vi.clearAllMocks();
  previews.state = { status: "ready", batches: [], error: null };
});

describe("TestPanel", () => {
  it("suggests a tag prompt for an SDXL LoRA", async () => {
    vi.mocked(suggestPrompt).mockResolvedValue("ava_lora, 1person, solo, upper body");
    render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} />);
    expect(screen.getByText("Danbooru tags")).toBeTruthy();

    await userEvent.setup().click(screen.getByRole("button", { name: "Suggest" }));

    expect(suggestPrompt).toHaveBeenCalledWith("wf-1", {});
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Prompt" }) as HTMLInputElement).value).toBe("ava_lora, 1person, solo, upper body"));
  });

  it("fills a prose prompt for an idea on a Flux LoRA", async () => {
    vi.mocked(suggestPrompt).mockResolvedValue("ava_lora standing under neon signs at night");
    render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("flux")} />);
    expect(screen.getByText("Natural language")).toBeTruthy();

    await userEvent.setup().click(screen.getByRole("button", { name: "Night" }));

    expect(suggestPrompt).toHaveBeenCalledWith("wf-1", { idea: "Night" });
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Prompt" }) as HTMLInputElement).value).toMatch(/^ava_lora .*night/));
  });

  it("renders at the chosen weight with the weight, count and sampler settings behind Advanced, and labels each result", async () => {
    const user = userEvent.setup();
    vi.mocked(createPreview).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({} as PreviewBatch);
    const { rerender } = render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} />);
    expect(screen.queryByRole("spinbutton", { name: "Steps" })).toBe(null);
    expect(screen.queryByRole("combobox", { name: "Renders" })).toBe(null);

    await user.click(screen.getByRole("button", { name: /^Render 4/ }));
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't start rendering.");
    expect(failure.parentElement!.contains(screen.getByRole("button", { name: /^Render 4/ }))).toBe(true);
    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    expect(createPreview).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBe(null);

    expect(createPreview).toHaveBeenCalledWith("wf-1", {
      target_id: "target-1",
      renders: Array.from({ length: 4 }, () => expect.objectContaining({ prompt: "ava_lora", lora_weight: 0.8, steps: 30, cfg: 7 })),
    });
    expect(previews.reload).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByRole("spinbutton", { name: "Steps" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Renders" })).toBeTruthy();

    // While a batch waits, its own heading says where the GPU worker is, in the place the
    // image count takes once done. A random seed is not known yet, so its tile names the weight.
    previews.state.batches = [
      { id: "batch-0", targetId: "target-1", status: "queued", jobId: "job-0", createdAt: new Date().toISOString(), request: { renders: [{ seed: 1, lora_weight: 0.8 }, { lora_weight: 0.8 }] }, results: null },
    ];
    rerender(<ConfirmProvider><TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} /></ConfirmProvider>);
    const waiting = screen.getByRole("group", { name: /^Renders from / });
    expect(within(waiting).getByText(/^Waiting for a GPU \(/).parentElement!.textContent).toMatch(/ · Waiting for a GPU \(/);
    expect(within(waiting).getByText("seed 1 · 0.80")).toBeTruthy();
    expect(within(waiting).getByText("weight 0.80")).toBeTruthy();

    // A batch arriving swaps the grid inside a view transition, so it lands on top. The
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
      {
        id: "batch-1",
        targetId: "target-1",
        status: "succeeded",
        createdAt: new Date().toISOString(),
        request: { renders: [{ prompt: "ava_lora, 1person, beach at dusk", lora_weight: 0.8 }] },
        results: { renders: [{ pathname: "r1.png", url: "/r1.png", seed: 4121, lora_weight: 0.8 }] },
      },
    ];
    rerender(<ConfirmProvider><TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} /></ConfirmProvider>);
    expect(startViewTransition).toHaveBeenCalledOnce();
    // Until the browser has its snapshot, the grid keeps the batches it had.
    expect(screen.queryByText("seed 4121 · 0.80")).toBe(null);
    expect(await screen.findByText("seed 4121 · 0.80")).toBeTruthy();
    // Each batch says which prompt made it, so a result can be traced back and reused.
    const finished = screen.getByRole("group", { name: /^Renders from / });
    expect(within(finished).getByText("ava_lora, 1person, beach at dusk")).toBeTruthy();
  });

  it("one prompt button suggests a prompt, then rewrites the creator's own words", async () => {
    const user = userEvent.setup();
    let answer: (prompt: string) => void = () => {};
    vi.mocked(suggestPrompt).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} />);
    const prompt = screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement;
    // There is one prompt box and one button for it, never two competing ones.
    expect(screen.queryByRole("button", { name: "Rewrite" })).toBe(null);

    // Untouched, the box holds only the trigger word, so the button suggests.
    const suggest = screen.getByRole("button", { name: "Suggest" });
    await user.click(suggest);
    expect(suggestPrompt).toHaveBeenCalledWith("wf-1", {});
    // Only the control that started the work spins; the others keep their words.
    expect(screen.getAllByRole("button").filter((button) => button.getAttribute("aria-busy") === "true")).toEqual([suggest]);
    expect(screen.getByRole("button", { name: /^Render 4/ }).matches(":disabled")).toBe(true);
    answer("ava_lora, 1person, standing, park, dusk, street light");
    await waitFor(() => expect(prompt.value).toBe("ava_lora, 1person, standing, park, dusk, street light"));
    expect(screen.getByRole("button", { name: "Suggest" })).toBeTruthy();

    // Once the creator writes their own words, the same button rewrites them.
    vi.mocked(suggestPrompt).mockResolvedValueOnce("ava_lora, 1person, sitting, cafe, night");
    await user.clear(prompt);
    await user.type(prompt, "sitting in a cafe at night");
    await user.click(screen.getByRole("button", { name: "Rewrite" }));
    expect(suggestPrompt).toHaveBeenLastCalledWith("wf-1", { description: "sitting in a cafe at night", reference_image: undefined });
    await waitFor(() => expect(prompt.value).toBe("ava_lora, 1person, sitting, cafe, night"));
    expect(screen.getByRole("button", { name: "Suggest" })).toBeTruthy();

    // A reference photo sits behind Advanced; with one, the button writes from it.
    vi.mocked(suggestPrompt).mockResolvedValueOnce("ava_lora, 1person, sitting, window light");
    await user.click(screen.getByRole("button", { name: "Advanced" }));
    await user.upload(screen.getByLabelText("Reference image (optional)"), new File(["photo"], "pose.jpg", { type: "image/jpeg" }));
    expect(await screen.findByRole("img", { name: "Reference image" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Rewrite" }));
    expect(suggestPrompt).toHaveBeenLastCalledWith("wf-1", {
      description: undefined,
      reference_image: { data: "cGhvdG8=", content_type: "image/jpeg" },
    });

    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.queryByRole("img", { name: "Reference image" })).toBe(null);
  });

  it("starts from the prompt the newest render used", () => {
    previews.state.batches = [
      { id: "b2", targetId: "target-1", status: "succeeded", request: { renders: [{ prompt: "ava_lora, red dress, beach" }] }, results: { renders: [] } },
      { id: "b1", targetId: "target-1", status: "succeeded", request: { renders: [{ prompt: "ava_lora, older" }] }, results: { renders: [] } },
    ];
    render(<TestPanel workflowId="wf-1" triggerWord="ava_lora" target={target("sdxl")} />);
    expect((screen.getByRole("textbox", { name: "Prompt" }) as HTMLTextAreaElement).value).toBe("ava_lora, red dress, beach");
  });

  it("deletes one render or a whole settled batch behind a confirm, keeping the keyboard's place", async () => {
    const user = userEvent.setup();
    vi.mocked(deletePreviewRender).mockRejectedValueOnce(new Error("offline")).mockResolvedValue();
    vi.mocked(deletePreviewBatch).mockResolvedValue();
    // The two settled batches were made two seconds apart, inside one minute.
    const finishedAt = "2026-12-01T10:00:00.000Z";
    const failedAt = "2026-12-01T10:00:02.000Z";
    previews.state.batches = [
      { id: "batch-3", targetId: "target-1", status: "queued", jobId: "job-3", createdAt: "2026-12-01T10:05:00.000Z", request: { renders: [{ seed: 7 }] }, results: null },
      {
        id: "batch-2",
        targetId: "target-1",
        status: "succeeded",
        createdAt: finishedAt,
        request: { renders: [] },
        results: {
          renders: [
            { pathname: "r1.png", url: "/r1.png", seed: 11, lora_weight: 0.8 },
            { pathname: "r2.png", url: "/r2.png", seed: 12, lora_weight: 0.8 },
          ],
        },
      },
      { id: "batch-1", targetId: "target-1", status: "failed", createdAt: failedAt, request: { renders: [] }, results: { error: "CUDA out of memory" } },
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
    expect(screen.getByText(`${finishedDate} · 2 images`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Delete image 1,/ })).toBe(null);

    // Cancelling puts focus back on the control that asked.
    const deleteFirst = screen.getByRole("button", { name: "Delete image 2, seed 11" });
    await user.click(deleteFirst);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(deleteFirst));

    await user.click(deleteFirst);
    const confirmImage = await screen.findByRole("alertdialog", { name: "Delete this image?" });
    await user.click(within(confirmImage).getByRole("button", { name: "Delete image" }));
    expect(deletePreviewRender).toHaveBeenCalledWith("wf-1", "batch-2", "r1.png");
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't delete the image.");

    // Once the image goes, focus moves to the next image's delete in the same batch.
    await user.click(within(failure).getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete image 2, seed 11" })).toBe(null));
    const deleteSecond = screen.getByRole("button", { name: "Delete image 2, seed 12" });
    await waitFor(() => expect(document.activeElement).toBe(deleteSecond));
    expect(screen.queryByRole("alert")).toBe(null);
    expect(previews.reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText(`${finishedDate} · 1 image`)).toBeTruthy();

    // The confirm names what goes: the image count and the batch's time, as its header does.
    await user.click(screen.getByRole("button", { name: `Delete batch from ${finishedDate}` }));
    const confirmBatch = await screen.findByRole("alertdialog", { name: `Delete 1 image from ${finishedDate}?` });
    expect(within(confirmBatch).getByText("They are removed from Review. You can't undo this.")).toBeTruthy();
    await user.click(within(confirmBatch).getByRole("button", { name: "Delete batch" }));
    expect(deletePreviewBatch).toHaveBeenCalledWith("wf-1", "batch-2");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete image 2, seed 12" })).toBe(null));
    // Focus moves on to the next batch's Delete batch.
    const deleteFailed = screen.getByRole("button", { name: /^Delete batch from / });
    await waitFor(() => expect(document.activeElement).toBe(deleteFailed));

    // With no delete left after it, focus lands on Render.
    await user.click(deleteFailed);
    await user.click(within(await screen.findByRole("alertdialog", { name: /^Delete the failed batch from / })).getByRole("button", { name: "Delete batch" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Render 4/ })));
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
