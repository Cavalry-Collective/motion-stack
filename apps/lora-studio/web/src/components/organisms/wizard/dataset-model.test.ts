import { describe, expect, it } from "vitest";

import type { DatasetItem, ItemStatus } from "@/services/dataset";
import type { Job } from "@/services/jobs";

import {
  countItems,
  isAnyItemGenerating,
  isCaptionCandidate,
  itemProgressPercent,
  jobPercent,
  runningCaptionJob,
  versionNumber,
} from "./dataset-model";

const item = (overrides: Partial<DatasetItem> & { id: string }): DatasetItem => ({
  workflowId: "wf-1",
  slotId: null,
  label: null,
  instruction: null,
  caption: null,
  tags: [],
  sourceReferenceId: null,
  status: "generated" as ItemStatus,
  error: null,
  currentVersionId: null,
  captionEdited: false,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
  url: null,
  thumbnailUrl: null,
  ...overrides,
});

const job = (overrides: Partial<Job> & { id: string }): Job => ({
  type: "dataset_item",
  subjectId: null,
  runpodRequestId: null,
  status: "running",
  progress: null,
  error: null,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
  ...overrides,
});

describe("countItems", () => {
  it("counts pending alongside generating — from the grid they are the same wait", () => {
    const counts = countItems([
      item({ id: "1", status: "generated", caption: "a caption" }),
      item({ id: "2", status: "generating" }),
      item({ id: "3", status: "pending" }),
      item({ id: "4", status: "failed" }),
      item({ id: "5", status: "generated", caption: "   " }),
    ]);

    expect(counts).toEqual({
      total: 5,
      generating: 2,
      generated: 2,
      failed: 1,
      captioned: 1,
      // Only finished images without a caption — not the generating/pending/failed rows.
      missingCaption: 1,
    });
  });
});

describe("isAnyItemGenerating", () => {
  it("is the polling condition — true while anything is still in flight", () => {
    expect(isAnyItemGenerating([item({ id: "1" }), item({ id: "2", status: "generating" })])).toBe(true);
    expect(isAnyItemGenerating([item({ id: "1" }), item({ id: "2", status: "failed" })])).toBe(false);
  });
});

describe("isCaptionCandidate", () => {
  it("leaves an image that has not rendered yet for later", () => {
    const unrendered = item({ id: "1", caption: null, currentVersionId: null });
    expect(isCaptionCandidate(unrendered, { scope: "all", overwriteEdited: true })).toBe(false);
  });

  it("skips a hand-edited caption unless overwrite is on", () => {
    const edited = item({ id: "1", caption: "mine", captionEdited: true, currentVersionId: "v1" });

    expect(isCaptionCandidate(edited, { scope: "all", overwriteEdited: false })).toBe(false);
    expect(isCaptionCandidate(edited, { scope: "all", overwriteEdited: true })).toBe(true);
  });

  it("skips an already-captioned image when the scope is missing-only", () => {
    const captioned = item({ id: "1", caption: "a caption", currentVersionId: "v1" });

    expect(isCaptionCandidate(captioned, { scope: "missing", overwriteEdited: false })).toBe(false);
    expect(isCaptionCandidate(captioned, { scope: "all", overwriteEdited: false })).toBe(true);
  });
});

describe("jobPercent", () => {
  it("reads the worker's step/total callback", () => {
    expect(jobPercent({ progress: { step: 7, total: 28 } })).toBe(25);
  });

  it("reads the caption job's completed/total counter", () => {
    expect(jobPercent({ progress: { completed: 6, total: 12 } })).toBe(50);
  });

  it("is null when nothing has been reported yet, rather than a fake zero", () => {
    expect(jobPercent({ progress: null })).toBeNull();
    expect(jobPercent({ progress: { phase: "edit" } })).toBeNull();
  });
});

describe("itemProgressPercent", () => {
  it("maps only open dataset_item jobs, newest first, one per item", () => {
    const percentByItem = itemProgressPercent([
      job({ id: "j3", subjectId: "item-1", progress: { step: 1, total: 4 } }),
      job({ id: "j2", subjectId: "item-1", status: "succeeded", progress: { step: 4, total: 4 } }),
      job({ id: "j1", subjectId: "item-2", status: "queued" }),
      job({ id: "j0", type: "caption", subjectId: null }),
    ]);

    expect(percentByItem.get("item-1")).toBe(25);
    expect(percentByItem.get("item-2")).toBeNull();
    expect(percentByItem.size).toBe(2);
  });
});

describe("runningCaptionJob", () => {
  it("finds the caption job still in flight, and nothing once it finished", () => {
    expect(runningCaptionJob([job({ id: "j1", type: "caption" })])?.id).toBe("j1");
    expect(runningCaptionJob([job({ id: "j1", type: "caption", status: "succeeded" })])).toBeNull();
  });
});

describe("versionNumber", () => {
  it("numbers a newest-first history so the oldest row is v1", () => {
    expect(versionNumber(0, 3)).toBe(3);
    expect(versionNumber(2, 3)).toBe(1);
  });
});
