import { z } from "zod";

import { paginationQuerySchema } from "../../../shared/utils/pagination.js";
import { GENERATE_CLIENT_TOKEN_EVENT } from "../../storage/domain/upload-token-port.js";
import { JOB_STATUSES } from "../domain/job.js";

export const listJobsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(JOB_STATUSES).optional(),
});

export const runpodWebhookQuerySchema = z.object({
  job: z.string().uuid(),
  secret: z.string().min(1),
});

// RunPod's own envelope (https://docs.runpod.io/serverless/endpoints/operation-reference):
// the worker's return value under `output`, plus RunPod's status and timing fields. It is
// an external payload, so only what we read is described and the rest passes through
// rather than being rejected (apps/lora-studio/api/CLAUDE.md "Integrations").
export const runpodWebhookBodySchema = z
  .object({
    id: z.string().optional(),
    status: z.string().min(1),
    output: z.any().optional(),
    error: z.any().optional(),
    // The worker that ran the job, recorded for Settings → Workers. Malformed is dropped,
    // never a reason to refuse the result.
    workerId: z.string().min(1).optional().catch(undefined),
  })
  .passthrough();

// apps/lora-studio/workers/common/lorastudio_common/progress.py posts exactly this.
export const jobProgressSchema = z
  .object({
    job_id: z.string().nullable().optional(),
    phase: z.string().min(1),
    step: z.number().int().nullable().optional(),
    total: z.number().int().nullable().optional(),
    metrics: z.record(z.string(), z.any()).optional(),
  })
  .passthrough();

// The @vercel/blob client-upload event, as reproduced by
// apps/lora-studio/workers/common/lorastudio_common/blob.py `_token_for`.
export const uploadTokenRequestSchema = z.object({
  type: z.literal(GENERATE_CLIENT_TOKEN_EVENT),
  payload: z.object({
    // The store's own pathname ceiling, mirrored by blob.py's MAX_PATHNAME_LENGTH.
    pathname: z.string().min(1).max(950),
    clientPayload: z.string().nullable().optional(),
    multipart: z.boolean().default(false),
  }),
});
