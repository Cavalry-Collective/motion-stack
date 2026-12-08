import { notFound } from "../../../shared/utils/errors.js";

/** PATCH /items/:id {caption, tags} — a manual edit always marks the item
 * caption_edited so a later caption job leaves it alone unless overwrite_edited is set
 * (../domain/captions.js; apps/lora-studio/db/migrations/*_add_dataset_item_caption_edited.cjs). */
export function makeUpdateItem({ datasetItemsRepo }) {
  return async function updateItem(itemId, patch) {
    const updated = await datasetItemsRepo.update(itemId, {
      // The repo's update() treats a null param as "leave the column alone"
      // (established chunk-A COALESCE pattern), so an explicit `caption: null` — "clear
      // it" — is represented as "" rather than SQL NULL; "absent" stays the real null.
      caption: "caption" in patch ? patch.caption ?? "" : null,
      tags: patch.tags ?? null,
      captionEdited: true,
    });
    if (!updated) throw notFound("ITEM_NOT_FOUND", "That dataset item was not found.");
    return updated;
  };
}
