import { DEFAULT_PLANNER_PROVIDER } from "../domain/gemini-port.js";

/**
 * Routes every port call to Grok or Gemini according to `defaults.planner_provider`,
 * read per call rather than at boot.
 *
 * Two things forced this. The composition root used to pick by `XAI_API_KEY`, so an xAI
 * key saved in Advanced configuration could never be reached — the boot-time read had
 * already chosen Gemini. And switching provider meant editing a deployment's environment
 * and redeploying, where the point of the setting is that an operator can move off a
 * provider that is refusing their prompts without waiting for a release.
 *
 * The per-call `settingsRepo.find()` is the same read both adapters already make to
 * resolve their key and model, so this adds no round trip they were not making anyway.
 *
 * Whichever adapter is chosen raises its own `*_NOT_CONFIGURED` badGateway when it has no
 * key. That is deliberate: silently falling through to the other provider would answer a
 * prompt with a model the operator did not choose, and a caption written by an unexpected
 * model is worse than a clear failure.
 *
 * @param {{ settingsRepo, grok: { generateJson: Function }, gemini: { generateJson: Function } }} deps
 */
export function makeProviderRouter({ settingsRepo, grok, gemini }) {
  return {
    async generateJson(prompt, schema, options) {
      const settings = await settingsRepo.find();
      const provider = settings?.defaults?.planner_provider ?? DEFAULT_PLANNER_PROVIDER;
      const adapter = provider === "gemini" ? gemini : grok;
      return adapter.generateJson(prompt, schema, options);
    },
  };
}
