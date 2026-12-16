import { PassThrough } from "node:stream";

import { ZipArchive } from "archiver";

import { badGateway } from "../../../shared/utils/errors.js";
import {
  buildDatasetZipPathname,
  buildManifest,
  captionWithTrigger,
  IMAGES_DIR,
  imageExtension,
  imageStem,
  MANIFEST_NAME,
} from "../domain/dataset-zip.js";

/**
 * Builds the training archive for a workflow, exactly per apps/lora-studio/workers/CONTRACTS.md ("Dataset
 * zip layout"), and stores it under `workflows/<id>/dataset/`.
 *
 * Item files are pulled from the storage port one at a time and appended straight to the
 * archive, so at most one image is held in memory rather than the whole dataset. The
 * finished zip is collected into a buffer because that is what the storage port's `put`
 * takes — a 200-image dataset is tens of MB, well inside a serverless function's budget,
 * and the alternative (a streaming multipart upload) would be a second write path for
 * both adapters.
 *
 * `archiver` is used rather than a hand-rolled ZIP writer per apps/lora-studio/api/CLAUDE.md
 * "Don't reinvent libraries".
 */
export function makeBuildDatasetZip({ itemVersionsRepo, storagePort, cropReferenceFace }) {
  /**
   * Each reference photo's face crop, cut once however often it repeats. A photo that
   * cannot be read or cut has no crop, and its face entries are left out.
   */
  async function faceCropsOf(references) {
    const crops = new Map();
    for (const { locator } of references.filter((entry) => entry.faceCrop)) {
      if (crops.has(locator)) continue;
      const photo = await readOrFail(storagePort, locator);
      crops.set(locator, (await cropReferenceFace(photo))?.buffer ?? null);
    }
    return crops;
  }

  /**
   * @param {{
   *   workflowId: string,
   *   triggerWord: string,
   *   items: { id: string, caption: string, currentVersionId: string }[],
   *   resolution: number,
   *   references?: { locator: string, faceCrop: boolean, caption: string }[],
   * }} input
   */
  return async function buildDatasetZip({ workflowId, triggerWord, items, resolution, references = [] }) {
    // Resolved before the archive is opened so a missing version fails cleanly rather
    // than half way through a stream.
    const entries = [];
    for (const [index, item] of items.entries()) {
      const version = await itemVersionsRepo.findById(item.currentVersionId);
      if (!version) {
        throw badGateway(
          "DATASET_IMAGE_MISSING",
          `Dataset item ${item.id} points at an image version that no longer exists.`,
        );
      }
      entries.push({
        stem: imageStem(index),
        extension: imageExtension(version.pathname),
        locator: version.pathname,
        caption: captionWithTrigger({ triggerWord, caption: item.caption }),
      });
    }

    const faceCrops = await faceCropsOf(references);
    for (const reference of references) {
      const crop = reference.faceCrop ? faceCrops.get(reference.locator) : null;
      if (reference.faceCrop && !crop) continue;
      entries.push({
        stem: imageStem(entries.length),
        extension: crop ? ".png" : imageExtension(reference.locator),
        locator: reference.locator,
        buffer: crop,
        caption: reference.caption,
      });
    }

    const manifest = buildManifest({ triggerWord, count: entries.length, resolution });

    const archive = new ZipArchive({ zlib: { level: 9 } });
    const sink = new PassThrough();
    const chunks = [];
    sink.on("data", (chunk) => chunks.push(chunk));
    const finished = new Promise((resolve, reject) => {
      sink.on("end", resolve);
      sink.on("error", reject);
      archive.on("error", reject);
    });
    archive.pipe(sink);

    archive.append(`${JSON.stringify(manifest, null, 2)}\n`, { name: MANIFEST_NAME });
    for (const entry of entries) {
      const file = entry.buffer ?? (await readOrFail(storagePort, entry.locator)).buffer;
      archive.append(file, { name: `${IMAGES_DIR}/${entry.stem}${entry.extension}` });
      archive.append(entry.caption, { name: `${IMAGES_DIR}/${entry.stem}.txt` });
    }

    await archive.finalize();
    await finished;

    const buffer = Buffer.concat(chunks);
    const stored = await storagePort.put({
      pathname: buildDatasetZipPathname(workflowId),
      buffer,
      contentType: "application/zip",
    });

    return { ...stored, bytes: buffer.length, count: entries.length, manifest };
  };
}

async function readOrFail(storagePort, locator) {
  const file = await storagePort.read(locator);
  if (!file) {
    throw badGateway(
      "DATASET_IMAGE_UNREADABLE",
      `A dataset image could not be read back from storage (${locator}).`,
    );
  }
  return file;
}
