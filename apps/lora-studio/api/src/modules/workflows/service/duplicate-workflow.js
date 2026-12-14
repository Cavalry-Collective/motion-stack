import { notFound } from "../../../shared/utils/errors.js";
import { buildPathname, workflowFolder } from "../../storage/domain/storage-port.js";
import { nextVersionName, versionStem } from "../domain/workflow.js";

/**
 * Duplicate as v2: a new LoRA with what the Subject stage holds — name, trigger word,
 * type, family, source, the reference photos and, for an uploaded dataset, its images.
 * Everything from Dataset on starts again: clothing, the plan and its instructions,
 * captions, the training checkpoint, test renders and publishing.
 *
 * Every file is copied into the new LoRA's folder. Deleting a LoRA removes its whole
 * folder, so a copy that pointed at the original's files would lose them with it.
 */
export function makeDuplicateWorkflow({
  workflowsRepo,
  referencesRepo,
  datasetItemsRepo,
  itemVersionsRepo,
  storagePort,
  withTransaction,
}) {
  async function copyFile(locator, workflowId, kind) {
    const stored = await storagePort.read(locator);
    if (!stored) return null;
    const filename = String(locator).split("?")[0].split("/").pop() || "file";
    const { locator: copied } = await storagePort.put({
      pathname: buildPathname({ workflowId, kind, filename }),
      buffer: stored.buffer,
      contentType: stored.contentType,
    });
    return copied;
  }

  return async function duplicateWorkflow(workflowId) {
    let copyId = null;
    try {
      return await withTransaction(async (client) => {
        const original = await workflowsRepo.findById(workflowId, client);
        if (!original) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

        const uploadsDataset = original.sourceMode === "upload_dataset";
        const [references, items, taken] = await Promise.all([
          referencesRepo.listByWorkflow(workflowId, client),
          uploadsDataset ? datasetItemsRepo.listByWorkflow(workflowId, {}, client) : [],
          workflowsRepo.listVersionNames(versionStem(original.name), client),
        ]);

        const copy = await workflowsRepo.insert(
          {
            name: nextVersionName(original.name, taken),
            triggerWord: original.triggerWord,
            type: original.type,
            family: original.family,
            effort: original.effort,
          },
          client,
        );
        copyId = copy.id;

        for (const reference of references) {
          const pathname = await copyFile(reference.pathname, copy.id, "references");
          if (!pathname) continue;
          const thumbnailPathname = reference.thumbnailPathname
            ? await copyFile(reference.thumbnailPathname, copy.id, "references")
            : null;
          await referencesRepo.insert(
            { workflowId: copy.id, position: reference.position, pathname, thumbnailPathname, label: reference.label },
            client,
          );
        }

        let copiedImages = 0;
        for (const item of items) {
          if (!item.currentVersionId) continue;
          const version = await itemVersionsRepo.findById(item.currentVersionId, client);
          const pathname = version && (await copyFile(version.pathname, copy.id, "uploads"));
          if (!pathname) continue;
          const copied = await datasetItemsRepo.insert({ workflowId: copy.id, label: item.label, status: "generated" }, client);
          const copiedVersion = await itemVersionsRepo.insert({ itemId: copied.id, pathname }, client);
          await datasetItemsRepo.update(copied.id, { currentVersionId: copiedVersion.id }, client);
          if (version.thumbnailPathname) {
            const thumbnail = await copyFile(version.thumbnailPathname, copy.id, "uploads");
            if (thumbnail) await itemVersionsRepo.setThumbnail(copiedVersion.id, thumbnail, client);
          }
          copiedImages += 1;
        }

        // The copy opens on Subject either way; the step only records how far it got.
        const currentStep = references.length || copiedImages ? "references" : "start";
        return workflowsRepo.update(copy.id, { sourceMode: original.sourceMode, currentStep }, client);
      });
    } catch (error) {
      // The rows rolled back; the files copied before the failure would otherwise stay.
      if (copyId) await storagePort.removeFolder(workflowFolder(copyId)).catch(() => {});
      throw error;
    }
  };
}
