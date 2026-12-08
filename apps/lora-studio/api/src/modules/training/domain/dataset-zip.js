// Pure rules for the training dataset archive — no I/O (apps/lora-studio/api/CLAUDE.md "Domain").
// The layout is fixed by apps/lora-studio/workers/CONTRACTS.md ("Dataset zip layout"):
//
//   manifest.json          {"trigger_word": "mei_person", "count": 30, "resolution": 1024}
//   images/000.png         image and caption share a stem
//   images/000.txt         caption, trigger word first
//
// Every rule the worker validates on the way in is decided here, so the zip is right by
// construction rather than by a round trip through a GPU.

import { badRequest } from "../../../shared/utils/errors.js";

export const MANIFEST_NAME = "manifest.json";
export const IMAGES_DIR = "images";

// The worker accepts these three and nothing else.
const ALLOWED_EXTENSIONS = [".png", ".jpg", ".jpeg"];

// CONTRACTS.md's own floor/ceiling for a usable dataset, enforced at train time rather
// than at upload time (specs/002-wrapper-api/spec.md "Upload mode").
export const MIN_DATASET_IMAGES = 10;
export const MAX_DATASET_IMAGES = 200;

/** `0` → `000`; three digits is enough for MAX_DATASET_IMAGES and keeps sort order. */
export function imageStem(index) {
  return String(index).padStart(3, "0");
}

/**
 * The extension the image keeps inside the zip, taken from the stored pathname. Anything
 * the worker would reject (a `.webp`, a query string on a Blob URL) is a hard error here
 * rather than a `download_failed` after the GPU has cold-started.
 *
 * @param {string} locator
 */
export function imageExtension(locator) {
  const withoutQuery = String(locator).split("?")[0];
  const match = /(\.[A-Za-z0-9]+)$/.exec(withoutQuery);
  const extension = match?.[1]?.toLowerCase();
  if (!extension || !ALLOWED_EXTENSIONS.includes(extension)) {
    throw badRequest(
      "DATASET_IMAGE_UNSUPPORTED",
      `Dataset images must be .png, .jpg, or .jpeg — found "${extension ?? locator}".`,
    );
  }
  return extension;
}

/**
 * The trigger word must be first in every caption (apps/lora-studio/workers/CONTRACTS.md "`lora-train` →
 * Input"). A caption a human already wrote trigger-first is left exactly as typed —
 * prepending a second copy would train the token twice as strongly on nothing.
 *
 * @param {{ triggerWord: string, caption: string }} input
 */
export function captionWithTrigger({ triggerWord, caption }) {
  const text = String(caption ?? "").trim();
  const trigger = String(triggerWord ?? "").trim();
  if (!trigger) return text;

  const alreadyLeading = new RegExp(
    // Matches the trigger only as a whole leading token: "me1char, portrait" but not
    // "me1character".
    `^${trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s*[,.]|\\s|$)`,
    "i",
  ).test(text);

  return alreadyLeading ? text : `${trigger}, ${text}`;
}

/**
 * @param {{ triggerWord: string, count: number, resolution: number }} input
 */
export function buildManifest({ triggerWord, count, resolution }) {
  return { trigger_word: triggerWord, count, resolution };
}

/** Where a workflow's built dataset lives in the store (spec "Targets & runs"). */
export function buildDatasetZipPathname(workflowId) {
  return `workflows/${workflowId}/dataset/dataset.zip`;
}

/** Every trained artefact of one run lands under its own prefix. */
export function buildRunUploadPrefix({ workflowId, runId }) {
  return `workflows/${workflowId}/runs/${runId}`;
}

/**
 * The dataset is only trainable when every item has an image *and* a caption. Both checks
 * happen before a byte is streamed, because a half-built zip that fails on the GPU costs
 * a cold start and tells the user nothing useful.
 *
 * @param {{ id: string, status: string, caption: string | null, currentVersionId: string | null }[]} items
 */
export function selectTrainableItems(items) {
  const generated = items.filter((item) => item.status === "generated" && item.currentVersionId);

  if (generated.length < MIN_DATASET_IMAGES) {
    throw badRequest(
      "DATASET_TOO_SMALL",
      `Training needs at least ${MIN_DATASET_IMAGES} generated images — this dataset has ${generated.length}.`,
    );
  }
  if (generated.length > MAX_DATASET_IMAGES) {
    throw badRequest(
      "DATASET_TOO_LARGE",
      `Training accepts at most ${MAX_DATASET_IMAGES} images — this dataset has ${generated.length}.`,
    );
  }

  const uncaptioned = generated.filter((item) => !item.caption?.trim());
  if (uncaptioned.length > 0) {
    throw badRequest(
      "DATASET_NOT_CAPTIONED",
      `${uncaptioned.length} image(s) still have no caption — caption them before training.`,
      uncaptioned.map((item) => ({ field: item.id, message: "This image has no caption." })),
    );
  }

  return generated;
}
