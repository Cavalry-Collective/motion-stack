/**
 * Whether a RunPod pool can take a job, and what to do when it cannot
 * (specs/011-reliable-generation, data-model "Pool decision").
 *
 * RunPod lowers an endpoint's worker limit to 0 after 7 days with no requests. The owner
 * can also set 0 on purpose to stop spending. The intended limit tells the two apart:
 * it only changes when the owner sets a limit, so a 0 the owner did not ask for is
 * RunPod's, and is restored.
 */

/** The limits each pool was deployed with (apps/lora-studio/workers/README.md "Deployed"). */
export const DEFAULT_WORKER_LIMITS = Object.freeze({ qwen_edit: 4, lora_train: 2, preview: 2 });

/**
 * @param {Record<string, number> | null | undefined} workerLimits  the stored intended limits
 * @param {keyof typeof import('./runpod-port.js').ENDPOINT_KINDS} kind
 */
export function intendedLimit(workerLimits, kind) {
  const stored = workerLimits?.[kind];
  return Number.isInteger(stored) && stored >= 0 ? stored : DEFAULT_WORKER_LIMITS[kind];
}

/**
 * @param {{ current: number, intended: number }} limits
 * @returns {"ready" | "restore" | "disabled"}
 */
export function decidePool({ current, intended }) {
  if (current > 0) return "ready";
  return intended > 0 ? "restore" : "disabled";
}
