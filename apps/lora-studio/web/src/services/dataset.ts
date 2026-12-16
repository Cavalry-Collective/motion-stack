import { z } from "zod";

import { toBrowserFileUrl } from "./file-url";
import { WRITE_TIMEOUT_MS, apiRequest, apiUpload } from "./http";

/**
 * Mirrors the backend's dataset route group — the Review, Upload and Captions
 * screens' whole API surface (apps/lora-studio/api/src/modules/dataset/controller/routes.js).
 */

/** Mirrors qwen-edit-job.js EDIT_MODELS — every worker alias the API accepts. */
export const EDIT_MODELS = [
  "qwen-image-edit-2511-fp8",
  "qwen-image-edit-2511-int8",
  "qwen-image-edit-2511-nf4",
  "qwen-image-edit-2511",
  "qwen-image-edit-2511-int8-lightning-8step",
  "qwen-image-edit-2511-int8-lightning-4step",
  "flux-kontext-dev-int8",
  "flux-kontext-dev-nf4",
  "flux-krea-dev-nf4",
] as const;

export type EditModel = (typeof EDIT_MODELS)[number];

/** The recommended model (settings/domain/recommended-defaults.js `edit_model`). */
export const RECOMMENDED_EDIT_MODEL: EditModel = "qwen-image-edit-2511-int8-lightning-8step";

/** Pre-2511 Settings aliases → current names (mirrors backend LEGACY_EDIT_MODELS). */
const LEGACY_EDIT_MODELS: Record<string, EditModel> = {
  "qwen-image-edit-2509-fp8": "qwen-image-edit-2511-fp8",
  "qwen-image-edit-2509": "qwen-image-edit-2511",
};

export function isEditModel(value: string): value is EditModel {
  return (EDIT_MODELS as readonly string[]).includes(value);
}

/**
 * Normalize a stored edit_model for the Settings dropdown / job payload. A legacy alias
 * maps onto its successor; an alias this list does not know is kept as it is, so the
 * dropdown can show what is really stored instead of quietly naming another model.
 */
export function resolveEditModel(value: unknown): string {
  if (typeof value !== "string" || value === "") return RECOMMENDED_EDIT_MODEL;
  return LEGACY_EDIT_MODELS[value] ?? value;
}

/** The Gemini models the planner and the captioner run on (gemini-port.js). */
/** Models offered in Settings → Connections. Keep in step with what the API key can call. */
export const GEMINI_MODELS = [
  "gemini-pro-latest",
  "gemini-3.1-pro-preview",
  "gemini-3.5-flash",
  "gemini-3.6-flash",
  "gemini-2.5-flash",
  "gemini-2.5-pro",
] as const;

export const ITEM_STATUSES = ["pending", "generating", "generated", "failed"] as const;

export type ItemStatus = (typeof ITEM_STATUSES)[number];

/**
 * The current version's browser URL. Only the two read paths that resolve it
 * (list-items.js, upload-items.js) send this field at all — every mutation answers
 * with the plain repo row — so it is optional here and absent reads as "no render
 * yet" rather than a parse failure.
 */
const itemUrlField = z
  .union([z.string(), z.null()])
  .optional()
  .transform((url) => (url ? toBrowserFileUrl(url) : null));

const fidelitySchema = z.union([
  z.object({
    pass: z.boolean(),
    scores: z.record(z.string(), z.number()),
    reasons: z.array(z.string()).default([]),
  }),
  z.object({ error: z.string() }),
]);

export type Fidelity = z.infer<typeof fidelitySchema>;

