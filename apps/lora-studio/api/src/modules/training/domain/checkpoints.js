// Checkpoint rules — pure, no I/O (apps/lora-studio/api/CLAUDE.md "Domain"). The catalogue itself
// lives in each instance's database and is edited in Settings → Checkpoints
// (specs/014-checkpoint-catalogue). A target stores the id it picked plus the display name
// it was shown, so a later catalogue edit never rewrites history on an existing target.
//
// `baseCheckpointOf` builds what the worker receives verbatim as `base_checkpoint`
// (apps/lora-studio/workers/CONTRACTS.md "`lora-train` → Input"): `{id, hf_repo}` for anything the worker
// can resolve on Hugging Face, `{id, url}` for a checkpoint that only exists behind a
// direct download. The worker prefers `hf_repo` and pays a multi-GB download per cold
// worker for `url` (apps/lora-studio/workers/lora-train/handler.py `_resolve_checkpoint`).

/**
 * The families a checkpoint can belong to. Declared here rather than read off the
 * catalogue, because both GPU workers validate against this exact list
 * (apps/lora-studio/workers/common/tests/test_family_drift.py parses this line).
 */
export const CHECKPOINT_FAMILIES = ["sdxl", "flux", "krea"];

/** A slug: stored on target rows and sent to the worker, so it stays short and plain. */
export const CHECKPOINT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * @typedef {Object} Checkpoint
 * @property {string} id Stable catalogue key, stored on the target row.
 * @property {string} display Human label, stored alongside the id.
 * @property {"sdxl" | "flux" | "krea"} family LoRAs are architecture-locked, so this decides both
 *   the trainer config and which previews the LoRA can ever be rendered on.
 * @property {string | null} hfRepo A diffusers-format Hugging Face repo.
 * @property {string | null} downloadUrl A direct https download, when there is no repo.
 * @property {string | null} pageUrl Where a creator can read about the checkpoint.
 * @property {string | null} note Anything an operator needs to know before selecting it.
 * @property {boolean} base What a new target of this family starts from. At most one per family.
 */

/**
 * The checkpoint catalogue port, implemented by ../repo/checkpoints.repo.js. Every method
 * takes an optional transaction client last.
 *
 * @typedef {Object} CheckpointsRepo
 * @property {() => Promise<Checkpoint[]>} list
 * @property {(id: string) => Promise<Checkpoint | null>} findById
 * @property {(family: string) => Promise<Checkpoint | null>} findBase
 * @property {(checkpoint: Omit<Checkpoint, 'createdAt' | 'updatedAt'>, client?: unknown) => Promise<Checkpoint>} insert
 *   Throws CHECKPOINT_EXISTS when the id is taken.
 * @property {(id: string, fields: Omit<Checkpoint, 'id'>, client?: unknown) => Promise<Checkpoint | null>} update
 * @property {(family: string, client?: unknown) => Promise<void>} clearBase
 * @property {(id: string, client?: unknown) => Promise<void>} remove
 */

/**
 * A checkpoint is fetched from exactly one place, and a direct download must be https so
 * the worker never fetches a model, or a token appended to its URL, in the clear.
 *
 * @param {{ hfRepo: string | null, downloadUrl: string | null }} checkpoint
 * @returns {{ field: string, message: string } | null}
 */
export function checkpointSourceProblem({ hfRepo, downloadUrl }) {
  if (hfRepo && downloadUrl) {
    return { field: "download_url", message: "Give either a Hugging Face repo or a download URL, not both." };
  }
  if (!hfRepo && !downloadUrl) {
    return { field: "hf_repo", message: "Give a Hugging Face repo or a download URL." };
  }
  if (downloadUrl && !/^https:\/\//.test(downloadUrl)) {
    return { field: "download_url", message: "The download URL must start with https://." };
  }
  return null;
}

/**
 * The worker's `base_checkpoint` for a catalogue entry.
 *
 * @param {Checkpoint} checkpoint
 * @returns {{ id: string, hf_repo?: string, url?: string }}
 */
export function baseCheckpointOf(checkpoint) {
  return checkpoint.hfRepo
    ? { id: checkpoint.id, hf_repo: checkpoint.hfRepo }
    : { id: checkpoint.id, url: checkpoint.downloadUrl };
}

/**
 * A Civitai download URL only works with a token appended, and the token is a secret that
 * belongs in Settings rather than in the catalogue — so it is spliced on at submit time.
 * Nothing else in the checkpoint is rewritten.
 *
 * "Submit time" is literal: the spliced copy is what goes over the wire to RunPod and
 * nothing else. What we persist as the job payload keeps the catalog URL, so the stored
 * record of a job never holds a credential and a requeue re-splices whatever token is
 * current (../service/authorise-checkpoint-download.js).
 *
 * @param {{ id: string, hf_repo?: string, url?: string }} baseCheckpoint
 * @param {string | null} civitaiToken
 */
export function withDownloadToken(baseCheckpoint, civitaiToken) {
  if (!baseCheckpoint.url || !civitaiToken) return baseCheckpoint;
  if (!/^https:\/\/civitai\.com\//.test(baseCheckpoint.url)) return baseCheckpoint;

  const url = new URL(baseCheckpoint.url);
  url.searchParams.set("token", civitaiToken);
  return { ...baseCheckpoint, url: url.toString() };
}

/**
 * The same splice, applied to a whole job input rather than to the checkpoint alone —
 * `lora-train` and `preview-render` both carry `base_checkpoint` at the top level
 * (apps/lora-studio/workers/CONTRACTS.md). An input with no checkpoint, or one resolved from `hf_repo`,
 * comes back unchanged and untouched.
 *
 * @param {Record<string, unknown>} input
 * @param {string | null} civitaiToken
 */
export function withCheckpointDownloadToken(input, civitaiToken) {
  const baseCheckpoint = input?.base_checkpoint;
  if (!baseCheckpoint) return input;

  const authorised = withDownloadToken(baseCheckpoint, civitaiToken);
  return authorised === baseCheckpoint ? input : { ...input, base_checkpoint: authorised };
}

/**
 * The inverse, for the way back. `preview-render` echoes its full effective input as
 * `params` (apps/lora-studio/workers/CONTRACTS.md "`preview-render` → Output"), which carries the
 * `base_checkpoint` the token was spliced into — and that output is persisted whole and
 * served to the browser. The token is encrypted at rest in the settings row and masked to
 * its last four characters by GET /settings, so it must not arrive in plaintext through a
 * side door (apps/lora-studio/api/CLAUDE.md "Security baseline").
 *
 * @param {unknown} output A worker's output object; anything else passes through.
 */
export function withoutDownloadToken(output) {
  const url = output?.params?.base_checkpoint?.url;
  if (typeof url !== "string" || !url.includes("token=")) return output;

  const redacted = new URL(url);
  redacted.searchParams.set("token", "REDACTED");
  return {
    ...output,
    params: {
      ...output.params,
      base_checkpoint: { ...output.params.base_checkpoint, url: redacted.toString() },
    },
  };
}
