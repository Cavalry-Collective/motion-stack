// Mirrors the CHECK constraints in apps/lora-studio/db/migrations/*_create_training_and_jobs.cjs — see
// modules/workflows/domain/workflow.js for why these are duplicated rather than shared
// with the (CommonJS, build-time) migration files.

export const JOB_TYPES = ["dataset_item", "dataset_batch", "train", "preview", "publish", "plan", "caption", "reference_edit"];
export const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "terminated"];
export const TERMINAL_JOB_STATUSES = ["succeeded", "failed", "terminated"];

/** @param {string} status */
export function isTerminal(status) {
  return TERMINAL_JOB_STATUSES.includes(status);
}
