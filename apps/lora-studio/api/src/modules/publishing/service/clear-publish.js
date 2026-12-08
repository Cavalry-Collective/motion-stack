import { notFound } from "../../../shared/utils/errors.js";

/** DELETE /workflows/:id/publishes/:destination — the recorded link was wrong; forget it. */
export function makeClearPublish({ workflowsRepo, publishesRepo }) {
  return async function clearPublish(workflowId, destination) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");
    const row = await publishesRepo.findLatestByDestination(workflowId, destination);
    if (!row) throw notFound("PUBLISH_NOT_FOUND", `This LoRA has no ${destination} link to clear.`);
    return publishesRepo.setOutcome(row.id, { status: "pending", remoteUrl: null, error: null });
  };
}
