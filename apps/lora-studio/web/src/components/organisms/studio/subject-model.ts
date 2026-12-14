import { t } from "@/i18n";
import { REFERENCE_CONTENT_TYPES } from "@/services/workflows";
import type { ItemSummary, Plan, SourceMode, WorkflowStep } from "@/services/workflows";

import type { WizardProgress } from "../wizard/wizard-model";
import { MIN_TRAINING_IMAGES } from "./dataset-stage-model";
import { stageStatus } from "./stage-model";

/** The fewest images an uploaded dataset may train on. */
export const MIN_UPLOADED_IMAGES = MIN_TRAINING_IMAGES;

/** The most an uploaded dataset may hold. */
export const MAX_UPLOADED_IMAGES = 200;

export type SubjectDraft = {
  name: string;
  trigger: string;
  sourceMode: SourceMode;
  referenceCount: number;
  uploadedCount: number;
};

/** The control a blocker points at, so Continue can take the creator to it. */
export type BlockerField = "name" | "trigger" | "images";

export type ContinueBlocker = { field: BlockerField; message: string };

/**
 * What Continue still needs, shown beside the button, or null when
 * nothing is missing. Checked in the order a creator fills the screen in, so the first
 * gap is the one named.
 */
export function continueBlocker(draft: SubjectDraft): ContinueBlocker | null {
  if (!draft.name.trim()) return { field: "name", message: t("subject.blocker_name") };
  if (draft.trigger && !isTriggerWordValid(draft.trigger)) {
    return { field: "trigger", message: t("subject.blocker_trigger") };
  }
  if (draft.sourceMode === "dataset_expand" && draft.referenceCount < 1) {
    return { field: "images", message: t("subject.blocker_reference") };
  }
  if (draft.sourceMode === "upload_dataset" && draft.uploadedCount < MIN_UPLOADED_IMAGES) {
    return { field: "images", message: t("subject.blocker_images", { count: MIN_UPLOADED_IMAGES - draft.uploadedCount }) };
  }
  return null;
}

/**
 * One token to the trainer: letters, digits and underscores (backend
 * `TRIGGER_WORD_PATTERN`). A space or punctuation would split it across tokens.
 */
export function isTriggerWordValid(word: string): boolean {
  return /^[A-Za-z0-9_]+$/.test(word);
}

/**
 * Splits a drop into the reference photos the route accepts and one message per file it
 * would refuse. A drop skips the file picker's `accept`, so a GIF or WebP gets this far;
 * refusing it here names the file instead of failing after the upload.
 */
export function sortReferenceFiles(files: File[]): { accepted: File[]; refusals: string[] } {
  const accepted: File[] = [];
  const refusals: string[] = [];
  for (const file of files) {
    if (REFERENCE_CONTENT_TYPES.includes(file.type)) accepted.push(file);
    else refusals.push(t("references.rejected_type", { file: file.name, type: fileKind(file) }));
  }
  return { accepted, refusals };
}

/** The kind a creator would recognise: the extension they see, else the media subtype. */
function fileKind(file: File): string {
  const extension = file.name.includes(".") ? file.name.split(".").pop() : "";
  const subtype = file.type.split("/")[1]?.split("+")[0] ?? "";
  return (extension || subtype || file.name).toUpperCase();
}

/**
 * The trigger word offered from the name until the creator types their own:
 * the name's letters and digits, lower-cased and cut to eight, plus `_lora`. A rare
 * token trains cleaner than a real word, and the suffix keeps it from being one.
 */
export function suggestedTrigger(name: string): string {
  const stem = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 8);
  return stem ? `${stem}_lora` : "";
}

/** The trigger word to show: the creator's own once they have typed one. */
export function triggerFor(name: string, typed: string, touched: boolean): string {
  return touched ? typed : suggestedTrigger(name);
}

/** The step Continue moves the LoRA to (research R1): the plan for references, the
 * captions for an uploaded dataset. */
export function nextStepFor(sourceMode: SourceMode): Extract<WorkflowStep, "plan" | "captions"> {
  return sourceMode === "upload_dataset" ? "captions" : "plan";
}

/** Whether the saved trigger word is still the one suggested from the name, and so
 * keeps following it; a word the creator typed does not. */
export function isTriggerFollowing(name: string, savedTrigger: string | null): boolean {
  return savedTrigger === null || savedTrigger === suggestedTrigger(name);
}

export type SubjectLocks = {
  /** The plan is drafted for the type (backend `WORKFLOW_TYPE_SET`). */
  type: boolean;
  /** Captions are written in the family's form (backend `WORKFLOW_FAMILY_SET`). */
  family: boolean;
  /** Uploaded images would mix into a generated dataset, so they pin the source. */
  source: boolean;
  /** References and uploads stay as they were once Dataset has started from them. */
  images: boolean;
  /** A generated dataset is planned at its effort (backend `WORKFLOW_EFFORT_SET`). */
  effort: boolean;
};

export function subjectLocks(
  workflow: WizardProgress & { plan: Plan | null; itemSummary: ItemSummary },
): SubjectLocks {
  const continued = stageStatus("subject", workflow) === "done";
  return {
    type: workflow.plan !== null,
    family: workflow.itemSummary.captioned > 0,
    source: continued || workflow.itemSummary.total > 0,
    images: continued,
    effort: workflow.sourceMode !== "upload_dataset" && workflow.itemSummary.total > 0,
  };
}
