import { JOB_ID_HEADER, JOB_SECRET_HEADER } from "../../../shared/utils/job-callbacks.js";
import {
  jobProgressSchema,
  listJobsQuerySchema,
  runpodWebhookBodySchema,
  runpodWebhookQuerySchema,
  uploadTokenRequestSchema,
} from "../dtos/job.dtos.js";

/**
 * The jobs module's Fastify plugin. Besides the wizard's job list it owns the three
 * callback routes RunPod and the workers call: each is gated by a per-job secret instead
 * of the session, and each is named in the session guard's allowlist
 * (shared/aspects/auth.js).
 */
export function jobsRoutes({
  listJobs,
  listJobsInFlight,
  terminateJob,
  rerunJob,
  dismissJob,
  handleRunpodWebhook,
  recordJobProgress,
  mintUploadToken,
}) {
  return async function routes(app) {
    app.get("/workflows/:id/jobs", async (request) =>
      listJobs(request.params.id, listJobsQuerySchema.parse(request.query)),
    );

    /** Every in-flight job across the app, plus undismissed failures — the topbar's menu. */
    app.get("/jobs", async () => listJobsInFlight());

    /** Stop one job without touching its siblings. */
    app.post("/jobs/:id/terminate", async (request) => terminateJob(request.params.id));

    /** Start a failed job's work again, through the service that creates its kind. */
    app.post("/jobs/:id/rerun", async (request) => rerunJob(request.params.id));

    /** Take a failure off the menu without starting it again. */
    app.post("/jobs/:id/dismiss", async (request) => dismissJob(request.params.id));

    app.post("/webhooks/runpod", async (request) => {
      const { job, secret } = runpodWebhookQuerySchema.parse(request.query);
      return handleRunpodWebhook({
        jobId: job,
        secret,
        body: runpodWebhookBodySchema.parse(request.body),
      });
    });

    app.post("/jobs/:id/progress", async (request) =>
      recordJobProgress(
        request.params.id,
        request.headers[JOB_SECRET_HEADER],
        jobProgressSchema.parse(request.body),
      ),
    );

    // The reply shape here is @vercel/blob's, not this app's: the caller is the client
    // upload protocol reimplemented in apps/lora-studio/workers/common/lorastudio_common/blob.py, which
    // reads `clientToken` and nothing else.
    app.post("/blob/token", async (request) => {
      const { payload } = uploadTokenRequestSchema.parse(request.body);
      const clientToken = await mintUploadToken({
        jobId: request.headers[JOB_ID_HEADER],
        secret: request.headers[JOB_SECRET_HEADER],
        pathname: payload.pathname,
        multipart: payload.multipart,
      });
      return { clientToken };
    });
  };
}
