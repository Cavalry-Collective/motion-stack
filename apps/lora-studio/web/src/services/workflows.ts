import { z } from "zod";

import { toBrowserFileUrl } from "./file-url";
import { UPLOAD_TIMEOUT_MS, WRITE_TIMEOUT_MS, apiRequest, apiUpload } from "./http";
import { jobSchema } from "./jobs";
import type { Job } from "./jobs";

/**
 * Mirrors the backend's workflows route group. The list row carries what the
 * workflows table renders: the five-tab position, the stage line, and the job-status
 * breakdown (apps/lora-studio/api/src/modules/workflows/service/list-workflows.js).
 */

export const WORKFLOW_TYPES = [
  "character",
  "clothing",
  "expression",
  "pose",
  "camera_angle",
  "object",
  "location",
] as const;

export type WorkflowType = (typeof WORKFLOW_TYPES)[number];

/** Mirrors apps/lora-studio/api/src/modules/workflows/domain/workflow.js SOURCE_MODES. */
export const SOURCE_MODES = ["dataset_expand", "upload_dataset"] as const;
/** What a character LoRA's images wear (workflow.js `CLOTHING_MODES`). */
export const CLOTHING_MODES = ["plain_fitted", "keep", "custom"] as const;

/** Mirrors composition.js DATASET_SIZES: Low plans 12 images, Standard 16, Max 24. */
export const DATASET_SIZES = ["low", "standard", "max"] as const;
export type DatasetSize = (typeof DATASET_SIZES)[number];
export type ClothingMode = (typeof CLOTHING_MODES)[number];

export type SourceMode = (typeof SOURCE_MODES)[number];

/**
 * The architecture a workflow trains, chosen at the Start step. It decides the caption
 * form (SDXL learns from tags, Flux from prose) and which checkpoints Targets may offer,
 * so it has to be settled before the dataset is captioned
 *. Mirrors the backend's checkpoint catalog.
 */
export const WORKFLOW_FAMILIES = ["sdxl", "flux", "krea"] as const;

export type WorkflowFamily = (typeof WORKFLOW_FAMILIES)[number];

/**
 * Mirrors WORKFLOW_STEPS — the wizard's sub-step order. `runs` is the backend's name
 * for the `wizard-train` screen (lib/routes.ts `segmentForWorkflowStep`).
 */
export const WORKFLOW_STEPS = [
  "start",
  "model",
  "source",
  "references",
  "plan",
  "review",
  "upload",
  "captions",
  "trigger",
  "targets",
  "runs",
  "preview",
  "deliver",
] as const;

export type WorkflowStep = (typeof WORKFLOW_STEPS)[number];

/** A job the workflow is still waiting on — everything outside the terminal set. */
const NON_TERMINAL_JOB_STATUSES = ["queued", "running"] as const;

const workflowListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  triggerWord: z.string().nullable(),
  type: z.enum(WORKFLOW_TYPES),
  family: z.enum(WORKFLOW_FAMILIES).nullable(),
  sourceMode: z.enum(SOURCE_MODES).nullable(),
  currentStep: z.string(),
  description: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  stepIndex: z.number().int(),
  totalSteps: z.number().int(),
  stageLine: z.string(),
  jobCounts: z.record(z.string(), z.number().int()),
  // Home's thumbnail (first reference, else first generated image) and whether any site
  // has the model's link (list-workflows.js). Defaulted, since the apps deploy apart.
  thumbnailUrl: z.string().nullable().default(null),
  published: z.boolean().default(false),
});

const workflowListSchema = z.object({
  data: z.array(workflowListItemSchema),
  page: z.number().int(),
  recordsPerPage: z.number().int(),
  totalRecords: z.number().int(),
  // Only sent while a search is active: the total before the filter, so the footer can
  // keep "filtered from N" on screen (apps/lora-studio/api/.../service/list-workflows.js).
  unfilteredTotal: z.number().int().optional(),
});

export type WorkflowListItem = z.infer<typeof workflowListItemSchema>;
export type WorkflowList = z.infer<typeof workflowListSchema>;

/** The sort keys the workflows list endpoint recognises. */
export const WORKFLOW_SORT_FIELDS = ["name", "type", "created_at", "updated_at"] as const;

