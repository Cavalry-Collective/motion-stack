import { describe, expect, it } from "vitest";

import type { Run } from "@/services/training";

import { runPercent, secondsLeft, trainPhase } from "./train-stage-model";

const run = (status: Run["status"], overrides: Partial<Run> = {}) =>
  ({ id: status, targetId: "t1", status, progress: null, createdAt: "2026-10-25T10:00:00.000Z", ...overrides }) as Run;

describe("trainPhase", () => {
  it("is choosing until something runs, and again after a stop or a failure", () => {
    expect(trainPhase([])).toBe("choose");
    expect(trainPhase([run("terminated"), run("failed")])).toBe("choose");
  });

  it("is training while a run is queued or running, even after an earlier success", () => {
    expect(trainPhase([run("queued")])).toBe("training");
    expect(trainPhase([run("succeeded"), run("running")])).toBe("training");
  });

  it("is trained once a run has succeeded", () => {
    expect(trainPhase([run("failed"), run("succeeded")])).toBe("trained");
  });
});

describe("runPercent", () => {
  it("counts the training phase, not the download or load before it", () => {
    expect(runPercent(run("running", { progress: { pct: 83, phase: "download" } }))).toBe(null);
    expect(runPercent(run("running", { progress: { pct: 40, phase: "load:transformer" } }))).toBe(null);
    expect(runPercent(run("running", { progress: { pct: 40, phase: "train" } }))).toBe(40);
    expect(runPercent(run("running", { progress: { pct: 40 } }))).toBe(40);
  });
});

describe("secondsLeft", () => {
  const updatedAt = "2026-10-25T10:10:00.000Z";

  it("extrapolates from the time spent up to the last update", () => {
    expect(secondsLeft(run("running", { progress: { pct: 25 }, updatedAt }))).toBe(1800);
  });

  it("says nothing before there is enough progress to go on", () => {
    expect(secondsLeft(run("running", { progress: { pct: 2 }, updatedAt }))).toBe(null);
    expect(secondsLeft(run("queued", { updatedAt }))).toBe(null);
  });
});
