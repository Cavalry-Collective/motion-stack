import { notFound } from "../../../shared/utils/errors.js";
import { promptForFamily } from "../../settings/domain/prompt-for-family.js";
import { defaultTestPrompt, newSettingPrompt } from "../../training/domain/train-job.js";
import { withRecommendedDefaults } from "../../settings/domain/recommended-defaults.js";
import { DEFAULT_PLANNER_PROMPT } from "../domain/planner.js";

/**
 * The full wizard state a workflow's detail view resumes from — there is no separate
 * "workflow detail" screen, the wizard itself is it
 * (specs/2026-07-26-lora-studio-master-plan.md "Domain model").
 */
export function makeGetWorkflow({
  workflowsRepo,
  referencesRepo,
  plansRepo,
  trainingTargetsRepo,
  datasetItemsRepo,
  runsRepo,
  publishesRepo,
  storagePort,
  settingsRepo,
}) {
  return async function getWorkflow(workflowId) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const [references, plan, targets, itemSummary, settings, runs, publishes, items] = await Promise.all([
      referencesRepo.listByWorkflow(workflowId),
      plansRepo.findByWorkflow(workflowId),
      trainingTargetsRepo.listByWorkflow(workflowId),
      datasetItemsRepo.summary(workflowId),
      settingsRepo.find(),
      runsRepo.listByWorkflow(workflowId),
      publishesRepo.listByWorkflow(workflowId),
      datasetItemsRepo.listByWorkflow(workflowId),
    ]);

    return {
      ...workflow,
      references: references.map((reference) => ({
        ...reference,
        url: storagePort.url(reference.pathname),
        // Null on a reference stored before thumbnails existed, or where the resize
        // failed — the References grid falls back to `url` (../service/add-reference.js).
        thumbnailUrl: reference.thumbnailPathname
          ? storagePort.url(reference.thumbnailPathname)
          : null,
      })),
      // The default sits beside the LoRA's own instructions, so the Advanced panel can
      // show what Reset to default goes back to.
      plan: plan && {
        ...plan,
        plannerPromptDefault:
          promptForFamily(withRecommendedDefaults(settings?.defaults), "planner_prompt", workflow.family ?? "sdxl") ??
          DEFAULT_PLANNER_PROMPT,
      },
      targets,
      itemSummary,
      // What the post-training test renders when the creator leaves its prompt empty.
      testPromptDefault: defaultTestPrompt({ items, triggerWord: workflow.triggerWord }),
      // The second prompt every test renders, in a setting the dataset never showed.
      testPromptNewSetting: newSettingPrompt({ type: workflow.type, triggerWord: workflow.triggerWord }),
      // The studio's stage rail marks Train and Publish done from these. A LoRA counts as
      // published once any site has its link.
      trained: runs.some((run) => run.status === "succeeded"),
      publishedOn: [
        ...new Set(
          publishes
            .filter((publish) => publish.status === "succeeded" && publish.remoteUrl)
            .map((publish) => publish.destination),
        ),
      ],
    };
  };
}
