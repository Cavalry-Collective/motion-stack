import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api-error";
import {
  addReference,
  createWorkflow,
  deleteWorkflow,
  duplicateWorkflow,
  generatePlan,
  getWorkflow,
  listWorkflows,
  removePlanSlot,
  removeReference,
  resetPlanSlot,
  resetPlanTuned,
  terminateJobs,
  tunePlanSlot,
  updatePlanComposition,
  updatePlanSettings,
  updatePlanSlot,
  updatePlannerPrompt,
  updateWorkflow,
} from "./workflows";

const WORKFLOW_ROW = {
  id: "wf-1",
  name: "Mei — character v1",
  triggerWord: "me1char",
  type: "character",
  family: "sdxl",
  sourceMode: null,
  currentStep: "start",
  description: null,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
};

const PLAN_ROW = {
  id: "plan-1",
  workflowId: "wf-1",
  model: "gemini-2.5-pro",
  axes: [{ name: "angle", values: ["Front", "Profile"] }],
  imageCount: 2,
  slots: [
    { slot_id: "S01", label: "Front", instruction: "face the camera", hand_edited: false },
    { slot_id: "S02", label: "Profile", instruction: "turn to profile", hand_edited: true },
  ],
  generatedAt: "2026-07-01T00:00:00.000Z",
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
};

function respondWith(body: unknown, init: ResponseInit = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const callOf = (fetchMock: ReturnType<typeof respondWith>, index: number) =>
  fetchMock.mock.calls[index] as unknown as [string, RequestInit];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("createWorkflow", () => {
  it("POSTs to /workflows with the create payload and parses the created row", async () => {
    const fetchMock = respondWith(WORKFLOW_ROW, { status: 201 });

    await expect(
      createWorkflow({ name: "Mei — character v1", trigger_word: "me1char", type: "character" }),
    ).resolves.toMatchObject({ id: "wf-1", name: "Mei — character v1" });

    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/workflows");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body as string)).toEqual({
      name: "Mei — character v1",
      trigger_word: "me1char",
      type: "character",
    });
  });
});

describe("getWorkflow", () => {
  it("GETs /workflows/:id and parses references and the plan, dropping what no screen reads yet", async () => {
    const fetchMock = respondWith({
      ...WORKFLOW_ROW,
      references: [
        {
          id: "ref-1",
          workflowId: "wf-1",
          position: 1,
          pathname: "wf-1/references/a.png",
          label: null,
          createdAt: "2026-07-01T00:00:00.000Z",
          updatedAt: "2026-07-01T00:00:00.000Z",
          url: "https://blob.example/a.png",
        },
      ],
      plan: PLAN_ROW,
      // Not in the frontend's schema — Targets reads its own list instead, so this
      // must not break parsing.
      targets: [],
      itemSummary: { total: 8, captioned: 5, byStatus: { generated: 8 } },
    });

    const workflow = await getWorkflow("wf-1");

    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("/api/workflows/wf-1");
    expect(workflow.references).toHaveLength(1);
    expect(workflow.references[0]).toMatchObject({ id: "ref-1", url: "https://blob.example/a.png" });
    // The plan's snake_case slots arrive camelCased, so no screen restates the API's shape.
    expect(workflow.plan?.slots[1]).toEqual({
      slotId: "S02",
      label: "Profile",
      instruction: "turn to profile",
      handEdited: true,
      // A plan generated before pruning existed carries neither field; the schema
      // defaults them so an old plan still renders as an ordinary, renderable slot.
      skipped: false,
      skipReason: null,
      needsInstruction: false,
      skipOverride: null,
      operation: "edit",
      sourceReferenceId: null,
      sourceReferencePosition: null,
      changes: [],
      // An axis plan carries no composition; the fields default so one screen's slot
      // type serves both flows (specs/009-plan-composition).
      band: null,
      attributes: null,
      defaults: null,
      tuned: false,
    });
    expect(workflow).not.toHaveProperty("targets");
    expect(workflow.itemSummary).toEqual({ total: 8, captioned: 5, byStatus: { generated: 8 } });
  });

  it("parses a workflow that has no plan yet", async () => {
    respondWith({ ...WORKFLOW_ROW, references: [], plan: null, itemSummary: { total: 0, captioned: 0, byStatus: {} } });
    await expect(getWorkflow("wf-1")).resolves.toMatchObject({ plan: null });
  });

  it("URL-encodes the workflow id", async () => {
    const fetchMock = respondWith({
      ...WORKFLOW_ROW,
      references: [],
      plan: null,
      itemSummary: { total: 0, captioned: 0, byStatus: {} },
    });
    await getWorkflow("wf/needs encoding");
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("/api/workflows/wf%2Fneeds%20encoding");
  });

  it("maps a 404 onto a typed ApiError", async () => {
    respondWith(
      { error: { code: "WORKFLOW_NOT_FOUND", message: "That workflow was not found." } },
      { status: 404 },
    );

    const failure = await getWorkflow("missing").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("WORKFLOW_NOT_FOUND");
  });
});