export type WorkflowSortField = (typeof WORKFLOW_SORT_FIELDS)[number];

/** Home's All / In progress / Published filter; no status is All. */
export const WORKFLOW_LIST_STATUSES = ["in_progress", "published"] as const;

export type WorkflowListStatus = (typeof WORKFLOW_LIST_STATUSES)[number];

export type ListWorkflowsQuery = {
  q?: string;
  status?: WorkflowListStatus;
  page?: number;
  recordsPerPage?: number;
  sortBy?: WorkflowSortField;
  sortOrder?: "asc" | "desc";
};

export function listWorkflows(
  query: ListWorkflowsQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<WorkflowList> {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.status) params.set("status", query.status);
  if (query.page) params.set("page", String(query.page));
  if (query.recordsPerPage) params.set("recordsPerPage", String(query.recordsPerPage));
  if (query.sortBy) params.set("sortBy", query.sortBy);
  if (query.sortOrder) params.set("sortOrder", query.sortOrder);

  const search = params.toString();
  return apiRequest(search ? `/workflows?${search}` : "/workflows", {
    schema: workflowListSchema,
    signal: options.signal,
  });
}

const triggerWordResultSchema = z.object({ trigger_word: z.string().min(1) });

/**
 * POST /trigger-words/generate — Gemini invents a Start-form token from name + type
 * (and optional description). Uses Settings → Prompts when a custom template is set.
 */
export function generateTriggerWord(body: {
  name: string;
  type: WorkflowType;
  description?: string | null;
}): Promise<{ trigger_word: string }> {
  return apiRequest("/trigger-words/generate", {
    method: "POST",
    body,
    schema: triggerWordResultSchema,
  });
}

/**
 * How many jobs are in flight across every workflow — what the topbar indicator
 * counts. The API has no global jobs endpoint; the list already carries a per-status
 * breakdown per workflow, so summing it here costs one request instead of N.
 */
export function runningJobCount(list: WorkflowList): number {
  return list.data.reduce(
    (total, workflow) =>
      total +
      NON_TERMINAL_JOB_STATUSES.reduce(
        (perWorkflow, status) => perWorkflow + (workflow.jobCounts[status] ?? 0),
        0,
      ),
    0,
  );
}

/**
 * The same non-terminal jobs, per workflow rather than summed — what the topbar's
 * indicator opens to show. Only workflows with something in flight are listed, most
 * recently touched first, which is the order the list already arrives in.
 */
export type WorkflowJobsInFlight = {
  id: string;
  name: string;
  currentStep: string;
  stageLine: string;
  queued: number;
  running: number;
};

export function jobsInFlightByWorkflow(list: WorkflowList): WorkflowJobsInFlight[] {
  return list.data
    .map((workflow) => ({
      id: workflow.id,
      name: workflow.name,
      currentStep: workflow.currentStep,
      stageLine: workflow.stageLine,
      queued: workflow.jobCounts.queued ?? 0,
      running: workflow.jobCounts.running ?? 0,
    }))
    .filter((workflow) => workflow.queued + workflow.running > 0);
}

/**
 * The plain workflow row (apps/lora-studio/api/src/modules/workflows/repo/workflows.repo.js
 * `toWorkflow`) — what create/update return, and the base of the detail shape below.
 */
const workflowSchema = z.object({
  id: z.string(),
  name: z.string(),
  triggerWord: z.string().nullable(),
  type: z.enum(WORKFLOW_TYPES),
  family: z.enum(WORKFLOW_FAMILIES).nullable(),
  sourceMode: z.enum(SOURCE_MODES).nullable(),
  currentStep: z.string(),
  description: z.string().nullable(),
  // Defaulted, since the apps deploy apart.
  clothingMode: z.enum(CLOTHING_MODES).default("keep"),
  clothingDescription: z.string().nullable().default(null),
  recommendedWeight: z.number().nullable().default(null),
  /** Low, Standard or Max, chosen on Subject. Null on a LoRA from before the choice: the app default. */
  effort: z.enum(DATASET_SIZES).nullable().default(null),
  /** The post-training test's prompts as the creator listed them; null means the defaults. */
  testPrompts: z.array(z.string()).nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Workflow = z.infer<typeof workflowSchema>;

/** Mirrors the references repo's row shape, plus the storage-backed download URL. */
const referenceSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  position: z.number().int(),
  pathname: z.string(),
  label: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  url: z.string().transform(toBrowserFileUrl),
  // A grid-sized derivative of `url` (add-reference.js). Absent on a response written
  // before thumbnails existed and null where the resize failed, so the grid falls back
  // to `url` rather than the parse failing.
  thumbnailUrl: z
    .union([z.string(), z.null()])
    .optional()
    .transform((url) => (url ? toBrowserFileUrl(url) : null)),
});

