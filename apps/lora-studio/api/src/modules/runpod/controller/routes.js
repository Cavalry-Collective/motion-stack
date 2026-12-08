import { z } from "zod";

import { notFound } from "../../../shared/utils/errors.js";
import { isTestMode } from "../../../shared/utils/runtime-mode.js";

/**
 * The HTTP half of the test-mode RunPod stub (../repo/stub-runpod.js `completeAsWorker`).
 *
 * In-process suites reach the stub through the container's cradle; an out-of-process
 * caller — the frontend's Playwright e2e run (apps/lora-studio/web/e2e/) — cannot, and there is
 * no worker locally to write the output files either. This route is the seam: it plays
 * the worker (writing the output through the storage port, exactly as the stub does for
 * `node --test`) and hands back the body RunPod would POST. Delivering that body to
 * `POST /webhooks/runpod` stays the caller's job, so the wizard's real asynchrony is
 * still exercised over the wire rather than short-circuited here
 * (add-ons/test-mode/README.md "Stub the side effect, don't skip the flow").
 *
 * **Fails closed:** outside test mode the plugin registers no route at all, so the path
 * 404s like any unknown URL (add-ons/test-mode/README.md "Every test-only affordance is
 * gated on the mode and fails closed"). Inside test mode it still sits behind the session
 * guard like every other /internal/v1 route.
 */
export function runpodTestRoutes({ env, jobsRepo, runpodPort }) {
  const bodySchema = z.object({ outcome: z.enum(["succeeded", "failed"]).default("succeeded") });

  return async function routes(app) {
    if (!isTestMode(env)) return;

    app.post("/test/jobs/:id/worker-output", async (request) => {
      const { outcome } = bodySchema.parse(request.body ?? {});
      const job = await jobsRepo.findById(request.params.id);
      if (!job?.runpodRequestId) throw notFound("JOB_NOT_FOUND", "That job was not found.");

      return outcome === "failed"
        ? runpodPort.failAsWorker(job.runpodRequestId)
        : runpodPort.completeAsWorker(job.runpodRequestId);
    });

    // The per-job callback secrets, which the jobs list deliberately does not return
    // (../../jobs/service/list-jobs.js). An out-of-process caller playing RunPod and the
    // worker has to present them, and has no other way to learn them; in-process suites
    // read the job row through the cradle instead.
    app.get("/test/jobs/:id/callback-secrets", async (request) => {
      const job = await jobsRepo.findById(request.params.id);
      if (!job) throw notFound("JOB_NOT_FOUND", "That job was not found.");

      return { webhookSecret: job.webhookSecret, progressSecret: job.progressSecret };
    });
  };
}
