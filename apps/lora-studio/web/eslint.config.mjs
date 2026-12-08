import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * The frontend's lint gate. `eslint-config-next` went with Next (root CLAUDE.md
 * Learnings, 2026-07-27); the three layers it actually contributed to this codebase
 * are re-wired here directly, so nothing that was being enforced quietly stopped:
 *
 *   - typescript-eslint — the TS rules;
 *   - react-hooks — including the compiler-era rules the code comments cite by name
 *     (`react-hooks/set-state-in-effect`, `react-hooks/refs`);
 *   - jsx-a11y — the automated slice of the accessibility baseline
 *     (apps/lora-studio/web/CLAUDE.md "Accessibility baseline").
 */
export default defineConfig([
  globalIgnores(["dist/**", "node_modules/**"]),
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  jsxA11y.flatConfigs.recommended,
  {
    files: ["**/*.{ts,tsx,mts,mjs}"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
  },
  {
    // `public/` is served verbatim, so its scripts are classic browser scripts rather
    // than modules — they never reach the bundler and have no import graph to infer
    // globals from. Linting them still matters: theme-init.js runs before anything else
    // on every page load.
    files: ["public/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: globals.browser,
    },
  },
]);