export type Reference = z.infer<typeof referenceSchema>;

/**
 * One coverage axis of the plan matrix — `angle × 6` in the Plan screen's chips
 * (apps/lora-studio/api/src/modules/workflows/domain/planner.js).
 */
const planAxisSchema = z.object({
  name: z.string(),
  values: z.array(z.string()),
});

export type PlanAxis = z.infer<typeof planAxisSchema>;

/**
 * A slot is one planned image: its position in the matrix (`label`) and the
 * Qwen-Image-Edit instruction that renders it. `hand_edited` is what survives a
 * regenerate (planner.js `normalizePlannerResponse`), so the screen marks it.
 */
export const PLAN_BANDS = ["close", "bust", "body"] as const;
export type PlanBand = (typeof PLAN_BANDS)[number];
const planBandSchema = z.enum(PLAN_BANDS);

/** Mirrors composition.js ATTRIBUTE_VALUES — what a composed slot can be tuned to. */
export const SLOT_ATTRIBUTE_VALUES = {
  viewpoint: [
    "front",
    "3/4 left",
    "3/4 right",
    "profile left",
    "profile right",
    "high angle",
    "low angle",
    "back",
    "over the shoulder",
  ],
  context: [
    "plain studio backdrop",
    "city street in daylight",
    "café interior",
    "park under trees",
    "living room with lamp light",
    "beach at golden hour",
    "office with window light",
    "rooftop at dusk",
    "kitchen in morning light",
    "forest trail",
    "library",
    "train station",
    "garden in soft shade",
    "art gallery",
    "street at night with shop lights",
    "coloured studio backdrop",
    "bookshop",
    "lakeside on an overcast day",
    "hotel lobby",
    "snowy street",
    "market",
    "bedroom by a window",
    "mountain lookout",
    "rainy sidewalk",
    "studio",
    "outdoor",
    "indoor",
  ],
  pose: ["standing", "walking", "sitting", "arms crossed", "hands in pockets"],
  expression: ["neutral", "smile", "laugh", "serious", "surprised", "sad"],
} as const;
export type SlotAttributeField = keyof typeof SLOT_ATTRIBUTE_VALUES;

const slotAttributesSchema = z.object({
  viewpoint: z.string().optional(),
  context: z.string().optional(),
  pose: z.string().optional(),
  expression: z.string().optional(),
});
export type SlotAttributes = z.infer<typeof slotAttributesSchema>;

