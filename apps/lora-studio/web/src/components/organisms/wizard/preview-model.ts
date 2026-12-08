import type { PreviewBatch, PreviewRenderRequest, PreviewResultRender } from "@/services/preview";
import { MAX_RENDERS } from "@/services/preview";

/**
 * The Preview screen's pure rules: composing one job's `renders[]` from the test
 * prompt card and the weight sweep, then splitting a returned batch back into the
 * two sections the screen shows (design/wizard-preview.html). One job, not two — the
 * backend loads the pipeline and the LoRA once per batch (preview-job.js), so the
 * "Generate previews" click always sends both halves together.
 */

export const SWEEP_WEIGHTS = [0.6, 0.8, 1.0] as const;

export type RenderBaseParams = {
  prompt: string;
  negative?: string;
  cfg?: number;
  steps?: number;
  sampler?: string;
  width?: number;
  height?: number;
};

/** A fresh 0 ≤ seed < 2^53 integer, the same range the worker draws from (CONTRACTS.md
 * "Determinism") — client-drawn only so the sweep's three renders can share one before
 * any of them has actually run. */
export function drawSeed(): number {
  return Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
}

/** Same prompt, same seed, one render per SWEEP_WEIGHTS entry — the point of the sweep
 * is that only the weight differs. */
export function composeSweepRenders(base: RenderBaseParams, seed: number): PreviewRenderRequest[] {
  return SWEEP_WEIGHTS.map((weight) => ({ ...base, lora_weight: weight, seed }));
}

/** `count` renders at one weight. `seed` is only carried when the caller pinned one
 * (Preview's Advanced "Seed" field) — otherwise every render draws its own, which is
 * what gives the test grid variety. */
export function composeTestRenders(
  base: RenderBaseParams,
  weight: number,
  count: number,
  seed?: number,
): PreviewRenderRequest[] {
  return Array.from({ length: Math.max(0, count) }, () => ({
    ...base,
    lora_weight: weight,
    ...(seed === undefined ? {} : { seed }),
  }));
}

/**
 * The whole batch a "Generate previews" click sends: the sweep first, then the test
 * grid, clamped to MAX_RENDERS so a large "Renders" count never produces a request
 * the API would 400 on (preview.dtos.js `createPreviewSchema` — 1-12 entries).
 */
export function composeBatchRenders(input: {
  base: RenderBaseParams;
  weight: number;
  count: number;
  sweepSeed: number;
  pinnedSeed?: number;
}): PreviewRenderRequest[] {
  const sweep = composeSweepRenders(input.base, input.sweepSeed);
  const roomForTest = Math.max(0, MAX_RENDERS - sweep.length);
  const test = composeTestRenders(input.base, input.weight, Math.min(input.count, roomForTest), input.pinnedSeed);
  return [...sweep, ...test];
}

/** The most renders the test-prompt "Renders" field can ask for once the sweep's
 * three have taken their share of MAX_RENDERS. */
export const MAX_TEST_RENDERS = MAX_RENDERS - SWEEP_WEIGHTS.length;

type BatchSplit = {
  /** Present only when this batch's first three requested renders are recognisably
   * the weight sweep this screen composes — an older or hand-built batch (from
   * outside this UI) just has no sweep section. */
  sweep: PreviewResultRender[] | null;
  testGrid: PreviewResultRender[];
};

/** Whether a batch's *requested* renders open with the sweep pattern — true the
 * instant a batch is created, before any image exists, so the screen can reserve the
 * sweep section's busy tiles while it is still generating. */
export function isSweepRequest(renders: { lora_weight?: number }[]): boolean {
  if (renders.length < SWEEP_WEIGHTS.length) return false;
  return SWEEP_WEIGHTS.every((weight, index) => Math.abs((renders[index]?.lora_weight ?? -1) - weight) < 1e-6);
}

/** Splits a succeeded batch's results back into the sweep and the test grid, by the
 * same positional convention `composeBatchRenders` writes them in. */
export function splitBatchResults(batch: PreviewBatch): BatchSplit {
  const results = batch.results?.renders ?? [];

  if (!isSweepRequest(batch.request.renders)) return { sweep: null, testGrid: results };

  return { sweep: results.slice(0, SWEEP_WEIGHTS.length), testGrid: results.slice(SWEEP_WEIGHTS.length) };
}

export function isBatchGenerating(batch: PreviewBatch): boolean {
  return batch.status === "queued" || batch.status === "running";
}

export function isAnyBatchGenerating(batches: PreviewBatch[]): boolean {
  return batches.some(isBatchGenerating);
}

export function batchErrorMessage(batch: PreviewBatch): string | null {
  return batch.status === "failed" ? (batch.results?.error ?? null) : null;
}

/** One example image the Listing card can offer — a succeeded preview render, the
 * prompt that made it, and which target (LoRA) it came from. */
export type ExampleImage = { key: string; url: string; prompt: string; targetId: string };

/**
 * The renders the listing offers as examples. Once the creator has picked any on Review,
 * only the picked ones; before that, every finished render.
 */
export function listingExamples(batches: PreviewBatch[]): ExampleImage[] {
  const picking = batches.some((batch) => batch.listed.length > 0);
  return batches.flatMap((batch) =>
    (batch.results?.renders ?? []).flatMap((render, index) =>
      picking && !batch.listed.includes(render.pathname)
        ? []
        : [{ key: `${batch.id}-${index}`, url: render.url, prompt: batch.request.renders[index]?.prompt ?? "", targetId: batch.targetId }],
    ),
  );
}
