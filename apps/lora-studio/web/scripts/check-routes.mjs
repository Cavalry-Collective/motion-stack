#!/usr/bin/env node
/**
 * The route-registry gate (apps/lora-studio/web/CLAUDE.md "URL routing": never ship a page
 * without its route entry — enforceable "in the spirit of the i18n key-parity
 * check"). It compares the registry in src/lib/routes.ts against the route table in
 * src/router.tsx in both directions, so neither an unrouted screen nor a route that
 * quietly wrote its own URL can land:
 *
 *   1. a screen the registry declares that no route mounts;
 *   2. a `screenPath("…")` in the router naming a screen the registry doesn't have;
 *   3. a route with a hand-written `path:` literal, which is how a URL escapes the
 *      registry and starts drifting from it;
 *   4. a `/w/:id/*` route without the `handle.segment` its layout reads.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const frontendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The paths a route may write out by hand. `/` is the entry redirect into the
 * registry's first screen and `*` the catch-all — neither is a screen. `/dev/atoms`
 * is a dev-only harness: a real page, deliberately outside the product's routes.
 */
const ALLOWED_LITERALS = new Set(["/", "*", "/dev/atoms"]);

const registrySource = readFileSync(join(frontendRoot, "src/lib/routes.ts"), "utf8");
const routerSource = readFileSync(join(frontendRoot, "src/router.tsx"), "utf8");

const registryBlock = registrySource.match(/const SCREEN_PATHS = \{([\s\S]*?)\n\} as const;/);
if (!registryBlock) {
  console.error("routes: could not find SCREEN_PATHS in src/lib/routes.ts");
  process.exit(1);
}

const registered = new Map(
  [...registryBlock[1].matchAll(/"?([\w-]+)"?:\s*"([^"]+)"/g)].map((match) => [match[1], match[2]]),
);

const problems = [];

// Every `path:` in the router is either a registry lookup or one of the sanctioned
// literals. Anything else is a URL written outside the single registry.
const routed = new Set();
for (const [, value] of routerSource.matchAll(/\bpath:\s*(screenPath\("[\w-]+"\)|"[^"]*")/g)) {
  const screen = value.match(/screenPath\("([\w-]+)"\)/)?.[1];
  if (screen) {
    routed.add(screen);
    if (!registered.has(screen)) problems.push(`router names an unregistered screen: ${screen}`);
    continue;
  }
  const literal = value.slice(1, -1);
  if (!ALLOWED_LITERALS.has(literal)) {
    problems.push(`route path is a literal, not a registry entry: "${literal}"`);
  }
}

for (const [screen, url] of registered) {
  if (!routed.has(screen)) problems.push(`registry entry has no route: ${screen} → ${url}`);
}

// The wizard's layout reads which step is showing off the matched route's handle
// (src/pages/wizard/WizardLayout.tsx), so a wizard step route without one throws.
for (const [, screen, between] of routerSource.matchAll(
  /path:\s*screenPath\("(wizard-[\w-]+)"\),([\s\S]{0,160}?)element:/g,
)) {
  const segment = registered.get(screen)?.split("/").pop();
  if (!new RegExp(`handle:\\s*\\{\\s*segment:\\s*"${segment}"\\s*\\}`).test(between)) {
    problems.push(`${screen} is missing \`handle: { segment: "${segment}" }\``);
  }
}

if (problems.length > 0) {
  console.error("route registry check failed:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(`route registry: ${registered.size} screens, all routed.`);
