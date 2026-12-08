// Pure, stateless helpers — no I/O, no framework (apps/lora-studio/api/CLAUDE.md "Folder layout").

/**
 * @template T
 * @param {T[]} items
 * @param {number} size
 * @returns {T[][]}
 */
export function chunk(items, size) {
  if (size <= 0) throw new Error("chunk size must be positive");
  const chunks = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}
