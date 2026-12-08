import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/services/api-error";
import { createCheckpoint, deleteCheckpoint, listCatalogueCheckpoints, updateCheckpoint } from "@/services/training";
import type { CatalogueCheckpoint } from "@/services/training";
import { renderRouted as render } from "@/test-utils";

import { CheckpointsSection } from "./CheckpointsSection";

vi.mock("@/services/training", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/training")>()),
  listCatalogueCheckpoints: vi.fn(),
  createCheckpoint: vi.fn(),
  updateCheckpoint: vi.fn(),
  deleteCheckpoint: vi.fn(),
}));

function checkpoint(overrides: Partial<CatalogueCheckpoint>): CatalogueCheckpoint {
  return {
    id: "sdxl-1.0",
    display: "SDXL 1.0 base",
    family: "sdxl",
    hfRepo: "stabilityai/stable-diffusion-xl-base-1.0",
    downloadUrl: null,
    pageUrl: "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0",
    note: null,
    base: true,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

const SDXL_BASE = checkpoint({});
const FINE_TUNE = checkpoint({
  id: "example-civitai-checkpoint",
  display: "Example fine-tune",
  hfRepo: null,
  downloadUrl: "https://civitai.com/api/download/models/100001",
  pageUrl: null,
  base: false,
});
const FLUX_BASE = checkpoint({ id: "flux-1-dev", display: "FLUX.1 dev", family: "flux", hfRepo: "black-forest-labs/FLUX.1-dev" });

const listMock = vi.mocked(listCatalogueCheckpoints);

function apiError(code: string, status: number) {
  return new ApiError({ code, message: code, status, correlationId: "corr-1" });
}

beforeEach(() => {
  vi.clearAllMocks();
  listMock.mockResolvedValue([SDXL_BASE, FINE_TUNE, FLUX_BASE]);
});

describe("CheckpointsSection", () => {
  it("lists checkpoints by family, marks each base, and says when a family has none", async () => {
    render(<CheckpointsSection />);

    const sdxl = await screen.findByRole("region", { name: "SDXL" });
    expect(within(sdxl).getByText("SDXL 1.0 base")).toBeTruthy();
    expect(within(sdxl).getByText("Example fine-tune")).toBeTruthy();
    expect(within(sdxl).getAllByText("Base")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Flux" })).getByText("FLUX.1 dev")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Krea" })).getByText("No checkpoints in this family yet.")).toBeTruthy();
  });

  it("adds a checkpoint from a download URL after checking the fields, and reloads the list", async () => {
    vi.mocked(createCheckpoint).mockResolvedValue(checkpoint({ id: "new-one", base: false }));
    const user = userEvent.setup();
    render(<CheckpointsSection />);
    await screen.findByText("SDXL 1.0 base");

    // The name comes first and takes focus, so the help tip beside Id stays closed.
    await user.click(screen.getByRole("button", { name: "Add checkpoint" }));
    expect(document.activeElement).toBe(within(screen.getByRole("dialog")).getByLabelText(/^Name/));
    // Nothing typed: Escape closes at once.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Add checkpoint" }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Add checkpoint" }));
    expect(within(dialog).getByText("Enter an id.")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByLabelText(/^Name/));
    expect(createCheckpoint).not.toHaveBeenCalled();

    // The id follows the name until it is typed in by hand.
    await user.type(within(dialog).getByLabelText(/^Name/), "New One");
    expect((within(dialog).getByLabelText(/^Id/) as HTMLInputElement).value).toBe("new-one");

    // Something typed: Escape asks first, and Keep editing keeps it.
    await user.keyboard("{Escape}");
    const discard = await screen.findByRole("alertdialog", { name: "Discard this checkpoint?" });
    await user.click(within(discard).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect((within(screen.getByRole("dialog")).getByLabelText(/^Name/) as HTMLInputElement).value).toBe("New One");

    await user.clear(within(dialog).getByLabelText(/^Id/));
    await user.type(within(dialog).getByLabelText(/^Id/), "Bad Id");
    await user.clear(within(dialog).getByLabelText(/^Name/));
    await user.type(within(dialog).getByLabelText(/^Name/), "New one");
    expect((within(dialog).getByLabelText(/^Id/) as HTMLInputElement).value).toBe("Bad Id");
    await user.click(within(dialog).getByRole("radio", { name: "Download URL" }));
    await user.type(within(dialog).getByLabelText(/^Download URL/), "http://example.com/model.safetensors");
    await user.click(within(dialog).getByRole("button", { name: "Add checkpoint" }));
    expect(within(dialog).getByText(/Use lowercase letters/)).toBeTruthy();
    expect(within(dialog).getByText("Enter a link that starts with https://.")).toBeTruthy();

    await user.clear(within(dialog).getByLabelText(/^Id/));
    await user.type(within(dialog).getByLabelText(/^Id/), "new-one");
    await user.clear(within(dialog).getByLabelText(/^Download URL/));
    await user.type(within(dialog).getByLabelText(/^Download URL/), "https://civitai.com/api/download/models/100002");
    await user.click(within(dialog).getByRole("button", { name: "Add checkpoint" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(createCheckpoint).toHaveBeenCalledWith({
      id: "new-one",
      display: "New one",
      family: "sdxl",
      hf_repo: null,
      download_url: "https://civitai.com/api/download/models/100002",
      page_url: null,
      note: null,
      is_base: false,
    });
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it("shows a taken id on the id field", async () => {
    vi.mocked(createCheckpoint).mockRejectedValue(apiError("CHECKPOINT_EXISTS", 409));
    const user = userEvent.setup();
    render(<CheckpointsSection />);
    await screen.findByText("SDXL 1.0 base");

    await user.click(screen.getByRole("button", { name: "Add checkpoint" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Id/), "sdxl-1.0");
    await user.type(within(dialog).getByLabelText(/^Name/), "Copy");
    await user.type(within(dialog).getByLabelText(/^Hugging Face repo/), "example/repo");
    await user.click(within(dialog).getByRole("button", { name: "Add checkpoint" }));

    expect(await within(dialog).findByText("A checkpoint with this id already exists. Choose another id.")).toBeTruthy();
  });

  it("edits a checkpoint without changing its id, and keeps the base from being cleared", async () => {
    vi.mocked(updateCheckpoint).mockResolvedValue(SDXL_BASE);
    const user = userEvent.setup();
    render(<CheckpointsSection />);
    await screen.findByText("SDXL 1.0 base");

    await user.click(screen.getByRole("button", { name: "Edit SDXL 1.0 base" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByLabelText(/^Id/)).toBeNull();
    expect(within(dialog).getByRole("checkbox", { name: "Use as the base for this family" }).matches(":disabled")).toBe(true);

    await user.type(within(dialog).getByLabelText(/^Note/), "House default");
    await user.click(within(dialog).getByRole("button", { name: "Save checkpoint" }));

    await waitFor(() =>
      expect(updateCheckpoint).toHaveBeenCalledWith("sdxl-1.0", expect.objectContaining({ note: "House default", is_base: true })),
    );
  });

  it("confirms a delete by name, and explains why a checkpoint in use stays", async () => {
    vi.mocked(deleteCheckpoint).mockRejectedValue(apiError("CHECKPOINT_IN_USE", 409));
    const user = userEvent.setup();
    render(<CheckpointsSection />);
    await screen.findByText("Example fine-tune");

    await user.click(screen.getByRole("button", { name: "Delete Example fine-tune" }));
    const confirm = screen.getByRole("alertdialog", { name: "Delete Example fine-tune?" });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));

    expect(deleteCheckpoint).toHaveBeenCalledWith("example-civitai-checkpoint");
    expect(await screen.findByText("A LoRA uses this checkpoint, so it can't be deleted.")).toBeTruthy();
  });
});