/** Mirrors dataset-items.repo.js `toItem`, plus the current version's browser URL. */
const datasetItemSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  slotId: z.string().nullable(),
  label: z.string().nullable(),
  instruction: z.string().nullable(),
  caption: z.string().nullable(),
  tags: z.array(z.string()),
  sourceReferenceId: z.string().nullable(),
  status: z.enum(ITEM_STATUSES),
  error: z.string().nullable(),
  currentVersionId: z.string().nullable(),
  captionEdited: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  url: itemUrlField,
  // A smaller derivative of `url` for fast grid loads (list-items.js
  // `withCurrentVersionUrl`) — null until the best-effort resize lands, or forever on a
  // resize failure, so every caller falls back to `url`.
  thumbnailUrl: itemUrlField,
  // The likeness check's verdict on the current version (dataset/domain/fidelity.js):
  // scores per criterion, or the judge's error, or null where it never ran. Only the
  // list read sends it, and a shape this screen does not know reads as not checked.
  fidelity: fidelitySchema.nullable().optional().catch(undefined),
});

export type DatasetItem = z.infer<typeof datasetItemSchema>;

const itemListSchema = z.object({
  data: z.array(datasetItemSchema),
  page: z.number().int(),
  recordsPerPage: z.number().int(),
  totalRecords: z.number().int(),
});

export type DatasetItemList = z.infer<typeof itemListSchema>;

/**
 * The backend paginates in memory and caps a page at 200 — the same ceiling a
 * dataset itself has, so asking for
 * the maximum means the grid always shows the whole dataset in one request.
 */
const MAX_RECORDS_PER_PAGE = 200;

export function listItems(
  workflowId: string,
  options: { status?: ItemStatus; signal?: AbortSignal } = {},
): Promise<DatasetItemList> {
  const query = new URLSearchParams({ recordsPerPage: String(MAX_RECORDS_PER_PAGE) });
  if (options.status) query.set("status", options.status);

  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/items?${query}`, {
    schema: itemListSchema,
    signal: options.signal,
  });
}

/**
 * PATCH /items/:id — the only thing a human edits directly on an item. Either field
 * marks it `captionEdited`, which is what protects it from the next caption job
 * (update-item.js).
 */
export function updateItem(
  itemId: string,
  patch: { caption?: string | null; tags?: string[] },
): Promise<DatasetItem> {
  return apiRequest(`/items/${encodeURIComponent(itemId)}`, {
    method: "PATCH",
    body: patch,
    schema: datasetItemSchema,
    timeoutMs: WRITE_TIMEOUT_MS,
  });
}

export function deleteItem(itemId: string): Promise<void> {
  return apiRequest(`/items/${encodeURIComponent(itemId)}`, { method: "DELETE" });
}

/** Mirrors item-versions.repo.js `toVersion`, plus the URL and the current marker. */
const itemVersionSchema = z.object({
  id: z.string(),
  itemId: z.string(),
  pathname: z.string(),
  // bigint arrives as a string from pg; seeds are identifiers, not arithmetic.
  seed: z.union([z.string(), z.number()]).nullable(),
  createdAt: z.string(),
  current: z.boolean(),
  url: z.string().transform(toBrowserFileUrl),
});

export type ItemVersion = z.infer<typeof itemVersionSchema>;

const versionListSchema = z.object({
  data: z.array(itemVersionSchema),
  page: z.number().int(),
  recordsPerPage: z.number().int(),
  totalRecords: z.number().int(),
});

/** Newest first — the order the drawer's history reads in (list-versions.js). */
export function listVersions(
  itemId: string,
  options: { signal?: AbortSignal } = {},
): Promise<ItemVersion[]> {
  return apiRequest(`/items/${encodeURIComponent(itemId)}/versions`, {
    schema: versionListSchema,
    signal: options.signal,
  }).then((list) => list.data);
}

export function revertItem(itemId: string, versionId: string): Promise<DatasetItem> {
  return apiRequest(`/items/${encodeURIComponent(itemId)}/revert`, {
    method: "POST",
    body: { version_id: versionId },
    schema: datasetItemSchema,
  });
}

/**
 * The advanced half of a regenerate, field for field with the worker contract the
 * backend restates (dataset.dtos.js `advancedEditSchema`). Every key is optional —
 * an omitted one falls back to the settings default.
 */
export type RegenerateAdvanced = Partial<{
  negative: string;
  width: number;
  height: number;
  cfg: number;
  steps: number;
  seed: number;
  model: string;
}>;

export function regenerateItem(
  itemId: string,
  body: { instruction?: string; refinement?: string; advanced?: RegenerateAdvanced } = {},
): Promise<DatasetItem> {
  // The backend's own submit to RunPod gives up after 15 s, so an answer that has
  // not come by the write deadline is not coming; a retry cannot double-submit.
  return apiRequest(`/items/${encodeURIComponent(itemId)}/regenerate`, {
    method: "POST",
    body,
    schema: datasetItemSchema,
    timeoutMs: WRITE_TIMEOUT_MS,
  });
}

const itemsResponseSchema = z.object({ data: z.array(datasetItemSchema) });

/** POST /workflows/:id/expand — turns the approved plan into one item + job per slot. */
export function expandWorkflow(workflowId: string): Promise<DatasetItem[]> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/expand`, {
    method: "POST",
    schema: itemsResponseSchema,
  }).then((response) => response.data);
}

