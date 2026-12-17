import { describe, expect, it } from "vitest";

import type { DatasetItem } from "@/services/dataset";
import type { Job } from "@/services/jobs";
import type { PlanSlot } from "@/services/workflows";

import {
  bandProgress,
  displayLabel,
  focusAfterRemoval,
  galleryEntries,
  generationProgress,
  generationRampUp,
  imagesToGenerate,
  formatScore,
  instructionFor,
  likenessCheck,
  plannedFromAxes,
  resolvePhase,
  reviewBlocker,
  runningGeneration,
} from "./dataset-stage-model";

const slot = (slotId: string, overrides: Partial<PlanSlot> = {}) =>
  ({ slotId, label: slotId, instruction: `do ${slotId}`, skipped: false, ...overrides }) as PlanSlot;
const item = (id: string, overrides: Partial<DatasetItem> = {}) =>
  ({ id, slotId: null, status: "generated", instruction: null, ...overrides }) as DatasetItem;

describe("resolvePhase", () => {
  it("follows the data when the address names nothing or something unknown", () => {
    expect(resolvePhase(null, "instructions", "dataset_expand")).toBe("instructions");
    expect(resolvePhase("nonsense", "review", "dataset_expand")).toBe("review");
  });

  it("lets the address look back, never ahead", () => {
    expect(resolvePhase("compose", "review", "dataset_expand")).toBe("compose");
    expect(resolvePhase("review", "instructions", "dataset_expand")).toBe("instructions");
  });

  it("shows a running generation, and never a finished one", () => {
    expect(resolvePhase("compose", "generating", "dataset_expand")).toBe("generating");
    expect(resolvePhase("generating", "review", "dataset_expand")).toBe("review");
  });

  it("only ever reviews an uploaded dataset", () => {
    expect(resolvePhase("compose", "review", "upload_dataset")).toBe("review");
  });
});

describe("galleryEntries", () => {
  it("puts each render on its planned slot and keeps renders the plan no longer lists", () => {
    const entries = galleryEntries([slot("S02")], [item("i1", { slotId: "S02" }), item("i9", { slotId: "S99" })]);
    expect(entries.map((entry) => [entry.key, entry.item?.id ?? null])).toEqual([
      ["S02", "i1"],
      ["i9", "i9"],
    ]);
  });

  it("shows every planned slot before anything is generated, and drops an image the creator removed after", () => {
    expect(galleryEntries([slot("S01"), slot("S02")], []).map((entry) => entry.key)).toEqual(["S01", "S02"]);
    expect(galleryEntries([slot("S01"), slot("S02")], [item("i2", { slotId: "S02" })]).map((entry) => entry.key)).toEqual(["S02"]);
  });

  it("leaves out a slot the planner skipped unless something was rendered for it", () => {
    const entries = galleryEntries([slot("S01", { skipped: true }), slot("S02", { skipped: true })], [item("i2", { slotId: "S02" })]);
    expect(entries.map((entry) => entry.key)).toEqual(["S02"]);
  });

  it("lists an uploaded dataset as its images", () => {
    expect(galleryEntries([], [item("u1"), item("u2")]).map((entry) => entry.key)).toEqual(["u1", "u2"]);
  });
});

it("regenerates from the plan's instruction, else the image's own", () => {
  expect(instructionFor({ key: "S01", slot: slot("S01"), item: item("i1", { instruction: "old" }) })).toBe("do S01");
  expect(instructionFor({ key: "i1", slot: null, item: item("i1", { instruction: "own" }) })).toBe("own");
});

