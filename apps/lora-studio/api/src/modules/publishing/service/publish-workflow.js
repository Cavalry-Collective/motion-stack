import { badRequest, notFound } from "../../../shared/utils/errors.js";
import { randomSecret } from "../../../shared/utils/secrets.js";
import { finalFile } from "../../training/domain/train-job.js";
import { PublishUnsupportedError } from "../domain/publisher-port.js";

/**
 * POST /workflows/:id/publish — one `publish` job per destination
 * (specs/002-wrapper-api/spec.md "Deliver").
 *
 * Unlike train/preview these jobs run **in-process**, to completion, inside the request:
 * a publish is an HTTP call to a model site, not GPU work, so there is no RunPod request
 * id and no webhook to wait for (the same shape as the backend-executed caption job,
 * ../../dataset/service/run-captions-job.js).
 *
 * One destination failing never stops the others: each gets its own job row, its own
 * publish row, and its own recorded outcome.
 */
export function makePublishWorkflow({
  workflowsRepo,
  trainingTargetsRepo,
  runsRepo,
  publishesRepo,
  jobsRepo,
  publisherPorts,
  storagePort,
}) {
  return async function publishWorkflow(workflowId, { destinations, listing, nsfw }) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const targets = await trainingTargetsRepo.listByWorkflow(workflowId);
    const files = [];
    for (const target of targets) {
      const run = await runsRepo.findLatestSucceededByTarget(target.id);
      const file = finalFile(run?.files);
      if (!file?.pathname) continue;
      files.push({
        outputName: target.outputName,
        family: target.family,
        checkpointDisplay: target.checkpointDisplay ?? target.checkpointId,
        epoch: file.epoch ?? null,
        url: storagePort.url(file.pathname, { signed: true }),
      });
    }

    if (files.length === 0) {
      throw badRequest(
        "NOTHING_TO_PUBLISH",
        "No target has a finished training run yet — there is no .safetensors to publish.",
      );
    }

    const results = [];
    for (const destination of destinations) {
      const publisher = publisherPorts[destination];
      if (!publisher) {
        throw badRequest("DESTINATION_UNKNOWN", `No publisher is wired for "${destination}".`);
      }

      const record = await publishesRepo.insert({ workflowId, destination, listing });
      const job = await jobsRepo.insert({
        type: "publish",
        workflowId,
        subjectId: record.id,
        payload: { destination, nsfw, files: files.map((file) => file.outputName) },
        webhookSecret: randomSecret(),
        progressSecret: randomSecret(),
      });
      await jobsRepo.update(job.id, { status: "running" });

      try {
        const { remoteUrl, detail } = await publisher.publish({ listing, nsfw, files, samples: [] });
        await jobsRepo.update(job.id, { status: "succeeded", result: { remoteUrl, detail: detail ?? null } });
        results.push(await publishesRepo.update(record.id, { status: "succeeded", remoteUrl }));
      } catch (cause) {
        // A destination with no write API is a *permanent* failure with a documented
        // reason, not an error to retry (apps/lora-studio/api/CLAUDE.md "Failure handling").
        const message =
          cause instanceof PublishUnsupportedError ? cause.toDetail() : `publish_failed: ${cause.message}`;
        await jobsRepo.update(job.id, { status: "failed", error: message });
        results.push(await publishesRepo.update(record.id, { status: "failed", error: message }));
      }
    }

    return { data: results };
  };
}
