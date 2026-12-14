/** A LoRA starts at the effort the deployment sets (env.js DEFAULT_DATASET_SIZE) unless the creator picks one. */
export function makeCreateWorkflow({ workflowsRepo, env }) {
  return async function createWorkflow({
    name,
    trigger_word: triggerWord,
    type,
    family = null,
    description,
    effort,
  }) {
    return workflowsRepo.insert({ name, triggerWord, type, family, description, effort: effort ?? env.DEFAULT_DATASET_SIZE });
  };
}
