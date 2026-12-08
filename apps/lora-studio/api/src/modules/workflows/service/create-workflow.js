export function makeCreateWorkflow({ workflowsRepo }) {
  return async function createWorkflow({
    name,
    trigger_word: triggerWord,
    type,
    family = null,
    description,
  }) {
    return workflowsRepo.insert({ name, triggerWord, type, family, description });
  };
}
