import { t } from "@/i18n";
import type { MessageKey } from "@/i18n";
import { segmentForWorkflowStep } from "@/lib/routes";
import type { WizardSegment } from "@/lib/routes";
import type { SourceMode, WorkflowStep } from "@/services/workflows";

/**
 * The wizard's step/tab bookkeeping, mirrored client-side from the backend's domain
 * (apps/lora-studio/api/src/modules/workflows/domain/workflow.js `STEP_TAB` / `TABS`). Kept
 * in one file so every guard, the top stepper and the sub-step rail agree
 * (specs/003-wrapper-ui/spec.md "Wizard shell" — "guard rails ... live in one place").
 */

export const WIZARD_TABS = ["start", "dataset", "train", "preview", "deliver"] as const;
export type WizardTab = (typeof WIZARD_TABS)[number];

const SEGMENT_TAB: Record<WizardSegment, WizardTab> = {
  start: "start",
  model: "start",
  source: "dataset",
  references: "dataset",
  plan: "dataset",
  review: "dataset",
  upload: "dataset",
  captions: "dataset",
  trigger: "dataset",
  targets: "train",
  preview: "preview",
  deliver: "deliver",
};

export function tabForSegment(segment: WizardSegment): WizardTab {
  return SEGMENT_TAB[segment];
}

/** 1-based position in the five-tab rail (design/workflows.html mini-stepper). */
export function tabIndex(segment: WizardSegment): number {
  return WIZARD_TABS.indexOf(tabForSegment(segment)) + 1;
}

const TAB_LABEL_KEY: Record<WizardTab, MessageKey> = {
  start: "wizard.tab_start",
  dataset: "wizard.tab_dataset",
  train: "wizard.tab_train",
  preview: "wizard.tab_preview",
  deliver: "wizard.tab_deliver",
};

export function tabLabel(tab: WizardTab): string {
  return t(TAB_LABEL_KEY[tab]);
}

/**
 * Full progress path (includes review). Reachability and Next guards use this so image
 * review stays a real step even though the rail folds it into Generate dataset.
 */
export function progressPath(sourceMode: SourceMode | null): WizardSegment[] {
  if (sourceMode === "upload_dataset") {
    return [
      "start",
      "model",
      "upload",
      "captions",
      "trigger",
      "targets",
      "preview",
      "deliver",
    ];
  }
  return [
    "start",
    "model",
    "references",
    "plan",
    "review",
    "captions",
    "trigger",
    "targets",
    "preview",
    "deliver",
  ];
}

/**
 * The sub-steps a tab renders in the left rail. Expand path folds image review into
 * Generate dataset (PlanFormStepper step 4), so the rail is:
 * References → Generate dataset → Caption → Trigger.
 */
export function subStepsFor(tab: WizardTab, sourceMode: SourceMode | null): WizardSegment[] {
  if (tab === "dataset") {
    return sourceMode === "upload_dataset"
      ? ["upload", "captions", "trigger"]
      : ["references", "plan", "captions", "trigger"];
  }
  if (tab === "train") return ["targets"];
  if (tab === "start") return ["start", "model"];
  return [tab as WizardSegment];
}

/** Visible rail path — review is not listed; it is step 4 inside plan. */
export function wizardPath(sourceMode: SourceMode | null): WizardSegment[] {
  return WIZARD_TABS.flatMap((tab) => subStepsFor(tab, sourceMode));
}

/**
 * How far a workflow has got, as a position in its own path. `currentStep` is the
 * furthest step reached, not the screen being viewed — the backend clamps it so that
 * stays true (workflow.js `furthestStep`), which is what lets a completed step keep its
 * tick when you walk back into it.
 */
export type WizardProgress = { currentStep: string; sourceMode: SourceMode | null };

function normalizeProgressStep(currentStep: string): WizardSegment {
  // Legacy expand workflows may sit on source; product skips it.
  if (currentStep === "source") return "references";
  return segmentForWorkflowStep(currentStep);
}

function progressReachedIndex({ currentStep, sourceMode }: WizardProgress): number {
  const step = normalizeProgressStep(currentStep);
  return Math.max(0, progressPath(sourceMode).indexOf(step));
}

/** Map a backend/progress segment onto the rail segment that represents it. */
export function railSegmentFor(segment: WizardSegment, sourceMode: SourceMode | null): WizardSegment {
  if (sourceMode !== "upload_dataset" && segment === "review") return "plan";
  return segment;
}

function railReachedIndex(progress: WizardProgress): number {
  const path = wizardPath(progress.sourceMode);
  const progressStep = normalizeProgressStep(progress.currentStep);
  const rail = railSegmentFor(progressStep, progress.sourceMode);
  const index = path.indexOf(rail);
  // If furthest is still only start/references etc., fall through.
  return Math.max(0, index);
}

export type SegmentStatus = "done" | "current" | "locked";

/**
 * `done` — finished, still open to revisit. `current` — where the workflow stands.
 * `locked` — not yet reached, so it cannot be opened (a step's prerequisites are the
 * steps before it).
 *
 * For the rail, image review counts as still being on Generate dataset (`plan`).
 */
