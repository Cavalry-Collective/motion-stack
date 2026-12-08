import { badRequest, notFound } from "../../../shared/utils/errors.js";
import { destinationUrlProblem } from "../domain/listing.js";

/**
 * PUT /workflows/:id/publishes/:destination — the creator pasted the link to the model
 * they published by hand (specs/010-redesign FR-022, FR-023, research R3). A link from
 * another site is refused with the reason and records nothing. The reason's code rides in
 * `details` on the link field, so the screen can show it in the creator's language.
 */
export function makeRecordPublish({ workflowsRepo, publishesRepo, withTransaction }) {
  return async function recordPublish(workflowId, destination, { remote_url: remoteUrl, listing }) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");
    const problem = destinationUrlProblem(destination, remoteUrl);
    if (problem) throw badRequest("VALIDATION_FAILED", problem.message, [{ field: "remote_url", message: problem.code }]);

    return withTransaction(async (client) => {
      const row =
        (await publishesRepo.findLatestByDestination(workflowId, destination, client)) ??
        (await publishesRepo.insert({ workflowId, destination, listing: listing ?? {} }, client));
      return publishesRepo.setOutcome(row.id, { status: "succeeded", remoteUrl, error: null }, client);
    });
  };
}
