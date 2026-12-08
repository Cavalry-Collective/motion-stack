import type { CatalogueCheckpoint, CheckpointInput, Family } from "@/services/training";

/** The backend's id rule (training/domain/checkpoints.js `CHECKPOINT_ID_PATTERN`). */
const CHECKPOINT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export type SourceKind = "hf_repo" | "download_url";

/** The checkpoint dialog's fields as typed, before they become a request. */
export type CheckpointDraft = {
  id: string;
  display: string;
  family: Family;
  sourceKind: SourceKind;
  source: string;
  pageUrl: string;
  note: string;
  base: boolean;
};

export type CheckpointDraftField = "id" | "display" | "source" | "page_url";

export function draftFromCheckpoint(checkpoint: CatalogueCheckpoint | null): CheckpointDraft {
  if (!checkpoint) {
    return { id: "", display: "", family: "sdxl", sourceKind: "hf_repo", source: "", pageUrl: "", note: "", base: false };
  }
  return {
    id: checkpoint.id,
    display: checkpoint.display,
    family: checkpoint.family,
    sourceKind: checkpoint.downloadUrl ? "download_url" : "hf_repo",
    source: checkpoint.downloadUrl ?? checkpoint.hfRepo ?? "",
    pageUrl: checkpoint.pageUrl ?? "",
    note: checkpoint.note ?? "",
    base: checkpoint.base,
  };
}

const CHECKPOINT_ID_MAX_LENGTH = 64;

/**
 * The id a checkpoint's name suggests, in the shape the id rule accepts: lower case,
 * accents dropped, every other run of characters a single dash, no dash at either end.
 * "SDXL 1.0 Base" becomes "sdxl-1.0-base". A name with nothing usable gives "".
 */
export function slugFromDisplay(display: string): string {
  return display
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, CHECKPOINT_ID_MAX_LENGTH)
    .replace(/[-._]+$/, "");
}

/** Whether the dialog holds anything the user typed or changed since it opened. */
export function isCheckpointDraftDirty(draft: CheckpointDraft, initial: CheckpointDraft): boolean {
  return (Object.keys(initial) as (keyof CheckpointDraft)[]).some((key) => draft[key] !== initial[key]);
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Why each field cannot be sent yet, by reason (`required`, `pattern`, `https`); a field
 * with no entry is fine. The id is checked only when creating, since it cannot change.
 */
export function checkpointDraftErrors(
  draft: CheckpointDraft,
  { checkId }: { checkId: boolean },
): Partial<Record<CheckpointDraftField, string>> {
  const errors: Partial<Record<CheckpointDraftField, string>> = {};
  const id = draft.id.trim();
  if (checkId) {
    if (!id) errors.id = "required";
    else if (!CHECKPOINT_ID_PATTERN.test(id)) errors.id = "pattern";
  }
  if (!draft.display.trim()) errors.display = "required";
  const source = draft.source.trim();
  if (!source) errors.source = "required";
  else if (draft.sourceKind === "download_url" && !isHttpsUrl(source)) errors.source = "https";
  const pageUrl = draft.pageUrl.trim();
  if (pageUrl && !isHttpsUrl(pageUrl)) errors.page_url = "https";
  return errors;
}

/** The request body: blank optional fields become null, and only the chosen source is sent. */
export function inputFromDraft(draft: CheckpointDraft): CheckpointInput {
  const source = draft.source.trim();
  return {
    display: draft.display.trim(),
    family: draft.family,
    hf_repo: draft.sourceKind === "hf_repo" ? source : null,
    download_url: draft.sourceKind === "download_url" ? source : null,
    page_url: draft.pageUrl.trim() || null,
    note: draft.note.trim() || null,
    is_base: draft.base,
  };
}
