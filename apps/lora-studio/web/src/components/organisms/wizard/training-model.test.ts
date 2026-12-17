import { describe, expect, it } from "vitest";

import type { Run, TrainingParams, TrainingTarget } from "@/services/training";

import {
  availableCheckpointIds,
  estimatePreview,
  estimateTraining,
  formatLearningRate,
  formatMinutes,
  formatUsd,
  hasSucceededRun,
  isAnyRunNonTerminal,
  isRunNonTerminal,
  resolveTotalSteps,
  runCounts,
  totalEstimate,
} from "./training-model";

const PARAMS: TrainingParams = {
  epochs: 10,
  repeats: 8,
  lr: 1e-4,
  network_dim: 32,
  alpha: 16,
  resolution: 1024,
  batch_size: 2,
  scheduler: "cosine",
  optimizer: "adamw8bit",
  precision: "bf16",
  save_every: 2,
};

function run(status: Run["status"], overrides: Partial<Run> = {}): Run {
  return {
    id: "run-1",
    targetId: "target-1",
    runNumber: 1,
    status,
    progress: null,
    files: null,
    error: null,
    jobId: null,
    trainedWith: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function target(overrides: Partial<TrainingTarget> = {}): TrainingTarget {
  return {
    id: "target-1",
    workflowId: "wf-1",
    shippedRunId: null,
    shippedEpoch: null,
    family: "sdxl",
    checkpointId: "sdxl-1.0",
    checkpointDisplay: "SDXL 1.0 base",
    params: PARAMS,
    outputName: "mei_sdxl",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("resolveTotalSteps", () => {
  it("mirrors the worker's steps_per_epoch * epochs arithmetic", () => {
    // ceil(30 * 8 / 2) * 10 = 120 * 10 = 1200
    expect(resolveTotalSteps(30, PARAMS)).toBe(1200);
  });

  it("is 0 for a workflow with no generated images yet", () => {
    expect(resolveTotalSteps(0, PARAMS)).toBe(0);
  });

  it("leaves repeats to the step budget when Settings names none, as the API does", () => {
    const auto = { ...PARAMS, repeats: null, batch_size: 1 };
    expect(resolveTotalSteps(16, auto)).toBe(1600);
    expect(resolveTotalSteps(12, auto)).toBe(1560);
    expect(resolveTotalSteps(40, auto)).toBe(2400);
  });

  it("ceils a batch size that doesn't divide evenly", () => {
    expect(resolveTotalSteps(10, { ...PARAMS, repeats: 3, batch_size: 4, epochs: 1 })).toBe(8); // ceil(30/4)=8
  });
});

describe("estimateTraining / estimatePreview", () => {
  it("scales with the family's rate — flux costs more per step than sdxl", () => {
    const sdxl = estimateTraining("sdxl", 1000);
    const flux = estimateTraining("flux", 1000);
    expect(flux.seconds).toBeGreaterThan(sdxl.seconds);
    expect(flux.usd).toBeGreaterThan(sdxl.usd);
  });

  it("preview cost includes a fixed load overhead on top of the per-step rate", () => {
    const zero = estimatePreview("sdxl", 0, 30);
    expect(zero.seconds).toBeGreaterThan(0); // the overhead alone
  });
});

describe("formatMinutes / formatUsd / formatLearningRate", () => {
  it("renders sub-minute durations in seconds", () => {
    expect(formatMinutes(45)).toBe("45s");
  });

  it("rounds to whole minutes above a minute", () => {
    expect(formatMinutes(130)).toBe("2 min");
  });

  it("formats a dollar amount to two decimals", () => {
    expect(formatUsd(1.2)).toBe("$1.20");
  });

  it("writes a learning rate in exponent form, as trainer configs do", () => {
    expect(formatLearningRate(0.0001)).toBe("1e-4");
    expect(formatLearningRate(5e-5)).toBe("5e-5");
    expect(formatLearningRate(0.00015)).toBe("1.5e-4");
  });
});

describe("totalEstimate", () => {
  it("sums seconds and cost across every target", () => {
    const total = totalEstimate([
      { seconds: 100, usd: 1 },
      { seconds: 50, usd: 0.5 },
    ]);
    expect(total).toEqual({ seconds: 150, usd: 1.5 });
  });
});

describe("availableCheckpointIds", () => {
  it("excludes a checkpoint already claimed by a target — one LoRA per checkpoint", () => {
    const targets = [target({ checkpointId: "sdxl-1.0" })];
    expect(availableCheckpointIds(targets, ["sdxl-1.0", "flux-1-dev"])).toEqual(["flux-1-dev"]);
  });
});

describe("run status helpers", () => {
  it("treats only queued/running as non-terminal", () => {
    expect(isRunNonTerminal("queued")).toBe(true);
    expect(isRunNonTerminal("running")).toBe(true);
    expect(isRunNonTerminal("succeeded")).toBe(false);
    expect(isRunNonTerminal("failed")).toBe(false);
    expect(isRunNonTerminal("terminated")).toBe(false);
  });

  it("isAnyRunNonTerminal is true while at least one run is still in flight", () => {
    expect(isAnyRunNonTerminal([run("succeeded"), run("running")])).toBe(true);
    expect(isAnyRunNonTerminal([run("succeeded"), run("failed")])).toBe(false);
  });

  it("runCounts tallies every status, including zero counts", () => {
    expect(runCounts([run("running"), run("queued"), run("queued")])).toEqual({
      queued: 2,
      running: 1,
      succeeded: 0,
      failed: 0,
      terminated: 0,
    });
  });

  it("hasSucceededRun checks a specific target", () => {
    const runs = [run("succeeded", { targetId: "target-1" }), run("failed", { targetId: "target-2" })];
    expect(hasSucceededRun(runs, "target-1")).toBe(true);
    expect(hasSucceededRun(runs, "target-2")).toBe(false);
  });
});
