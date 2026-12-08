import assert from "node:assert/strict";
import { test } from "node:test";

import {
  builtinAxesCatalog,
  catalogAxesFromDefaults,
  defaultAxesFromDefaults,
  normalizeAxesCatalog,
} from "../../../src/modules/settings/domain/axes-catalog.js";

test("builtin catalog covers every workflow type with three recommended axes", () => {
  const catalog = builtinAxesCatalog();
  assert.ok(catalog.character.length >= 3);
  assert.equal(catalog.character.filter((a) => a.recommended).length, 3);
  assert.ok(catalog.location);
});

test("a stored catalog's starting values survive the round trip, minus any stale value", () => {
  const stored = normalizeAxesCatalog({
    character: [
      {
        name: "viewpoint",
        values: ["front", "side"],
        recommended: true,
        // "rear" was renamed out of `values`, so it can no longer be pre-selected.
        defaultValues: ["front", "rear"],
      },
      { name: "mood", values: ["calm", "wild"], recommended: true },
    ],
  });

  assert.deepEqual(stored.character[0].defaultValues, ["front"]);
  assert.equal("defaultValues" in stored.character[1], false);
  assert.deepEqual(defaultAxesFromDefaults({ axes_catalog: stored }, "character"), [
    { name: "viewpoint", values: ["front"] },
    { name: "mood", values: ["calm", "wild"] },
  ]);
});

test("normalizeAxesCatalog falls back to built-in for missing or invalid input", () => {
  const builtin = builtinAxesCatalog();
  assert.deepEqual(normalizeAxesCatalog(null).character[0].name, builtin.character[0].name);
  assert.deepEqual(normalizeAxesCatalog("nope").character[0].name, builtin.character[0].name);
});

test("normalizeAxesCatalog keeps operator overrides for a type", () => {
  const custom = normalizeAxesCatalog({
    character: [
      { name: "viewpoint", values: ["front only"], recommended: true },
      { name: "mood", values: ["calm", "wild"], recommended: true },
    ],
  });
  assert.equal(custom.character.length, 2);
  assert.deepEqual(custom.character[0].values, ["front only"]);
  // Untouched types keep built-in
  assert.ok(custom.clothing.length >= 3);
});

test("defaultAxesFromDefaults uses recommended axes from overrides", () => {
  const defaults = {
    axes_catalog: {
      character: [
        { name: "a", values: ["1", "2"], recommended: true },
        { name: "b", values: ["x"], recommended: true },
        { name: "c", values: ["y"] },
      ],
    },
  };
  const axes = defaultAxesFromDefaults(defaults, "character");
  assert.deepEqual(
    axes.map((a) => a.name),
    ["a", "b"],
  );
  assert.deepEqual(axes[0].values, ["1", "2"]);
});

test("catalogAxesFromDefaults clones values so callers can mutate safely", () => {
  const axes = catalogAxesFromDefaults({}, "character");
  axes[0].values.push("mutated");
  const again = catalogAxesFromDefaults({}, "character");
  assert.equal(again[0].values.includes("mutated"), false);
});