describe("updateWorkflow", () => {
  it("PATCHes only the provided fields", async () => {
    const fetchMock = respondWith({ ...WORKFLOW_ROW, sourceMode: "dataset_expand" });

    await updateWorkflow("wf-1", { source_mode: "dataset_expand" });

    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/workflows/wf-1");
    expect(options.method).toBe("PATCH");
    expect(JSON.parse(options.body as string)).toEqual({ source_mode: "dataset_expand" });
  });
});

describe("deleteWorkflow", () => {
  it("DELETEs /workflows/:id and resolves with no body", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(deleteWorkflow("wf-1")).resolves.toBeUndefined();
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/workflows/wf-1");
    expect(options.method).toBe("DELETE");
  });
});

describe("duplicateWorkflow", () => {
  it("POSTs /workflows/:id/duplicate and parses the copy's row", async () => {
    const fetchMock = respondWith(
      { ...WORKFLOW_ROW, id: "wf-2", name: "Mei — character v1 (copy)" },
      { status: 201 },
    );

    const copy = await duplicateWorkflow("wf-1");

    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("/api/workflows/wf-1/duplicate");
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe("POST");
    expect(copy).toMatchObject({ id: "wf-2", name: "Mei — character v1 (copy)" });
  });
});

describe("terminateJobs", () => {
  it("POSTs /workflows/:id/terminate-jobs and parses the terminated list", async () => {
    const fetchMock = respondWith({ terminated: [{ id: "job-1" }] });

    const result = await terminateJobs("wf-1");

    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("/api/workflows/wf-1/terminate-jobs");
    expect(result.terminated).toHaveLength(1);
  });
});

describe("addReference", () => {
  it("uploads multipart form data with the file under the 'file' field", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "ref-1",
            workflowId: "wf-1",
            position: 1,
            pathname: "wf-1/references/a.png",
            label: null,
            createdAt: "2026-07-01T00:00:00.000Z",
            updatedAt: "2026-07-01T00:00:00.000Z",
            url: "https://blob.example/a.png",
          }),
          { status: 201 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const file = new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" });
    const reference = await addReference("wf-1", file);

    expect(reference.position).toBe(1);
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/workflows/wf-1/references");
    expect(options.method).toBe("POST");
    // multipart bodies set their own Content-Type (with boundary) — the caller never
    // sets one by hand (apps/lora-studio/web/CLAUDE.md "Coding standards").
    expect((options.headers as Record<string, string> | undefined)?.["content-type"]).toBeUndefined();
    const body = options.body as FormData;
    expect(body instanceof FormData).toBe(true);
    expect((body.get("file") as File).name).toBe("a.png");
  });

  it("maps a 400 (wrong file type) onto a typed, user-facing ApiError", async () => {
    respondWith(
      { error: { code: "REFERENCE_INVALID_TYPE", message: "References must be PNG or JPEG." } },
      { status: 400 },
    );

    const file = new File([new Uint8Array([1])], "a.txt", { type: "text/plain" });
    const failure = await addReference("wf-1", file).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).message).toBe("References must be PNG or JPEG.");
  });
});