const planSlotSchema = z
  .object({
    slot_id: z.string(),
    label: z.string(),
    // Null/empty when operation is "reuse" (reference already matches the slot).
    instruction: z.string().nullable().optional(),
    hand_edited: z.boolean().default(false),
    // The planner prunes combinations the cartesian product should never have produced
    // (a facial expression on a back view). The row stays so the table can show what was
    // dropped and why; it renders no image.
    skipped: z.boolean().default(false),
    skip_reason: z.string().nullable().optional(),
    // The planner answered this slot without an instruction, even after the repair
    // rounds. It renders nothing until regenerated or written by hand.
    needs_instruction: z.boolean().default(false),
    // A skip decision the reviewer made, which outranks the planner on every regenerate.
    skip_override: z.enum(["skip", "keep"]).nullable().optional(),
    operation: z.enum(["edit", "reuse"]).optional(),
    source_reference_id: z.string().nullable().optional(),
    source_reference_position: z.number().int().positive().nullable().optional(),
    changes: z
      .array(
        z.object({
          axis: z.string(),
          from: z.string().optional(),
          to: z.string(),
        }),
      )
      .optional(),
    // A slot planned by composition: which framing band it
    // sits in, what it depicts, what it started as, and whether the operator changed it.
    // An axis slot carries none of these.
    band: planBandSchema.nullable().optional(),
    attributes: slotAttributesSchema.nullable().optional(),
    defaults: slotAttributesSchema.nullable().optional(),
    tuned: z.boolean().default(false),
  })
  .transform((slot) => {
    const instruction = slot.instruction ?? "";
    return {
      slotId: slot.slot_id,
      label: slot.label,
      instruction,
      handEdited: slot.hand_edited,
      skipped: slot.skipped,
      skipReason: slot.skip_reason ?? null,
      needsInstruction: slot.needs_instruction,
      skipOverride: slot.skip_override ?? null,
      operation: (slot.operation ?? (instruction ? "edit" : "reuse")) as "edit" | "reuse",
      sourceReferenceId: slot.source_reference_id ?? null,
      sourceReferencePosition: slot.source_reference_position ?? null,
      changes: slot.changes ?? [],
      band: slot.band ?? null,
      attributes: slot.attributes ?? null,
      defaults: slot.defaults ?? null,
      tuned: slot.tuned,
    };
  });

export type PlanSlot = z.infer<typeof planSlotSchema>;

/** Mirrors plans.repo.js `toPlan`. `generatedAt` is null until Gemini has run once. */
const planSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  model: z.string().nullable(),
  axes: z.array(planAxisSchema),
  imageCount: z.number().int(),
  slots: z.array(planSlotSchema),
  // Set on a plan composed by recipe; null on one built from axes (plans.recipe).
  // `focus` is only on plans composed before the fixed shot mix, and is not read.
  recipe: z.object({ focus: z.number().optional(), size: z.enum(DATASET_SIZES).optional() }).nullable().default(null),
  // The LoRA's own planner instructions, and — on the detail only — the family default
  // they replace (get-workflow.js), so the Advanced panel can show what Reset goes back to.
  plannerPrompt: z.string().nullable().default(null),
  plannerPromptDefault: z.string().nullable().default(null),
  generatedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Plan = z.infer<typeof planSchema>;

/**
 * The dataset's status/caption breakdown (datasetItemsRepo.summary) — the Targets
 * screen's dataset inset reads `total` for the image count. There is no byte size or
 * zip name here: the zip itself is only built once `POST /train` actually runs, so a
 * pre-flight "size" would be invented rather than observed.
 */
const itemSummarySchema = z.object({
  total: z.number().int(),
  captioned: z.number().int(),
  byStatus: z.record(z.string(), z.number().int()),
});

export type ItemSummary = z.infer<typeof itemSummarySchema>;

/** GET /workflows/:id's full wizard-resume shape (get-workflow.js). */
const workflowDetailSchema = workflowSchema.extend({
  references: z.array(referenceSchema),
  plan: planSchema.nullable(),
  itemSummary: itemSummarySchema,
  // Whether a training run finished, and which sites hold the model's link
  // (get-workflow.js). Defaulted, since the apps deploy apart.
  trained: z.boolean().default(false),
  // Only what the stage rail names the trained checkpoint by; Train reads the full list
  // from the training module.
  targets: z.array(z.object({ checkpointId: z.string(), checkpointDisplay: z.string().nullable() })).default([]),
  /** What the post-training test renders until its list is edited, and what Reset goes back to. */
  testPromptsDefault: z.array(z.string()).default([]),
  publishedOn: z.array(z.string()).default([]),
});

export type WorkflowDetail = z.infer<typeof workflowDetailSchema>;

export const MAX_REFERENCES = 5;

/**
 * The file types POST /workflows/:id/references accepts (apps/lora-studio/api/src/modules/
 * workflows/service/add-reference.js). Mirrored so the screen can refuse a file before
 * sending it and say which one; the route still checks the same rule.
 *
 * The route's 20 MB limit is not mirrored: it applies to the file after the browser
 * downscales it (useImageUploads), so a larger original still uploads.
 */
export const REFERENCE_CONTENT_TYPES: readonly string[] = ["image/png", "image/jpeg"];

