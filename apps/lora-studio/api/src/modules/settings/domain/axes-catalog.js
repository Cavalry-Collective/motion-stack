// Studio-configurable coverage-axis catalogs per LoRA type.
// Built-in research catalogs live in workflows/domain/planner.js; Settings stores
// overrides under defaults.axes_catalog (jsonb). Pure — no I/O.

import { AXES_CATALOG } from "../../workflows/domain/planner.js";
import { WORKFLOW_TYPES } from "../../workflows/domain/workflow.js";

/**
 * @typedef {{ name: string, values: string[], recommended?: boolean, defaultValues?: string[] }} CatalogAxis
 * @typedef {Record<string, CatalogAxis[]>} AxesCatalog
 */

/** Carry `defaultValues` only when the axis declares one, so stored catalogs stay lean. */
function cloneAxis(axis) {
  return {
    name: axis.name,
    values: [...axis.values],
    recommended: axis.recommended === true,
    ...(Array.isArray(axis.defaultValues) && axis.defaultValues.length
      ? { defaultValues: [...axis.defaultValues] }
      : {}),
  };
}

/** Deep clone of the built-in research catalog (safe to mutate / put in defaults). */
export function builtinAxesCatalog() {
  /** @type {AxesCatalog} */
  const out = {};
  for (const type of WORKFLOW_TYPES) {
    const axes = AXES_CATALOG[type] ?? AXES_CATALOG.character;
    out[type] = axes.map(cloneAxis);
  }
  return out;
}

/**
 * Normalize one axis entry. Drops empty names; trims values.
 * @param {unknown} raw
 * @returns {CatalogAxis | null}
 */
function normalizeAxis(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return null;
  const values = Array.isArray(raw.values)
    ? raw.values.map((value) => String(value).trim()).filter(Boolean)
    : [];
  // A studio-authored default set only means anything if the values still exist on the
  // axis; anything renamed or deleted in `values` silently drops out of the selection.
  const defaultValues = Array.isArray(raw.defaultValues)
    ? raw.defaultValues.map((value) => String(value).trim()).filter((value) => values.includes(value))
    : [];
  return {
    name,
    values,
    recommended: raw.recommended === true,
    ...(defaultValues.length ? { defaultValues } : {}),
  };
}

/**
 * Coerce a stored or recommended axes_catalog into a full map of types → axes.
 * Missing types fall back to the built-in catalog; invalid shapes are ignored.
 *
 * @param {unknown} raw
 * @returns {AxesCatalog}
 */
export function normalizeAxesCatalog(raw) {
  const builtin = builtinAxesCatalog();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return builtin;

  /** @type {AxesCatalog} */
  const out = { ...builtin };
  for (const type of WORKFLOW_TYPES) {
    const list = raw[type];
    if (!Array.isArray(list) || list.length === 0) continue;
    const axes = list.map(normalizeAxis).filter(Boolean);
    if (axes.length > 0) out[type] = axes;
  }
  return out;
}

/**
 * Catalog axes for a workflow type from Settings defaults (or built-in).
 * @param {Record<string, unknown> | null | undefined} defaults
 * @param {string} type
 * @returns {CatalogAxis[]}
 */
export function catalogAxesFromDefaults(defaults, type) {
  const catalog = normalizeAxesCatalog(defaults?.axes_catalog);
  const axes = catalog[type] ?? catalog.character;
  return axes.map(cloneAxis);
}

/**
 * Pre-selected axes for a new plan, from Settings' catalog. Same rule as the built-in
 * one: the recommended entries, narrowed to their declared starting values
 * (workflows/domain/planner.js `defaultAxesForType`).
 *
 * @param {Record<string, unknown> | null | undefined} defaults
 * @param {string} type
 */
export function defaultAxesFromDefaults(defaults, type) {
  return catalogAxesFromDefaults(defaults, type)
    .filter((axis) => axis.recommended)
    .map(({ name, values, defaultValues }) => ({
      name,
      values: [...(defaultValues?.length ? defaultValues : values)],
    }));
}