describe("likenessCheck", () => {
  const scores = { identity: 0.86, skin_texture: 0.9, physique: 0.75, style: 0.72 };

  it("reads a passing check as the identity score, with every criterion against its pass mark", () => {
    const check = likenessCheck(item("a", { fidelity: { pass: true, scores, reasons: [] } }));
    expect(check).toMatchObject({ status: "passed", likeness: 0.86 });
    expect(check?.status !== "unavailable" && check?.criteria.map(({ criterion, threshold, passed }) => [criterion, threshold, passed])).toEqual([
      ["identity", 0.8, true],
      ["skin_texture", 0.7, true],
      ["physique", 0.7, true],
      ["style", 0.7, true],
    ]);
    expect(formatScore(0.86)).toBe("0.86");
  });

  it("names the criteria a drifted image fails, and keeps the judge's reasons", () => {
    const check = likenessCheck(
      item("a", { fidelity: { pass: false, scores: { ...scores, identity: 0.62 }, reasons: ["The jaw is wider."] } }),
    );
    expect(check).toMatchObject({ status: "drifted", likeness: 0.62, reasons: ["The jaw is wider."] });
    expect(check?.status !== "unavailable" && check?.criteria.filter((each) => !each.passed).map((each) => each.criterion)).toEqual(["identity"]);
  });

  it("says nothing while the image is being made, or when it was never checked", () => {
    expect(likenessCheck(item("a", { status: "generating", fidelity: { pass: false, scores, reasons: [] } }))).toBeNull();
    expect(likenessCheck(item("a", { fidelity: null }))).toBeNull();
    expect(likenessCheck(item("a"))).toBeNull();
    expect(likenessCheck(null)).toBeNull();
  });

  it("says the check was unavailable when the judge failed", () => {
    expect(likenessCheck(item("a", { fidelity: { error: "judge down" } }))).toEqual({ status: "unavailable" });
  });
});

it("counts what is done, failed and still to come", () => {
  const items = [item("a"), item("b", { status: "failed" }), item("c", { status: "generating" }), item("d", { status: "pending" })];
  expect(generationProgress(items)).toEqual({ done: 1, failed: 1, total: 4, remaining: 2 });
});

it("counts progress per band in the bands' order, leaving the unbanded reference out", () => {
  const entries = [
    { key: "S02", slot: slot("S02", { band: "body" }), item: item("b1", { status: "generating" }) },
    { key: "S01", slot: slot("S01", { band: "close" }), item: item("c1") },
    { key: "S03", slot: slot("S03", { band: "close" }), item: item("c2", { status: "failed" }) },
    { key: "ref", slot: null, item: item("ref") },
  ];
  expect(bandProgress(entries)).toEqual([
    { band: "close", done: 1, failed: 1, total: 2 },
    { band: "body", done: 0, failed: 0, total: 1 },
  ]);
  // An axis plan or an uploaded dataset has no bands, so it keeps one bar.
  expect(bandProgress([{ key: "S01", slot: slot("S01", { band: null }), item: item("a") }])).toBe(null);
});

it("finds every generation still running, and nothing else", () => {
  const jobs = [
    { id: "j1", type: "dataset_batch", status: "succeeded" },
    { id: "j2", type: "dataset_item", status: "running" },
    { id: "j3", type: "dataset_batch", status: "queued" },
    { id: "j4", type: "caption", status: "running" },
  ] as Job[];
  expect(runningGeneration(jobs).map((job) => job.id)).toEqual(["j2", "j3"]);
  expect(runningGeneration(jobs.slice(0, 1))).toEqual([]);
});

it("tells waiting for a GPU, loading the model and making images apart", () => {
  const now = Date.parse("2026-12-05T10:03:00Z");
  const jobs = [
    { id: "j1", type: "dataset_batch", status: "queued", progress: null, createdAt: "2026-12-05T10:00:00Z" },
    { id: "j2", type: "dataset_batch", status: "queued", progress: null, createdAt: "2026-12-05T10:02:30Z" },
    { id: "j3", type: "dataset_batch", status: "running", progress: { phase: "load:transformer" }, createdAt: "2026-12-05T10:00:00Z" },
    { id: "j4", type: "dataset_batch", status: "running", progress: { phase: "batch", completed: 2, total: 4 }, createdAt: "2026-12-05T10:00:00Z" },
    { id: "j5", type: "dataset_batch", status: "succeeded", progress: null, createdAt: "2026-12-05T09:00:00Z" },
  ] as Job[];
  expect(generationRampUp(jobs, now)).toEqual({ waiting: 2, loading: 1, working: 1, waitingForMs: 180_000 });
  expect(generationRampUp(jobs.slice(2), now)).toMatchObject({ waiting: 0, waitingForMs: null });
  // A job only seconds into its queue is waiting, but the time is not worth saying yet.
  const justQueued = [{ ...jobs[0], createdAt: "2026-12-05T10:02:57Z" }];
  expect(generationRampUp(justQueued, now)).toMatchObject({ waiting: 1, waitingForMs: null });
  expect(generationRampUp([{ ...jobs[0], createdAt: "2026-12-05T10:02:55Z" }], now)).toMatchObject({ waitingForMs: 5_000 });
});