export function segmentStatus(segment: WizardSegment, progress: WizardProgress): SegmentStatus {
  const path = wizardPath(progress.sourceMode);
  const position = path.indexOf(segment);
  const reached = railReachedIndex(progress);

  if (position === -1 || position > reached) return "locked";
  // While images are generating/reviewing, keep Generate dataset as "current" rather
  // than "done" even though plan was entered earlier.
  const progressStep = normalizeProgressStep(progress.currentStep);
  if (
    segment === "plan" &&
    progress.sourceMode !== "upload_dataset" &&
    (progressStep === "plan" || progressStep === "review")
  ) {
    return "current";
  }
  return position === reached ? "current" : "done";
}

/**
 * Whether a step is read-only. A step the workflow has moved past is, so a settled
 * decision is not changed by accident — with two deliberate exceptions:
 *
 * - **Generate dataset** (plan, and the image review inside it) never closes. Which axes
 *   a dataset varies is worth changing whenever a different dataset is wanted, and this
 *   is the only screen that says so; locking it left every axis chip dead with nothing
 *   explaining why. Plan and review lift together, because changing the axes with no way
 *   to expand again would lead nowhere.
 * - **Captions** are dataset content rather than a decision the workflow moves past: a
 *   caption worth fixing is worth fixing whenever, and every training run reads them
 *   fresh (review round 6).
 */
export function isSegmentReadOnly(segment: WizardSegment, progress: WizardProgress): boolean {
  const target = segment === "source" ? "references" : segment;
  const position = progressPath(progress.sourceMode).indexOf(target);
  if (position === -1) return true;

  if (progress.sourceMode !== "upload_dataset" && (target === "plan" || target === "review")) {
    return false;
  }
  if (target === "captions") return false;

  return position < progressReachedIndex(progress);
}

export function isSegmentReachable(segment: WizardSegment, progress: WizardProgress): boolean {
  const path = progressPath(progress.sourceMode);
  const reached = progressReachedIndex(progress);
  const target = path.indexOf(segment);
  return target !== -1 && target <= reached;
}

/**
 * Where a tab's link lands: the furthest step inside it the workflow has reached, not
 * the tab's first sub-step (review round 3 — "always go to the latest step").
 */
export function tabEntrySegment(tab: WizardTab, progress: WizardProgress): WizardSegment {
  const path = progressPath(progress.sourceMode);
  const reached = progressReachedIndex(progress);
  const inTab = path.filter((segment) => tabForSegment(segment) === tab);
  const furthest = inTab.filter((segment) => path.indexOf(segment) <= reached).pop();
  // Image review is a real screen (/review) even though the rail lists it under plan.
  return furthest ?? subStepsFor(tab, progress.sourceMode)[0];
}

/**
 * A tab's status is its steps' — done once every one of them is behind the workflow,
 * locked until the first of them is reachable.
 */
export function tabStatus(tab: WizardTab, progress: WizardProgress): SegmentStatus {
  const path = progressPath(progress.sourceMode);
  const positions = path
    .map((segment, index) => ({ segment, index }))
    .filter(({ segment }) => tabForSegment(segment) === tab);
  if (positions.length === 0) return "locked";

  const reached = progressReachedIndex(progress);
  const first = positions[0].index;
  const last = positions[positions.length - 1].index;

  if (reached < first) return "locked";
  return reached > last ? "done" : "current";
}

const SEGMENT_LABEL_KEY: Partial<Record<WizardSegment, MessageKey>> = {
  start: "screen.wizard_start",
  model: "screen.wizard_model",
  source: "screen.wizard_source",
  references: "screen.wizard_references",
  plan: "screen.wizard_plan",
  review: "screen.wizard_review",
  upload: "screen.wizard_upload",
  captions: "screen.wizard_captions",
  trigger: "screen.wizard_trigger",
  targets: "screen.wizard_targets",
  preview: "screen.wizard_preview",
  deliver: "screen.wizard_deliver",
};

export function subStepLabel(segment: WizardSegment): string {
  const key = SEGMENT_LABEL_KEY[segment];
  return key ? t(key) : segment;
}

/** The wizard URL segment ↔ the backend's WORKFLOW_STEPS name. Now one to one: the
 * Runs sub-step is gone, and Targets shows each run's status in its own table. */
export function backendStepForSegment(segment: WizardSegment): WorkflowStep {
  return segment;
}

const DATASET_EXPAND_ONLY: WizardSegment[] = ["references", "plan", "review"];
const UPLOAD_ONLY: WizardSegment[] = ["upload"];

/**
 * The one step guard (specs/003-wrapper-ui/spec.md "Wizard shell"): a Dataset
 * sub-step whose prerequisite is missing resolves to the sub-step that supplies it.
 */
export function resolveWizardSegment(
  requested: WizardSegment,
  workflow: { sourceMode: SourceMode | null },
): WizardSegment {
  if (tabForSegment(requested) !== "dataset") return requested;

  // Source is no longer a product step — always jump into the expand rail.
  if (requested === "source") return "references";

  if (!workflow.sourceMode) return "references";
  if (DATASET_EXPAND_ONLY.includes(requested) && workflow.sourceMode === "upload_dataset") {
    return "upload";
  }
  if (UPLOAD_ONLY.includes(requested) && workflow.sourceMode !== "upload_dataset") {
    return "references";
  }
  return requested;
}
