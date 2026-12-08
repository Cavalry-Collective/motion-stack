#!/usr/bin/env node
/**
 * The i18n gate (apps/lora-studio/web/CLAUDE.md "Internationalisation"). Three failures,
 * all of them drift:
 *
 *   1. a key the reference locale declares that another locale is missing;
 *   2. a key a locale declares that the reference doesn't have;
 *   3. a key the dictionary declares that no source file references (a plural
 *      pair counts as referenced through its quoted stem).
 *
 * (3) is what keeps the gate meaningful while a single language ships: it proves the
 * dictionary is the app's real copy source rather than a file that quietly rots.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const frontendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const localesDir = join(frontendRoot, "src/i18n");
const sourceDir = join(frontendRoot, "src");
const REFERENCE_LOCALE = "en";

const keysOf = (file) =>
  [...readFileSync(file, "utf8").matchAll(/^\s*"([\w.]+)":/gm)].map((match) => match[1]);

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === localesDir ? [] : sourceFiles(path);
    return /\.tsx?$/.test(path) ? [path] : [];
  });
}

const localeFiles = readdirSync(localesDir)
  .filter((name) => /^[a-z]{2}(-[A-Z]{2})?\.ts$/.test(name))
  .map((name) => ({ locale: name.replace(/\.ts$/, ""), path: join(localesDir, name) }));

const reference = localeFiles.find(({ locale }) => locale === REFERENCE_LOCALE);
if (!reference) {
  console.error(`i18n: no reference dictionary (src/i18n/${REFERENCE_LOCALE}.ts).`);
  process.exit(1);
}

const referenceKeys = keysOf(reference.path);
const problems = [];

if (referenceKeys.length === 0) problems.push("reference dictionary declares no keys");

const duplicates = referenceKeys.filter((key, index) => referenceKeys.indexOf(key) !== index);
for (const key of new Set(duplicates)) problems.push(`${REFERENCE_LOCALE}: duplicate key "${key}"`);

for (const { locale, path } of localeFiles) {
  if (locale === REFERENCE_LOCALE) continue;
  const keys = new Set(keysOf(path));
  for (const key of referenceKeys) if (!keys.has(key)) problems.push(`${locale}: missing "${key}"`);
  for (const key of keys) {
    if (!referenceKeys.includes(key)) problems.push(`${locale}: unknown key "${key}"`);
  }
}

const sources = sourceFiles(sourceDir).map((path) => readFileSync(path, "utf8"));
// A plural pair is used through its stem — tCount("upload.image_count", n) — so a
// quoted stem counts as using both its `_one` and `_other` forms.
const pluralStem = (key) => key.match(/^(.+)_(one|other)$/)?.[1];
const isUsed = (key) =>
  sources.some(
    (source) => source.includes(key) || (pluralStem(key) && source.includes(`"${pluralStem(key)}"`)),
  );
for (const key of referenceKeys) {
  if (!isUsed(key)) {
    problems.push(`${REFERENCE_LOCALE}: "${key}" is declared but never used`);
  }
}

if (problems.length > 0) {
  console.error("i18n key parity failed:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(
  `i18n key parity: ${referenceKeys.length} keys, ${localeFiles.length} locale(s), all used.`,
);