it("plans one image per combination of the chosen axis values", () => {
  const slots = plannedFromAxes([
    { name: "viewpoint", values: ["front", "side"] },
    { name: "setting", values: ["studio", "street", "park"] },
  ]);
  expect(slots).toHaveLength(6);
  expect(slots[0]).toMatchObject({ slotId: "S01", label: "front · studio" });
  expect(slots[5]).toMatchObject({ slotId: "S06", label: "side · park" });
  expect(plannedFromAxes([])).toEqual([]);
});

describe("imagesToGenerate", () => {
  const edit = (slotId: string, overrides: Partial<PlanSlot> = {}) =>
    slot(slotId, { operation: "edit", needsInstruction: false, ...overrides });

  it("counts the reference photo generation adds when no slot reuses one", () => {
    expect(imagesToGenerate([edit("S01"), edit("S02"), edit("S03")])).toBe(4);
  });

  it("adds nothing when a slot already reuses a reference", () => {
    expect(imagesToGenerate([edit("S01"), edit("S02", { operation: "reuse" })])).toBe(2);
  });

  it("leaves out skipped slots and slots still owed an instruction", () => {
    expect(
      imagesToGenerate([edit("S01"), edit("S02", { skipped: true, operation: "reuse" }), edit("S03", { needsInstruction: true })]),
    ).toBe(2);
  });
});

it("drops the axis names from an axis plan's label and keeps other labels as written", () => {
  expect(displayLabel("viewpoint: front · shot distance: face")).toBe("Front · Face");
  expect(displayLabel("viewpoint: 3/4 left · expression: smiling")).toBe("3/4 left · Smiling");
  expect(displayLabel("Three-quarter left · neutral")).toBe("Three-quarter left · neutral");
});

describe("reviewBlocker", () => {
  const counts = (overrides: Partial<Parameters<typeof reviewBlocker>[0]["counts"]> = {}) => ({
    total: 12, generating: 0, generated: 12, failed: 0, captioned: 12, missingCaption: 0, ...overrides,
  });
  const stopped = 0;

  it("names the first thing training would refuse, in the order it checks", () => {
    expect(reviewBlocker({ loadFailed: true, counts: counts(), stopped })).toBe("Images didn't load");
    expect(reviewBlocker({ loadFailed: false, counts: counts({ failed: 15, generating: 1 }), stopped })).toBe("Retry or remove 15 failed images");
    expect(reviewBlocker({ loadFailed: false, counts: counts({ failed: 1 }), stopped })).toBe("Retry or remove 1 failed image");
    expect(reviewBlocker({ loadFailed: false, counts: counts({ generating: 1, generated: 11 }), stopped })).toBe("Regenerating 1 image…");
    expect(reviewBlocker({ loadFailed: false, counts: counts({ generated: 9, missingCaption: 9 }), stopped })).toBe("At least 10 images");
    expect(reviewBlocker({ loadFailed: false, counts: counts({ missingCaption: 3 }), stopped })).toBe("Write 3 captions first");
  });

  it("names images the creator stopped as stopped, unless some really failed", () => {
    expect(reviewBlocker({ loadFailed: false, counts: counts({ failed: 8 }), stopped: 8 })).toBe("Generate or remove 8 stopped images");
    expect(reviewBlocker({ loadFailed: false, counts: counts({ failed: 8 }), stopped: 7 })).toBe("Retry or remove 8 failed images");
  });

  it("lets a complete, captioned dataset continue", () => {
    expect(reviewBlocker({ loadFailed: false, counts: counts(), stopped })).toBe(null);
  });
});

describe("focusAfterRemoval", () => {
  const order = ["S01", "S02", "S03", "S04"];

  it("moves to the tile that takes the removed one's place", () => {
    expect(focusAfterRemoval(order, new Set(["S02"]))).toBe("S03");
    expect(focusAfterRemoval(order, new Set(["S02", "S03"]))).toBe("S04");
  });

  it("moves back to the tile before when the last ones go", () => {
    expect(focusAfterRemoval(order, new Set(["S04"]))).toBe("S03");
    expect(focusAfterRemoval(order, new Set(["S01", "S03", "S04"]))).toBe("S02");
  });

  it("names nothing when no tile is left, and the first tile for a removal outside the gallery", () => {
    expect(focusAfterRemoval(order, new Set(order))).toBe(null);
    expect(focusAfterRemoval(order, new Set(["R01"]))).toBe("S01");
  });
});
