import js from "@eslint/js";

// Plain JavaScript, ESM (stacks/vercel-csr/backend.md "Bindings") — no
// TypeScript-aware linting layer.
export default [
  { ignores: ["node_modules/**"] },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      // The Node runtime globals this app actually uses; extend as new ones are needed.
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        fetch: "readonly",
      },
    },
  },
];
