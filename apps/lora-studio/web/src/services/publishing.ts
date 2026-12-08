import { z } from "zod";

import { toBrowserFileUrl } from "./file-url";
import { WRITE_TIMEOUT_MS, apiRequest } from "./http";
import { FAMILIES } from "./training";

/**
 * Mirrors the backend's publishing route group (apps/lora-studio/api/src/modules/publishing)
 * — the Deliver screen's whole API surface: deliverables (read-only), the Gemini
 * listing draft, and publish itself.
 */

export const DESTINATIONS = ["civitai", "tensorart"] as const;

export type Destination = (typeof DESTINATIONS)[number];

/**
 * The Deliver screen's editable listing (publishing.dtos.js `listingSchema`) — what
 * `POST /listing` drafts and `POST /publish` sends back, verbatim, once a human has
 * edited it. Never persisted server-side between the two calls.
 */
const listingSchema = z.object({
  name: z.string(),
  description: z.string(),
  tags: z.array(z.string()),
  recommended: z.object({
    weight_range: z.string(),
    steps: z.number(),
    cfg: z.number(),
    sampler: z.string(),
  }),
  example_prompts: z.array(z.string()),
  trigger_word: z.string().nullable().optional(),
});

export type Listing = z.infer<typeof listingSchema>;

const storedListingKey = (workflowId: string) => `lora-studio.listing.${workflowId}`;

/**
 * The server keeps no listing until a link is saved, so the drafted and edited listing
 * stays in this browser per LoRA. A reload or a trip to Settings then keeps the edits.
 */
export function readStoredListing(workflowId: string): Listing | null {
  const stored = localStorage.getItem(storedListingKey(workflowId));
  if (!stored) return null;
  try {
    const parsed = listingSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Stores the listing, or forgets it when given null. */
export function storeListing(workflowId: string, listing: Listing | null) {
  if (listing) localStorage.setItem(storedListingKey(workflowId), JSON.stringify(listing));
  else localStorage.removeItem(storedListingKey(workflowId));
}

/** A hand-off step the creator has done: 1 download, 2 copy the listing, 3 open the site. */
export type HandoffStep = 1 | 2 | 3;

const handoffStepsKey = (workflowId: string, destination: Destination) => `lora-studio.handoff-steps.${workflowId}.${destination}`;

/**
 * The hand-off steps already done for one LoRA and site. Kept for the browser session,
 * so a trip to the site's upload page and back keeps the ticks.
 */
export function readHandoffSteps(workflowId: string, destination: Destination): HandoffStep[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(handoffStepsKey(workflowId, destination)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((step): step is HandoffStep => step === 1 || step === 2 || step === 3) : [];
  } catch {
    return [];
  }
}

export function storeHandoffSteps(workflowId: string, destination: Destination, steps: readonly HandoffStep[]) {
  sessionStorage.setItem(handoffStepsKey(workflowId, destination), JSON.stringify(steps));
}

/** POST /workflows/:id/listing — Gemini drafts a fresh listing every call; nothing
 * is stored, so "Regenerate" is just calling this again (draft-listing.js). */
export function draftListing(workflowId: string): Promise<Listing> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/listing`, {
    method: "POST",
    schema: listingSchema,
  });
}

const fileSchema = z.object({
  pathname: z.string(),
  epoch: z.number().nullable().optional(),
  final: z.boolean().optional(),
  url: z.string().transform(toBrowserFileUrl),
});

export type DeliverableFile = z.infer<typeof fileSchema>;

const sampleSchema = z.object({ pathname: z.string(), url: z.string().transform(toBrowserFileUrl) });

export type DeliverableSample = z.infer<typeof sampleSchema>;

const deliverableTargetSchema = z.object({
  targetId: z.string(),
  family: z.enum(FAMILIES),
  checkpointId: z.string(),
  checkpointDisplay: z.string().nullable(),
  outputName: z.string().nullable(),
  params: z.record(z.string(), z.unknown()),
  runId: z.string().nullable(),
  runNumber: z.number().int().nullable(),
  final: fileSchema.nullable(),
  intermediates: z.array(fileSchema),
  samples: z.array(sampleSchema),
  metrics: z.record(z.string(), z.unknown()).nullable(),
  promptSnippet: z.string(),
});

export type DeliverableTarget = z.infer<typeof deliverableTargetSchema>;

const gpuSpendSchema = z.object({
  usd: z.number().nullable(),
  seconds: z.number(),
  measuredRuns: z.number().int(),
  unmeasuredRuns: z.number().int(),
});

export type GpuSpend = z.infer<typeof gpuSpendSchema>;

export const PUBLISH_STATUSES = ["pending", "succeeded", "failed"] as const;

export type PublishStatus = (typeof PUBLISH_STATUSES)[number];

const publishSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  destination: z.enum(DESTINATIONS),
  listing: z.unknown(),
  status: z.enum(PUBLISH_STATUSES),
  remoteUrl: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Publish = z.infer<typeof publishSchema>;

const deliverablesSchema = z.object({
  workflowId: z.string(),
  triggerWord: z.string().nullable(),
  targets: z.array(deliverableTargetSchema),
  gpuSpend: gpuSpendSchema,
  publishes: z.array(publishSchema),
});

export type Deliverables = z.infer<typeof deliverablesSchema>;

export function getDeliverables(
  workflowId: string,
  options: { signal?: AbortSignal } = {},
): Promise<Deliverables> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/deliverables`, {
    schema: deliverablesSchema,
    signal: options.signal,
  });
}

const publishResponseSchema = z.object({ data: z.array(publishSchema) });

/**
 * POST /workflows/:id/publish — one job per destination, in-process (publish-workflow.js).
 * **Both real adapters answer `PUBLISH_UNSUPPORTED`** — Civitai and tensor.art
 * document no write API — so a result's own `status`/`error` decide what the Deliver
 * screen renders per destination, never the call's own success (the call itself
 * still resolves 201 even when every destination failed; only test-mode's stub
 * publisher actually succeeds — apps/lora-studio/api/src/modules/publishing/repo/{civitai,tensorart}.publisher.js,
 * stub.publisher.js).
 */
export function publishWorkflow(
  workflowId: string,
  body: { destinations: Destination[]; listing: Listing; nsfw: boolean },
): Promise<Publish[]> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/publish`, {
    method: "POST",
    body,
    schema: publishResponseSchema,
  }).then((response) => response.data);
}

/**
 * Each site's upload page (civitai.publisher.js / tensorart.publisher.js). Neither site
 * has an upload API (specs/010-redesign research R3), so the studio hands off to these.
 */
export const DESTINATION_UPLOAD_URLS: Record<Destination, string> = {
  civitai: "https://civitai.com/models/create",
  tensorart: "https://tensor.art/models",
};

/**
 * PUT /workflows/:id/publishes/:destination — the creator pasted the link to the model
 * they published (record-publish.js). A link from another site is a 400 whose message
 * says why, and nothing is recorded.
 */
export function recordPublish(
  workflowId: string,
  destination: Destination,
  remoteUrl: string,
  listing?: Listing,
): Promise<Publish> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/publishes/${destination}`, {
    method: "PUT",
    body: { remote_url: remoteUrl, ...(listing ? { listing } : {}) },
    schema: publishSchema,
    timeoutMs: WRITE_TIMEOUT_MS,
  });
}

/** DELETE /workflows/:id/publishes/:destination — forgets a recorded link (clear-publish.js). */
export function clearPublish(workflowId: string, destination: Destination): Promise<Publish> {
  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/publishes/${destination}`, {
    method: "DELETE",
    schema: publishSchema,
  });
}
