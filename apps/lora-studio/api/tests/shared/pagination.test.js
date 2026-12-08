import assert from "node:assert/strict";
import { test } from "node:test";

import { paginate, paginationQuerySchema } from "../../src/shared/utils/pagination.js";

test("the pagination query schema defaults page and recordsPerPage", () => {
  const parsed = paginationQuerySchema.parse({});
  assert.equal(parsed.page, 1);
  assert.equal(parsed.recordsPerPage, 50);
});

test("paginate slices to the requested page and reports totalRecords for the whole set", () => {
  const items = Array.from({ length: 5 }, (_, index) => ({ id: index }));

  const page1 = paginate(items, { page: 1, recordsPerPage: 2 });
  assert.deepEqual(page1.data.map((item) => item.id), [0, 1]);
  assert.equal(page1.totalRecords, 5);

  const page3 = paginate(items, { page: 3, recordsPerPage: 2 });
  assert.deepEqual(page3.data.map((item) => item.id), [4]);
});

test("an empty collection is 200-shaped with an empty data array, not an error", () => {
  const result = paginate([], { page: 1, recordsPerPage: 50 });
  assert.deepEqual(result.data, []);
  assert.equal(result.totalRecords, 0);
});

test("sortBy only applies when it is a recognised field; otherwise natural order is kept", () => {
  const items = [{ id: "b", createdAt: 2 }, { id: "a", createdAt: 1 }];

  const sorted = paginate(items, { page: 1, recordsPerPage: 10, sortBy: "created_at", sortOrder: "asc" }, { created_at: "createdAt" });
  assert.deepEqual(sorted.data.map((item) => item.id), ["a", "b"]);

  const unsorted = paginate(items, { page: 1, recordsPerPage: 10, sortBy: "nope" }, { created_at: "createdAt" });
  assert.deepEqual(unsorted.data.map((item) => item.id), ["b", "a"]);
});

test("text sorts ignore case and read numbers as numbers, in either direction", () => {
  const names = ["Mei", "Juno SDXL v10", "Juno faces source", "Juno", "Juno SDXL v2", "juno 2", "Juno flux v2 faces"];
  const items = names.map((name) => ({ name }));
  const query = { page: 1, recordsPerPage: 10, sortBy: "name" };

  const ascending = paginate(items, { ...query, sortOrder: "asc" }, { name: "name" });
  assert.deepEqual(ascending.data.map((item) => item.name), [
    "Juno",
    "juno 2",
    "Juno faces source",
    "Juno flux v2 faces",
    "Juno SDXL v2",
    "Juno SDXL v10",
    "Mei",
  ]);

  const descending = paginate(items, { ...query, sortOrder: "desc" }, { name: "name" });
  assert.deepEqual(descending.data.map((item) => item.name), [...ascending.data.map((item) => item.name)].reverse());
});