describe("the plan endpoints", () => {
  it("POSTs an empty body to regenerate, and the guidance when there is one", async () => {
    const fetchMock = respondWith(PLAN_ROW);

    await generatePlan("wf-1");
    expect(JSON.parse(callOf(fetchMock, 0)[1].body as string)).toEqual({});

    await generatePlan("wf-1", { guidance: "subtler expressions" });
    const [url, options] = callOf(fetchMock, 1);
    expect(url).toBe("/api/workflows/wf-1/plan");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body as string)).toEqual({ guidance: "subtler expressions" });
  });

  it("PATCHes the plan's settings without touching the slots", async () => {
    const fetchMock = respondWith(PLAN_ROW);

    await updatePlanSettings("wf-1", { image_count: 30 });

    const [url, options] = callOf(fetchMock, 0);
    expect(url).toBe("/api/workflows/wf-1/plan");
    expect(options.method).toBe("PATCH");
    expect(JSON.parse(options.body as string)).toEqual({ image_count: 30 });
  });

  it("PATCHes one slot by id — the call that marks it hand-edited", async () => {
    const fetchMock = respondWith(PLAN_ROW);

    await updatePlanSlot("wf-1", "S02", "turn to profile");

    const [url, options] = callOf(fetchMock, 0);
    expect(url).toBe("/api/workflows/wf-1/plan/slots/S02");
    expect(JSON.parse(options.body as string)).toEqual({ instruction: "turn to profile" });
  });

  it("asks to keep hand edits only when told to", async () => {
    const fetchMock = respondWith(PLAN_ROW);

    await generatePlan("wf-1", { preserveHandEdited: true });

    expect(JSON.parse(callOf(fetchMock, 0)[1].body as string)).toEqual({ preserve_hand_edited: true });
  });
});

describe("the composition endpoints", () => {
  const COMPOSED_ROW = {
    ...PLAN_ROW,
    recipe: { focus: 50 },
    slots: [
      {
        slot_id: "S01",
        label: "shot distance: face · viewpoint: front · expression: neutral",
        instruction: "",
        hand_edited: false,
        needs_instruction: true,
        band: "close",
        attributes: { viewpoint: "front", expression: "neutral" },
        defaults: { viewpoint: "front", expression: "neutral" },
        tuned: false,
      },
    ],
  };

  it("parses the recipe and a composed slot's band, attributes, defaults and tuned flag", async () => {
    respondWith(COMPOSED_ROW);

    const plan = await updatePlanComposition("wf-1", { focus: 50 });

    expect(plan.recipe).toEqual({ focus: 50 });
    expect(plan.slots[0]).toMatchObject({
      band: "close",
      attributes: { viewpoint: "front", expression: "neutral" },
      defaults: { viewpoint: "front", expression: "neutral" },
      tuned: false,
      needsInstruction: true,
    });
  });

  it("PATCHes the recipe, a reset of every tuned slot, one slot's attributes, and one slot's reset", async () => {
    const fetchMock = respondWith(COMPOSED_ROW);

    await updatePlanComposition("wf-1", { focus: 80 });
    await resetPlanTuned("wf-1");
    await tunePlanSlot("wf-1", "S01", { viewpoint: "profile left" });
    await resetPlanSlot("wf-1", "S01");

    const bodies = [0, 1, 2, 3].map((index) => {
      const [url, options] = callOf(fetchMock, index);
      return [url, options.method, JSON.parse(options.body as string)];
    });
    expect(bodies).toEqual([
      ["/api/workflows/wf-1/plan", "PATCH", { recipe: { focus: 80 } }],
      ["/api/workflows/wf-1/plan", "PATCH", { reset_tuned: true }],
      ["/api/workflows/wf-1/plan/slots/S01", "PATCH", { attributes: { viewpoint: "profile left" } }],
      ["/api/workflows/wf-1/plan/slots/S01", "PATCH", { reset: true }],
    ]);
  });

  it("DELETEs one slot and parses the renumbered plan it gets back", async () => {
    const fetchMock = respondWith(COMPOSED_ROW);

    const plan = await removePlanSlot("wf-1", "S02");

    const [url, options] = callOf(fetchMock, 0);
    expect(url).toBe("/api/workflows/wf-1/plan/slots/S02");
    expect(options.method).toBe("DELETE");
    expect(plan.slots).toHaveLength(1);
  });
});

