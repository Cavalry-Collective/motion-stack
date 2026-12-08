import type { Run } from "@/services/training";

export type TrainPhase = "choose" | "training" | "trained";

/**
 * Where Train stands for the LoRA's checkpoint: choosing (nothing trained, nothing
 * running, including after a stop or a failure), training, or trained.
 */
export function trainPhase(runs: Run[]): TrainPhase {
  if (runs.some((run) => run.status === "queued" || run.status === "running")) return "training";
  if (runs.some((run) => run.status === "succeeded")) return "trained";
  return "choose";
}

/**
 * Whether a progress report measures the work itself. A worker reports each phase's own
 * steps (apps/lora-studio/workers/CONTRACTS.md "Progress"), so 5 of 6 files downloaded reads as 83% of a
 * training run that has not started. Only a working phase counts.
 */
export function isWorkPhase(phase: string | null | undefined): boolean {
  return !phase || !/^(start|download|load|upload)/.test(phase);
}

/** How far a run has got, or null while it is still getting ready. */
export function runPercent(run: Pick<Run, "progress">): number | null {
  const pct = run.progress?.pct ?? null;
  return pct !== null && isWorkPhase(run.progress?.phase) ? pct : null;
}

/**
 * Seconds left on a run from how far it has got (data-model.md "Time left"): elapsed ×
 * (100 − pct) / pct, measured to the run's last update so it reads the same on every
 * render. Null until the run reports enough progress to extrapolate from.
 */
export function secondsLeft(run: Pick<Run, "createdAt" | "updatedAt" | "progress">): number | null {
  // The worker's own estimate counts from its first training step, so it leaves out the
  // queue and the model load that this extrapolation would spread over the whole run.
  const reported = run.progress?.etaSeconds;
  if (typeof reported === "number" && isWorkPhase(run.progress?.phase)) return reported;
  const pct = runPercent(run);
  if (pct === null || pct < 5 || pct >= 100) return null;
  const elapsed = (Date.parse(run.updatedAt) - Date.parse(run.createdAt)) / 1000;
  return Math.max(0, (elapsed * (100 - pct)) / pct);
}
