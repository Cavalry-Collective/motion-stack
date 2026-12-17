import type { Family, Run, RunStatus, TrainingParams, TrainingTarget } from "@/services/training";

/**
 * The Targets/Runs screens' pure rules — arithmetic and small classifications kept
 * out of the polling components (mirrors ./dataset-model.ts).
 */

/**
 * How long a run trains when Settings leaves repeats to the app: about 100 steps a photo
 * within 1,500–2,500 in all. Restated from the API's training-params.js `STEP_BUDGET`.
 */
export const STEP_BUDGET = { perPhoto: 100, min: 1500, max: 2500 } as const;

/** The repeats that land a run inside `STEP_BUDGET` (training-params.js `budgetRepeats`). */
export function budgetRepeats(imageCount: number, params: Pick<TrainingParams, "batch_size" | "epochs">): number {
  if (imageCount <= 0) return 1;
  const target = Math.min(STEP_BUDGET.max, Math.max(STEP_BUDGET.min, imageCount * STEP_BUDGET.perPhoto));
  return Math.min(100, Math.max(1, Math.round((target * params.batch_size) / (imageCount * params.epochs))));
}

/**
 * `steps_per_epoch = ceil(image_count * repeats / batch_size)` (apps/lora-studio/workers/CONTRACTS.md
 * "Epochs → steps"), restated here so the read-only "Total steps" field the Targets
 * screen shows matches what the worker will actually run, without a round trip.
 */
export function resolveTotalSteps(imageCount: number, params: Pick<TrainingParams, "repeats" | "batch_size" | "epochs">): number {
  if (imageCount <= 0) return 0;
  const repeats = params.repeats ?? budgetRepeats(imageCount, params);
  const stepsPerEpoch = Math.ceil((imageCount * repeats) / params.batch_size);
  return stepsPerEpoch * params.epochs;
}

/**
 * GPU list prices per family (publishing/domain/gpu-spend.js `GPU_HOURLY_USD`) — the
 * only server-side rate this app knows. There is no pre-flight estimate endpoint (an
 * estimate can only be measured after a run finishes), so the Targets/Preview
 * "~N min · $X" captions are a client-side projection from these same rates and a
 * rough observed throughput, not a value the API returned.
 */
export const GPU_HOURLY_USD: Record<Family, number> = {
  sdxl: 0.76,
  flux: 1.18,
  krea: 1.18,
};

/** Rough seconds-per-training-step per family, back-derived from design/wizard-targets.html's
 * own worked example (2400 sdxl steps ≈ 22 min, 1440 flux steps ≈ 48 min). An estimate,
 * not a measurement — the Deliver step's GPU spend is the one figure that is measured. */
const TRAIN_SECONDS_PER_STEP: Record<Family, number> = {
  sdxl: 0.55,
  flux: 2.0,
  krea: 2.0,
};

export type Estimate = { seconds: number; usd: number };

export function estimateTraining(family: Family, totalSteps: number): Estimate {
  const seconds = totalSteps * TRAIN_SECONDS_PER_STEP[family];
  return { seconds, usd: (seconds / 3600) * GPU_HOURLY_USD[family] };
}

/** Rough per-render preview cost: a fixed model-load overhead plus steps × the same
 * per-step rate training uses (previews run the same family's pipeline). */
const PREVIEW_LOAD_OVERHEAD_S = 20;

export function estimatePreview(family: Family, renderCount: number, stepsPerRender: number): Estimate {
  const seconds = PREVIEW_LOAD_OVERHEAD_S + renderCount * stepsPerRender * TRAIN_SECONDS_PER_STEP[family];
  return { seconds, usd: (seconds / 3600) * GPU_HOURLY_USD[family] };
}

export function formatMinutes(seconds: number): string {
  const minutes = seconds / 60;
  if (minutes < 1) return `${Math.max(1, Math.round(seconds))}s`;
  return `${Math.round(minutes)} min`;
}

export function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** A learning rate the way trainer configs write it: 1e-4, 5e-5, 1.5e-4. */
export function formatLearningRate(lr: number): string {
  return lr.toExponential();
}

export function totalEstimate(estimates: Estimate[]): Estimate {
  return estimates.reduce(
    (total, estimate) => ({ seconds: total.seconds + estimate.seconds, usd: total.usd + estimate.usd }),
    { seconds: 0, usd: 0 },
  );
}

/** Checkpoints not already claimed by a target on this workflow — one LoRA per
 * checkpoint (manage-targets.js `createTarget`'s TARGET_ALREADY_EXISTS guard). */
export function availableCheckpointIds(targets: TrainingTarget[], checkpointIds: string[]): string[] {
  const taken = new Set(targets.map((target) => target.checkpointId));
  return checkpointIds.filter((id) => !taken.has(id));
}

const NON_TERMINAL_RUN_STATUSES: RunStatus[] = ["queued", "running"];

export function isRunNonTerminal(status: RunStatus): boolean {
  return NON_TERMINAL_RUN_STATUSES.includes(status);
}

export function isAnyRunNonTerminal(runs: Run[]): boolean {
  return runs.some((run) => isRunNonTerminal(run.status));
}

export function runCounts(runs: Run[]): Record<RunStatus, number> {
  return runs.reduce<Record<RunStatus, number>>(
    (counts, run) => ({ ...counts, [run.status]: counts[run.status] + 1 }),
    { queued: 0, running: 0, succeeded: 0, failed: 0, terminated: 0 },
  );
}

/**
 * The run a target's row shows: its most recent. Requeue starts a new run rather than
 * reusing the old one, so a target can own several — the table reports where it stands
 * now, and the earlier attempts stay in the API for anything that needs them.
 */
export function latestRunForTarget(runs: Run[], targetId: string): Run | null {
  return runs
    .filter((run) => run.targetId === targetId)
    .reduce<Run | null>(
      (latest, run) => (!latest || run.createdAt > latest.createdAt ? run : latest),
      null,
    );
}

export function hasSucceededRun(runs: Run[], targetId: string): boolean {
  return runs.some((run) => run.targetId === targetId && run.status === "succeeded");
}