describe("removeReference", () => {
  it("DELETEs /references/:id", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await removeReference("ref-1");
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/references/ref-1");
    expect(options.method).toBe("DELETE");
  });
});

describe("a LoRA's own planner instructions", () => {
  it("PATCHes the text, and null to go back to the default", async () => {
    const fetchMock = respondWith({ ...PLAN_ROW, plannerPrompt: "Plan a coverage set." });
    const saved = await updatePlannerPrompt("wf-1", "Plan a coverage set.");
    expect(saved.plannerPrompt).toBe("Plan a coverage set.");
    expect(callOf(fetchMock, 0)[0]).toBe("/api/workflows/wf-1/plan");
    expect(callOf(fetchMock, 0)[1].method).toBe("PATCH");
    expect(JSON.parse(String(callOf(fetchMock, 0)[1].body))).toEqual({ planner_prompt: "Plan a coverage set." });

    const resetMock = respondWith({ ...PLAN_ROW, plannerPrompt: null });
    expect((await updatePlannerPrompt("wf-1", null)).plannerPrompt).toBe(null);
    expect(JSON.parse(String(callOf(resetMock, 0)[1].body))).toEqual({ planner_prompt: null });
  });

  it("reads the plan's own instructions and the default they replace off the detail", async () => {
    respondWith({
      ...WORKFLOW_ROW,
      references: [],
      plan: { ...PLAN_ROW, plannerPrompt: null, plannerPromptDefault: "The family default." },
      itemSummary: { total: 0, captioned: 0, byStatus: {} },
    });
    const detail = await getWorkflow("wf-1");
    expect(detail.plan?.plannerPrompt).toBe(null);
    expect(detail.plan?.plannerPromptDefault).toBe("The family default.");
  });

  it("parses a plan saved before the column existed", async () => {
    respondWith(PLAN_ROW);
    const plan = await updatePlanSettings("wf-1", { image_count: 2 });
    expect(plan.plannerPrompt).toBe(null);
    expect(plan.plannerPromptDefault).toBe(null);
  });
});

describe("listWorkflows for Home", () => {
  it("sends the status filter and reads the thumbnail and published state", async () => {
    const fetchMock = respondWith({
      data: [{ ...WORKFLOW_ROW, stepIndex: 1, totalSteps: 5, stageLine: "Start", jobCounts: {}, thumbnailUrl: "/files/a.png", published: true }],
      page: 1,
      recordsPerPage: 25,
      totalRecords: 1,
    });
    const list = await listWorkflows({ q: "ava", status: "published" });
    expect(callOf(fetchMock, 0)[0]).toBe("/api/workflows?q=ava&status=published");
    expect(list.data[0]).toMatchObject({ thumbnailUrl: "/files/a.png", published: true });
  });

  it("reads a row from a backend that predates the fields", async () => {
    respondWith({ data: [{ ...WORKFLOW_ROW, stepIndex: 1, totalSteps: 5, stageLine: "Start", jobCounts: {} }], page: 1, recordsPerPage: 25, totalRecords: 1 });
    expect((await listWorkflows()).data[0]).toMatchObject({ thumbnailUrl: null, published: false });
  });
});
