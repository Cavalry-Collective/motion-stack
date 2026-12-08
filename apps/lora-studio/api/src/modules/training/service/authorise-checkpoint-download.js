import { withCheckpointDownloadToken } from "../domain/checkpoints.js";

/**
 * The one place a Civitai download token is read and spliced onto a job input, for both
 * of the two endpoints that take a `base_checkpoint` (`lora-train`, `preview-render`) and
 * for both of the two ways a train job is submitted (first submit and requeue).
 *
 * It sits between building an input and sending it, deliberately: the input a caller
 * builds and persists as the job payload holds the catalog URL, and only the copy handed
 * to RunPod carries the credential. That is what keeps a stored job row free of a secret,
 * and it means a requeue re-reads Settings rather than replaying whatever token was
 * current months ago — a rotated token takes effect on the next submit with no migration.
 *
 * Shaped like ../../runpod/service/endpoint-ids.js: a small shared service resolving one
 * value out of the settings row, injected into the modules that need it rather than each
 * reaching for `settingsRepo` and the cipher itself.
 *
 * @param {{
 *   env: { CIVITAI_TOKEN?: string },
 *   settingsRepo: { find: () => Promise<{ tokensEncrypted: Record<string, object> } | null> },
 *   tokenCipher: { decrypt: (blob: object) => string },
 * }} deps
 */
export function makeAuthoriseCheckpointDownload({ env, settingsRepo, tokenCipher }) {
  /** Settings first, env as the bootstrap fallback — the precedence every adapter uses. */
  async function civitaiToken() {
    const settings = await settingsRepo.find();
    const blob = settings?.tokensEncrypted?.civitai;
    return blob ? tokenCipher.decrypt(blob) : (env.CIVITAI_TOKEN ?? null);
  }

  /**
   * @param {Record<string, unknown>} input The input as built and persisted.
   * @returns {Promise<Record<string, unknown>>} The copy to send, never the one to store.
   */
  return async function authoriseCheckpointDownload(input) {
    // Only a `url` checkpoint ever needs a token, and reading Settings costs a query — so
    // an `hf_repo` checkpoint (the common case) never pays for one.
    if (!input?.base_checkpoint?.url) return input;

    return withCheckpointDownloadToken(input, await civitaiToken());
  };
}
