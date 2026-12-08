import { z } from "zod";

// The base list-response contract (apps/lora-studio/api/CLAUDE.md "Pagination"): every list
// endpoint accepts page/recordsPerPage/sortBy/sortOrder and answers with the
// { data, page, recordsPerPage, totalRecords } envelope. Repos here return whole
// per-workflow collections (bounded — at most a couple hundred rows), so pagination is
// applied in-memory at the controller/service boundary rather than as SQL OFFSET/LIMIT.

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  recordsPerPage: z.coerce.number().int().positive().max(200).default(50),
  sortBy: z.string().optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});

/**
 * @template T
 * @param {T[]} items
 * @param {{ page: number, recordsPerPage: number, sortBy?: string, sortOrder?: "asc" | "desc" }} query
 * @param {Record<string, string>} [sortableFields] Maps an accepted `sortBy` value to the
 *   property name to sort on; an unrecognised `sortBy` is ignored rather than rejected,
 *   so the collection falls back to the repo's own (documented) default order.
 */
// Plain `>` compares UTF-16 code units, which puts every capital before every lower-case
// letter and "v10" before "v2". People read names case-blind and numbers as numbers.
const compareText = new Intl.Collator("en", { sensitivity: "base", numeric: true }).compare;

function compareValues(left, right) {
  if (typeof left === "string" && typeof right === "string") return compareText(left, right);
  if (left === right) return 0;
  return left > right ? 1 : -1;
}

export function paginate(items, { page, recordsPerPage, sortBy, sortOrder }, sortableFields = {}) {
  let sorted = items;
  const field = sortBy && sortableFields[sortBy];
  if (field) {
    const direction = sortOrder === "desc" ? -1 : 1;
    sorted = [...items].sort((a, b) => direction * compareValues(a[field], b[field]));
  }

  const start = (page - 1) * recordsPerPage;
  return {
    data: sorted.slice(start, start + recordsPerPage),
    page,
    recordsPerPage,
    totalRecords: items.length,
  };
}