export type CreateWorkflowInput = {
  name: string;
  trigger_word?: string | null;
  type: WorkflowType;
  family?: WorkflowFamily;
  description?: string | null;
  effort?: DatasetSize;
};

export function createWorkflow(input: CreateWorkflowInput): Promise<Workflow> {
  return apiRequest("/workflows", { method: "POST", body: input, schema: workflowSchema });
}

export function getWorkflow(id: string, options: { signal?: AbortSignal } = {}): Promise<WorkflowDetail> {
  return apiRequest(`/workflows/${encodeURIComponent(id)}`, {
    schema: workflowDetailSchema,
    signal: options.signal,
  });
}

export type UpdateWorkflowInput = Partial<{
  name: string;
  trigger_word: string;
  type: WorkflowType;
  family: WorkflowFamily;
  current_step: WorkflowStep;
  description: string;
  source_mode: SourceMode;
  clothing_mode: ClothingMode;
  clothing_description: string;
  recommended_weight: number;
  effort: DatasetSize;
  /** One to four prompts; null hands the post-training test back to the defaults. */
  test_prompts: string[] | null;
}>;

export function updateWorkflow(id: string, patch: UpdateWorkflowInput): Promise<Workflow> {
  return apiRequest(`/workflows/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: patch,
    schema: workflowSchema,
    timeoutMs: WRITE_TIMEOUT_MS,
  });
}

export function deleteWorkflow(id: string): Promise<void> {
  return apiRequest(`/workflows/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/**
 * POST /workflows/:id/duplicate — Deliver's "Duplicate as v2". Copies the workflow,
 * its plan and its training targets; the copy's dataset starts empty, so it lands
 * back on whichever sub-step still has something to show (duplicate-workflow.js).
 */
export function duplicateWorkflow(id: string): Promise<Workflow> {
  return apiRequest(`/workflows/${encodeURIComponent(id)}/duplicate`, {
    method: "POST",
    schema: workflowSchema,
  });
}

const terminateJobsResponseSchema = z.object({ terminated: z.array(z.unknown()) });

export function terminateJobs(id: string): Promise<{ terminated: unknown[] }> {
  return apiRequest(`/workflows/${encodeURIComponent(id)}/terminate-jobs`, {
    method: "POST",
    schema: terminateJobsResponseSchema,
  });
}

/**
 * POST /workflows/:id/references — multipart, the one non-JSON request in this
 * module (controller/routes.js reads the first attached file regardless of field
 * name convention; "file" mirrors the backend test harness's fixtures).
 */
export function addReference(
  workflowId: string,
  file: File,
  options: { label?: string; signal?: AbortSignal } = {},
): Promise<Reference> {
  const formData = new FormData();
  formData.set("file", file, file.name);
  if (options.label) formData.set("label", options.label);

  return apiUpload(`/workflows/${encodeURIComponent(workflowId)}/references`, {
    formData,
    schema: referenceSchema,
    signal: options.signal,
    timeoutMs: UPLOAD_TIMEOUT_MS,
  });
}

export function removeReference(referenceId: string): Promise<void> {
  return apiRequest(`/references/${encodeURIComponent(referenceId)}`, { method: "DELETE" });
}

/**
 * POST /references/:id/refine — Qwen edits this photo. The webhook replaces it
 * with the result; the returned job is what the panel watches.
 */
export function refineReference(referenceId: string, instruction: string): Promise<Job> {
  return apiRequest(`/references/${encodeURIComponent(referenceId)}/refine`, {
    method: "POST",
    body: { instruction },
    schema: jobSchema,
  });
}

/** The longest guidance the plan endpoint accepts (workflow.dtos.js PLAN_GUIDANCE_MAX_LENGTH). */
export const PLAN_GUIDANCE_MAX_LENGTH = 500;

/**
 * POST /workflows/:id/plan — (re)generates every slot instruction through the planner.
 * Guidance is the owner's steering for this one write, applied across every slot;
 * slots the user hand-edited are kept only with `preserveHandEdited` (generate-plan.js).
 */
export function generatePlan(
  workflowId: string,
  options: { guidance?: string; preserveHandEdited?: boolean } = {},
): Promise<Plan> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/plan`, {
    method: "POST",
    body: {
      ...(options.guidance ? { guidance: options.guidance } : {}),
      ...(options.preserveHandEdited ? { preserve_hand_edited: true } : {}),
    },
    schema: planSchema,
  });
}

/**
 * PATCH /workflows/:id/plan {recipe} — composes (or recomposes) a character plan from
 * the fixed shot mix at the LoRA's effort (update-plan-settings.js). The server ignores
 * `focus`, which only the retired wizard still sends. The response carries the planned
 * slots; nothing has asked the planner yet.
 */
export function updatePlanComposition(workflowId: string, recipe: { focus?: number }): Promise<Plan> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/plan`, {
    method: "PATCH",
    body: { recipe },
    schema: planSchema,
  });
}

