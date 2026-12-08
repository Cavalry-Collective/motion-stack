import { badGateway } from "../../../shared/utils/errors.js";

/**
 * The RunPod API key, resolved the same way for every RunPod REST adapter — settings
 * row first (Settings can rotate the key without a redeploy), RUNPOD_API_KEY as the
 * bootstrap fallback, same precedence the Gemini adapter uses
 * (../../gemini/repo/rest-gemini.js). Shared by rest-runpod.js (Serverless jobs) and
 * rest-runpod-admin.js (endpoint capacity) so the two adapters never drift apart.
 *
 * @param {{
 *   env: { RUNPOD_API_KEY?: string },
 *   settingsRepo: { find: () => Promise<{ tokensEncrypted: Record<string, object> } | null> },
 *   tokenCipher: { decrypt: (blob: object) => string },
 * }} deps
 */
export function makeResolveRunpodApiKey({ env, settingsRepo, tokenCipher }) {
  return async function resolveRunpodApiKey() {
    const settings = await settingsRepo.find();
    const blob = settings?.tokensEncrypted?.runpod;
    const key = blob ? tokenCipher.decrypt(blob) : env.RUNPOD_API_KEY;
    if (!key) {
      throw badGateway(
        "RUNPOD_NOT_CONFIGURED",
        "No RunPod API key is configured (Settings, or RUNPOD_API_KEY).",
      );
    }
    return key;
  };
}
