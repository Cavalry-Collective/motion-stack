// Pure builders for the `preview-render` job input — no I/O (apps/lora-studio/api/CLAUDE.md
// "Domain"). Field names, defaults, and ranges are apps/lora-studio/workers/CONTRACTS.md's
// ("`preview-render` → Input").

import { buildUploadTarget } from "../../storage/domain/upload-token-port.js";

export const MAX_RENDERS = 12;

// The contract's per-family defaults, restated so a render built with no overrides
// matches it exactly rather than relying on the worker to fill in — the Preview screen
// shows the numbers a render actually used.
export const RENDER_DEFAULTS = {
  sdxl: { cfg: 7.0, steps: 30, sampler: "dpmpp_2m_karras" },
  flux: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
  krea: { cfg: 3.5, steps: 28, sampler: "flowmatch" },
};

export const SAMPLERS = {
  sdxl: ["euler", "euler_a", "dpmpp_2m", "dpmpp_2m_karras", "ddim"],
  flux: ["flowmatch"],
  krea: ["flowmatch"],
};

/** Every batch's renders land under their own folder. */
export function buildPreviewUploadPrefix({ workflowId, batchId }) {
  return `workflows/${workflowId}/preview/${batchId}`;
}

/**
 * One `renders[]` entry, defaults resolved for the family.
 *
 * FLUX has no negative prompt (the contract says the field is ignored), so it is dropped
 * rather than sent as noise; `seed` is omitted unless pinned, exactly as elsewhere.
 *
 * @param {{ family: "sdxl" | "flux" | "krea", render: Record<string, unknown> }} input
 */
export function buildRender({ family, render }) {
  const defaults = RENDER_DEFAULTS[family];

  const entry = {
    prompt: render.prompt,
    lora_weight: render.lora_weight ?? 1.0,
    cfg: render.cfg ?? defaults.cfg,
    steps: render.steps ?? defaults.steps,
    sampler: render.sampler ?? defaults.sampler,
    width: render.width ?? 1024,
    height: render.height ?? 1024,
  };

  if (family === "sdxl") entry.negative = render.negative ?? "";
  if (render.seed !== undefined) entry.seed = render.seed;
  return entry;
}

/**
 * @param {{
 *   family: "sdxl" | "flux" | "krea",
 *   baseCheckpoint: { id: string, hf_repo?: string, url?: string },
 *   loraUrl: string,
 *   renders: Record<string, unknown>[],
 *   prefix: string,
 *   callbacks: { tokenUrl: string, tokenHeaders: Record<string, string>, uploadToken?: string, uploadApiUrl?: string, progressUrl: string, progressSecret: string },
 * }} input
 */
export function buildPreviewInput({ family, baseCheckpoint, loraUrl, renders, prefix, callbacks }) {
  return {
    family,
    base_checkpoint: baseCheckpoint,
    lora_url: loraUrl,
    renders: renders.map((render) => buildRender({ family, render })),
    upload: buildUploadTarget({
      prefix,
      tokenUrl: callbacks.tokenUrl,
      tokenHeaders: callbacks.tokenHeaders,
      token: callbacks.uploadToken,
      apiUrl: callbacks.uploadApiUrl,
    }),
    progress_url: callbacks.progressUrl,
    progress_secret: callbacks.progressSecret,
  };
}
