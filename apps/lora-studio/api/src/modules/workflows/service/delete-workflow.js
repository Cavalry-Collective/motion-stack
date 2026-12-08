import { notFound } from "../../../shared/utils/errors.js";
import { workflowFolder } from "../../storage/domain/storage-port.js";

/** Cascade delete (the FKs do it — apps/lora-studio/db/migrations/*_create_workflow_core.cjs), after
 * cancelling pending jobs so nothing keeps writing for a row about to disappear.
 *
 * The stored files go before the row. If storage fails, the workflow is still there and
 * the delete can be retried; deleting the row first would lose the only record of which
 * folder to clean. */
export function makeDeleteWorkflow({ workflowsRepo, terminateJobs, storagePort }) {
  return async function deleteWorkflow(workflowId) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    await terminateJobs(workflowId);
    await storagePort.removeFolder(workflowFolder(workflowId));
    await workflowsRepo.remove(workflowId);
  };
}