/**
 * The per-file byte cap the uploads route enforces
 * (apps/lora-studio/api/src/modules/dataset/domain/uploads.js `MAX_UPLOAD_BYTES`). Mirrored here
 * so the screen can name the offending file before spending the upload, not so it can
 * replace the server's check.
 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_UPLOAD_MEGABYTES = MAX_UPLOAD_BYTES / (1024 * 1024);

/**
 * POST /workflows/:id/uploads — upload-mode's dataset source. Multipart, and the
 * route reads every attached part, so a batch can travel in one request; the Upload
 * screen still sends them one at a time so a tile can settle as its own file lands.
 */
export function uploadItems(
  workflowId: string,
  files: File[],
  options: { signal?: AbortSignal } = {},
): Promise<DatasetItem[]> {
  const formData = new FormData();
  for (const file of files) formData.append("files", file, file.name);

  return apiUpload(`/workflows/${encodeURIComponent(workflowId)}/uploads`, {
    formData,
    schema: itemsResponseSchema,
    signal: options.signal,
  }).then((response) => response.data);
}

export const CAPTION_STYLES = ["natural_language", "danbooru", "trigger_only"] as const;

export type CaptionStyle = (typeof CAPTION_STYLES)[number];

export const CAPTION_SCOPES = ["all", "missing"] as const;

export type CaptionScope = (typeof CAPTION_SCOPES)[number];

/**
 * The caption job's row as the backend leaves it. It runs to completion inside the
 * request (run-captions-job.js), so this resolves already finished — the screen
 * polls GET /workflows/:id/jobs meanwhile to draw the bar.
 */
const captionJobSchema = z.object({
  id: z.string(),
  status: z.string(),
  progress: z
    .object({
      completed: z.number().int(),
      total: z.number().int(),
      errors: z.array(z.object({ itemId: z.string(), message: z.string() })).default([]),
    })
    .nullable(),
  error: z.string().nullable(),
});

export type CaptionJob = z.infer<typeof captionJobSchema>;

/**
 * How long a caption request may take before the screen stops waiting on it. The job
 * runs inside the request, five images per captioner call (run-captions-job.js
 * CHUNK_SIZE), so a healthy run over a full dataset takes tens of seconds; a request
 * still open after this is treated as stalled. The job row keeps reporting progress,
 * and "missing" scope means a later run only asks for what is still uncaptioned.
 */
export const CAPTIONS_TIMEOUT_MS = 60_000;

export function runCaptions(
  workflowId: string,
  body: { style: CaptionStyle; scope: CaptionScope; overwrite_edited: boolean },
): Promise<CaptionJob> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/captions`, {
    method: "POST",
    body,
    schema: captionJobSchema,
    timeoutMs: CAPTIONS_TIMEOUT_MS,
  });
}
