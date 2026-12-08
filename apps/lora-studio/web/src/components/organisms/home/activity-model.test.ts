import { describe, expect, it } from "vitest";

import type { JobInFlight } from "@/services/jobs";

import { activityByWorkflow, minutesLeft } from "./activity-model";

const job = (overrides: Partial<JobInFlight>) =>
  ({
    id: "j",
    type: "train",
    workflowId: "wf-1",
    workflowName: "Ava",
    currentStep: "targets",
    status: "running",
    progress: null,
    createdAt: "2026-10-25T10:00:00.000Z",
    ...overrides,
  }) as JobInFlight;

const now = Date.parse("2026-10-25T10:20:00.000Z");

describe("activityByWorkflow", () => {
  it("groups by LoRA and shows the running work, its progress and time left", () => {
    const activity = activityByWorkflow([job({ progress: { step: 4, total: 10 } })], now);
    expect(activity.get("wf-1")).toMatchObject({ kind: "running", label: "home.running_train", pct: 40, minutesLeft: 30 });
  });

  it("shows a failure only when nothing is running for that LoRA", () => {
    const failed = job({ id: "f", status: "failed", type: "dataset_batch", createdAt: "2026-10-25T10:10:00.000Z" });
    expect(activityByWorkflow([failed], now).get("wf-1")).toMatchObject({ kind: "failed", label: "home.failed_dataset_batch" });
    expect(activityByWorkflow([failed, job({ id: "r" })], now).get("wf-1")?.kind).toBe("running");
  });

  it("leaves a LoRA with nothing running or failed out, and keeps LoRAs apart", () => {
    const activity = activityByWorkflow([job({ workflowId: "wf-2", status: "queued" })], now);
    expect(activity.has("wf-1")).toBe(false);
    expect(activity.get("wf-2")).toMatchObject({ kind: "running", pct: null, minutesLeft: null });
  });

  it("does not read a download's steps as the job's progress", () => {
    const loading = job({ progress: { phase: "download", step: 5, total: 6 } });
    expect(activityByWorkflow([loading], now).get("wf-1")).toMatchObject({ pct: null, minutesLeft: null });
  });

  it("names an unknown kind of job plainly", () => {
    expect(activityByWorkflow([job({ type: "mystery" })], now).get("wf-1")?.label).toBe("home.running_other");
  });
});

describe("minutesLeft", () => {
  it("waits until the job is past 5% before guessing", () => {
    expect(minutesLeft("2026-10-25T10:19:00.000Z", 5, now)).toBe(null);
    expect(minutesLeft("2026-10-25T10:00:00.000Z", 50, now)).toBe(20);
    expect(minutesLeft("2026-10-25T10:00:00.000Z", null, now)).toBe(null);
  });
});
