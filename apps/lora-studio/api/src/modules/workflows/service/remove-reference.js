import { notFound } from "../../../shared/utils/errors.js";

export function makeRemoveReference({ referencesRepo, storagePort }) {
  return async function removeReference(referenceId) {
    const reference = await referencesRepo.findById(referenceId);
    if (!reference) throw notFound("REFERENCE_NOT_FOUND", "That reference was not found.");

    await referencesRepo.remove(referenceId);
    await storagePort.remove(reference.pathname);
    // Leaving the derivative behind would orphan an object nothing can ever reach again,
    // since the row holding its locator is gone. `remove` is idempotent, so a reference
    // that never got one is not a special case.
    if (reference.thumbnailPathname) await storagePort.remove(reference.thumbnailPathname);
  };
}
