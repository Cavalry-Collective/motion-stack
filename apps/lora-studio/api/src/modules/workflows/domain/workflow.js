// Pure workflow rules — no I/O (apps/lora-studio/api/CLAUDE.md "Domain"). The enum lists here
// mirror the CHECK constraints in apps/lora-studio/db/migrations/*_create_workflow_core.cjs; they are
// duplicated rather than imported because migrations are CommonJS build-time scripts,
// not a runtime module this ESM app can share code with — the database is still the
// authority that actually enforces them.

export const WORKFLOW_TYPES = [
  "character",
  "clothing",
  "expression",
  "pose",
  "camera_angle",
  "object",
  "location",
];

/**
 * What a character LoRA's training images wear. The reference photos' own clothing is the
 * default; the base layer and custom clothing are a choice the creator makes.
 */
export const CLOTHING_MODES = ["keep", "plain_fitted", "custom"];
export const DEFAULT_CLOTHING_MODE = "keep";

export const SOURCE_MODES = ["dataset_expand", "upload_dataset"];

// A trigger word must reach the trainer as one token: a space or punctuation splits it
// across tokens, and the caption prompt (settings trigger-word prompt) promises none.
export const TRIGGER_WORD_PATTERN = /^[A-Za-z0-9_]+$/;

export const WORKFLOW_STEPS = [
  "start",
  "model",
  "source",
  "references",
  "plan",
  "review",
  "upload",
  "captions",
  "trigger",
  "targets",
  "preview",
  "deliver",
];

/**
 * The steps a workflow actually walks, which is not all of WORKFLOW_STEPS: `review`
 * belongs to the expand path and `upload` to the upload path, so a flat index over the
 * enum would call one of them "skipped" on every workflow. Before a source mode is
 * chosen the expand path is assumed, the longer of the two.
 *
 * @param {string | null} sourceMode
 */
export function stepsForSourceMode(sourceMode) {
  // Source is no longer a user-facing step (expand-only product); mode is set on Start.
  // Expand: plan covers generate (axes → instructions → image review); then captions.
  const dataset =
    sourceMode === "upload_dataset"
      ? ["upload", "captions", "trigger"]
      : ["references", "plan", "review", "captions", "trigger"];
  // `model` follows Start: the architecture is chosen right after the LoRA's type, and
  // before any dataset work, because captioning is written in that architecture's form
  // (specs/005-choose-training-family).
  return ["start", "model", ...dataset, "targets", "preview", "deliver"];
}

/**
 * Progress never regresses. `current_step` is how far the workflow has *reached*, not
 * which screen is open — going back to an earlier step and pressing Next there would
 * otherwise rewind it, un-completing work that is genuinely done.
 *
 * A step off the workflow's own path (the other source mode's) is not comparable, so
 * it is refused rather than guessed at.
 *
 * @param {{ currentStep: string | null, requestedStep: string, sourceMode: string | null }} input
 * @returns {string} the step the row should hold
 */
export function furthestStep({ currentStep, requestedStep, sourceMode }) {
  const path = stepsForSourceMode(sourceMode);
  const reached = path.indexOf(currentStep ?? "start");
  const requested = path.indexOf(requestedStep);

  if (requested === -1) return currentStep ?? "start";
  return requested > reached ? requestedStep : (currentStep ?? "start");
}

/**
 * Whether a screen may be opened: everything up to and including the furthest step
 * reached, and nothing beyond it (specs/2026-07-26-lora-studio-master-plan.md, revised
 * 2026-07-31 — the wizard is a gated flow, not free navigation).
 *
 * @param {{ step: string, currentStep: string | null, sourceMode: string | null }} input
 */
export function isStepReachable({ step, currentStep, sourceMode }) {
  const path = stepsForSourceMode(sourceMode);
  const reached = path.indexOf(currentStep ?? "start");
  const target = path.indexOf(step);
  return target !== -1 && target <= Math.max(reached, 0);
}

// The wizard's five top-level tabs (specs/2026-07-26-lora-studio-master-plan.md
// "Wizard") — every sub-step in WORKFLOW_STEPS belongs to exactly one.
const TABS = ["start", "dataset", "train", "preview", "deliver"];

const STEP_TAB = {
  start: "start",
  source: "dataset",
  references: "dataset",
  plan: "dataset",
  review: "dataset",
  upload: "dataset",
  captions: "dataset",
  targets: "train",
  preview: "preview",
  deliver: "deliver",
};

const STEP_LABELS = {
  start: "Start",
  source: "Source",
  references: "References",
  plan: "Generate dataset",
  review: "Review images",
  upload: "Upload",
  captions: "Caption",
  targets: "Targets",
  preview: "Preview",
  deliver: "Deliver",
};

const TAB_LABELS = {
  start: "Start",
  dataset: "Dataset",
  train: "Train",
  preview: "Preview",
  deliver: "Deliver",
};

export const TOTAL_TABS = TABS.length;

/** @param {string} step */
export function tabForStep(step) {
  return STEP_TAB[step] ?? "start";
}

/** 1-based position of a step's tab in the five-tab rail (workflows.html "mini-stepper"). */
export function tabIndex(step) {
  return TABS.indexOf(tabForStep(step)) + 1;
}

/**
 * The workflows-table "stage line" — the tab name plus either a human step label or a
 * caller-supplied live detail (item counts, run progress) when one is cheap to compute.
 *
 * @param {{ currentStep: string, detail?: string | null }} input
 */
export function buildStageLine({ currentStep, detail }) {
  const tabLabel = TAB_LABELS[tabForStep(currentStep)] ?? "Start";
  const suffix = detail || STEP_LABELS[currentStep] || currentStep;
  return `${tabLabel} · ${suffix}`;
}

/** A LoRA's name without the " vN" a duplicate gave it. @param {string} name */
export function versionStem(name) {
  return name.replace(/\s+v\d+$/i, "").trim();
}

/**
 * The name a duplicate takes (specs/010-redesign FR-023): the stem, then the lowest free
 * version from v2. Duplicating "Ava v2" while "Ava v3" exists makes "Ava v4", so versions
 * never collide.
 *
 * @param {string} name
 * @param {string[]} takenNames names already in use that start with the same stem
 */
export function nextVersionName(name, takenNames) {
  const stem = versionStem(name);
  const taken = new Set(takenNames.map((each) => each.toLowerCase()));
  for (let version = 2; ; version += 1) {
    const candidate = `${stem} v${version}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}
