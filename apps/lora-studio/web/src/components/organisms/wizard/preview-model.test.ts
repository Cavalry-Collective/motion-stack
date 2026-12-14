import { describe, expect, it } from "vitest";

import type { PreviewBatch } from "@/services/preview";

import {
  MAX_TEST_RENDERS,
  SWEEP_WEIGHTS,
  batchErrorMessage,
  composeBatchRenders,
  composeSweepRenders,
  composeTestRenders,
  isAnyBatchGenerating,
  isBatchGenerating,
  isSweepRequest,
  listingExamples,
  splitBatchResults,
} from "./preview-model";

const BASE = { prompt: "me1char, RAW photo, portrait" };

function batch(overrides: Partial<PreviewBatch> = {}): PreviewBatch {
  return {
    id: "batch-1",
    workflowId: "wf-1",
    targetId: "target-1",
    request: { renders: composeBatchRenders({ base: BASE, weight: 0.8, count: 2, sweepSeed: 7 }) },
    results: null,
    status: "queued",
    jobId: "job-1",
    listed: [], ratings: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("composeSweepRenders", () => {
  it("builds one render per SWEEP_WEIGHTS entry, all sharing the given seed", () => {
    const renders = composeSweepRenders(BASE, 42);
    expect(renders.map((render) => render.lora_weight)).toEqual([...SWEEP_WEIGHTS]);
    expect(renders.every((render) => render.seed === 42)).toBe(true);
    expect(renders.every((render) => render.prompt === BASE.prompt)).toBe(true);
  });
});

describe("composeTestRenders", () => {
  it("builds `count` renders at one weight", () => {
    const renders = composeTestRenders(BASE, 0.8, 3);
    expect(renders).toHaveLength(3);
    expect(renders.every((render) => render.lora_weight === 0.8)).toBe(true);
  });

  it("omits seed when none is pinned — every render draws its own", () => {
    const renders = composeTestRenders(BASE, 0.8, 2);
    expect(renders.every((render) => render.seed === undefined)).toBe(true);
  });

  it("carries a pinned seed onto every render", () => {
    const renders = composeTestRenders(BASE, 0.8, 2, 99);
    expect(renders.every((render) => render.seed === 99)).toBe(true);
  });
});

describe("composeBatchRenders", () => {
  it("puts the sweep first, then the test grid", () => {
    const renders = composeBatchRenders({ base: BASE, weight: 0.8, count: 2, sweepSeed: 7 });
    expect(renders).toHaveLength(SWEEP_WEIGHTS.length + 2);
    expect(renders.slice(0, 3).map((render) => render.lora_weight)).toEqual([...SWEEP_WEIGHTS]);
    expect(renders.slice(3).map((render) => render.lora_weight)).toEqual([0.8, 0.8]);
  });

  it("clamps the test grid so the whole batch never exceeds MAX_RENDERS", () => {
    const renders = composeBatchRenders({ base: BASE, weight: 0.8, count: 999, sweepSeed: 7 });
    expect(renders).toHaveLength(12); // MAX_RENDERS
    expect(MAX_TEST_RENDERS).toBe(9);
  });
});

describe("isSweepRequest", () => {
  it("recognises the sweep's own weight pattern", () => {
    expect(isSweepRequest([{ lora_weight: 0.6 }, { lora_weight: 0.8 }, { lora_weight: 1.0 }])).toBe(true);
  });

  it("is false for a batch that doesn't open with the sweep pattern", () => {
    expect(isSweepRequest([{ lora_weight: 0.8 }, { lora_weight: 0.8 }])).toBe(false);
    expect(isSweepRequest([{ lora_weight: 0.6 }])).toBe(false);
  });
});

describe("splitBatchResults", () => {
  it("splits a sweep-shaped batch into its sweep and test-grid results", () => {
    const succeeded = batch({
      status: "succeeded",
      results: {
        renders: Array.from({ length: 5 }, (_, index) => ({
          pathname: `r${index}.png`,
          url: `/api/files/r${index}.png`,
        })),
      },
    });

    const split = splitBatchResults(succeeded);
    expect(split.sweep).toHaveLength(3);
    expect(split.testGrid).toHaveLength(2);
  });

  it("returns a null sweep for a batch that isn't sweep-shaped", () => {
    const notSweep = batch({
      request: { renders: [{ prompt: "x", lora_weight: 0.8 }] },
      status: "succeeded",
      results: { renders: [{ pathname: "r0.png", url: "/api/files/r0.png" }] },
    });

    const split = splitBatchResults(notSweep);
    expect(split.sweep).toBeNull();
    expect(split.testGrid).toHaveLength(1);
  });
});

describe("batch status helpers", () => {
  it("isBatchGenerating / isAnyBatchGenerating track queued and running", () => {
    expect(isBatchGenerating(batch({ status: "queued" }))).toBe(true);
    expect(isBatchGenerating(batch({ status: "running" }))).toBe(true);
    expect(isBatchGenerating(batch({ status: "succeeded" }))).toBe(false);
    expect(isAnyBatchGenerating([batch({ status: "succeeded" }), batch({ status: "running" })])).toBe(true);
    expect(isAnyBatchGenerating([batch({ status: "succeeded" }), batch({ status: "failed" })])).toBe(false);
  });

  it("batchErrorMessage reads the failure reason only off a failed batch", () => {
    expect(batchErrorMessage(batch({ status: "failed", results: { error: "boom" } }))).toBe("boom");
    expect(batchErrorMessage(batch({ status: "succeeded" }))).toBeNull();
  });
});

describe("listingExamples", () => {
  const finished = (id: string, listed: string[]) =>
    batch({
      id,
      status: "succeeded",
      listed,
      request: { renders: [{ prompt: `${id} prompt` }, { prompt: `${id} prompt` }] },
      results: { renders: [`${id}-a.png`, `${id}-b.png`].map((pathname) => ({ pathname, url: `/${pathname}` })) },
    });

  it("offers every finished render until the creator picks any", () => {
    expect(listingExamples([finished("b1", []), batch()]).map((example) => example.url)).toEqual(["/b1-a.png", "/b1-b.png"]);
  });

  it("offers only the picked renders once any is picked, across batches", () => {
    const examples = listingExamples([finished("b2", ["b2-b.png"]), finished("b1", [])]);
    expect(examples).toEqual([{ key: "b2-1", url: "/b2-b.png", prompt: "b2 prompt", targetId: "target-1" }]);
  });
});