/** PATCH /workflows/:id/plan {reset_tuned} — every hand-tuned slot back to the recipe. */
export function resetPlanTuned(workflowId: string): Promise<Plan> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/plan`, {
    method: "PATCH",
    body: { reset_tuned: true },
    schema: planSchema,
  });
}

/** PATCH one composed slot's attributes; its instruction is owed again (update-plan-slot.js). */
export function tunePlanSlot(
  workflowId: string,
  slotId: string,
  attributes: SlotAttributes,
): Promise<Plan> {
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/plan/slots/${encodeURIComponent(slotId)}`,
    { method: "PATCH", body: { attributes }, schema: planSchema },
  );
}

/** PATCH one composed slot back to the attributes it was created with. */
export function resetPlanSlot(workflowId: string, slotId: string): Promise<Plan> {
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/plan/slots/${encodeURIComponent(slotId)}`,
    { method: "PATCH", body: { reset: true }, schema: planSchema },
  );
}

/** DELETE one composed slot; the plan comes back renumbered (remove-plan-slot.js). */
export function removePlanSlot(workflowId: string, slotId: string): Promise<Plan> {
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/plan/slots/${encodeURIComponent(slotId)}`,
    { method: "DELETE", schema: planSchema },
  );
}

/** PATCH /workflows/:id/plan — configures what the *next* generate builds against;
 * it does not itself call Gemini (update-plan-settings.js). */
export function updatePlanSettings(
  workflowId: string,
  patch: { image_count?: number; axes?: PlanAxis[] },
): Promise<Plan> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/plan`, {
    method: "PATCH",
    body: patch,
    schema: planSchema,
  });
}

/** PATCH /workflows/:id/plan {planner_prompt} — this LoRA's own planner instructions; null
 * hands it back to its family's default (update-plan-settings.js). */
export function updatePlannerPrompt(workflowId: string, plannerPrompt: string | null): Promise<Plan> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/plan`, {
    method: "PATCH",
    body: { planner_prompt: plannerPrompt },
    schema: planSchema,
  });
}

/** PATCH one slot's instruction, which marks it hand-edited (update-plan-slot.js). */
export function updatePlanSlot(
  workflowId: string,
  slotId: string,
  instruction: string,
): Promise<Plan> {
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/plan/slots/${encodeURIComponent(slotId)}`,
    { method: "PATCH", body: { instruction }, schema: planSchema },
  );
}

/**
 * Overrules the planner's skip verdict for one slot. `true` drops it, `false` keeps it,
 * `null` hands it back to the planner. The decision survives later regenerates
 * (apps/lora-studio/api/.../planner.js `normalizePlannerResponse`).
 */
export function setPlanSlotSkipped(
  workflowId: string,
  slotId: string,
  skipped: boolean | null,
): Promise<Plan> {
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/plan/slots/${encodeURIComponent(slotId)}`,
    { method: "PATCH", body: { skipped }, schema: planSchema },
  );
}

/** Asks the planner to write one slot again — the escape hatch for a slot it never answered. */
export function regeneratePlanSlot(workflowId: string, slotId: string): Promise<Plan> {
  return apiRequest(
    `/workflows/${encodeURIComponent(workflowId)}/plan/slots/${encodeURIComponent(slotId)}/regenerate`,
    { method: "POST", schema: planSchema },
  );
}
