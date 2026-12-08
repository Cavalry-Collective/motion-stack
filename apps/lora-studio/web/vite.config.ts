import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import type { ProxyOptions } from "vite";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import { z } from "zod";

import { version } from "./package.json";

/**
 * THE BUILD. The frontend is a pure client-side SPA — `vite build` emits static files
 * to `dist/`, nothing renders on a server (root CLAUDE.md Learnings, 2026-07-27).
 *
 * One config file covers three jobs so the alias, the plugins and the version stamp
 * can never drift between them: the dev server, the production build, and the
 * unit/component runner (Vitest, jsdom).
 */

// The repo root, where the single `.env` that apps/lora-studio/RUNNING.md documents lives.
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

export default defineConfig(({ mode }) => {
  // `vite` is started without `--env-file`, so the root `.env` never reaches
  // `process.env` — reading it directly silently proxied to the default port while the
  // backend listened on PORT, and every `/api` call failed ECONNREFUSED. An explicit
  // env var still wins, so CI can override without a file.
  const fileEnv = loadEnv(mode, repoRoot, "");

  // The `/api` proxy destination. Only the dev and preview servers use it; a deployed
  // build is served by a static host that rewrites `/api/*` itself (see vercel.json).
  const backendUrl = process.env.BACKEND_URL ?? fileEnv.BACKEND_URL ?? "http://localhost:4000";

  // A deployed backend is routed by Host, so the proxy must present the target's own
  // host rather than localhost:3000 — otherwise Vercel cannot match the deployment.
  // A local target keeps the original Host, as Fastify reads it for absolute URLs.
  const targetIsRemote = !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(backendUrl);

  /**
   * Load-bearing: the browser only ever talks to the frontend origin, so session
   * cookies stay first-party and CORS never enters the picture. The path rewrite is the
   * same one the retired next.config.ts performed.
   */
  const apiProxy: Record<string, ProxyOptions> = {
    "/api": {
      target: backendUrl,
      changeOrigin: targetIsRemote,
      rewrite: (path: string) => path.replace(/^\/api/, "/internal/v1"),
      // A deployed backend runs NODE_ENV=production, so it marks the session cookie
      // Secure (shared/aspects/auth.js). The dev server is plain http, and Safari
      // discards a Secure cookie from an http origin — login succeeds, the cookie
      // never lands, and the next request 401s back to the login screen. Strip the
      // attribute on the way to the browser; the cookie stays httpOnly and host-only
      // to localhost, and nothing about the deployed response changes.
      configure: (proxy) => {
        proxy.on("proxyRes", (proxyRes) => {
          const cookies = proxyRes.headers["set-cookie"];
          if (!cookies) return;
          proxyRes.headers["set-cookie"] = cookies.map((cookie) =>
            cookie.replace(/;\s*Secure/gi, ""),
          );
        });
      },
    },
    // Stored images are addressed by a path onto the backend's own route when the local
    // directory adapter is in use (modules/storage/repo/local-dir.storage.js `url`), so
    // an <img src="/internal/v1/files/…"> asks the frontend origin for it. Without this
    // entry the dev server answers with the SPA fallback HTML and every dataset tile
    // renders as a broken image. A deployment configures Vercel Blob and gets absolute
    // URLs on its own host instead, which is why only dev and preview need the route.
    "/internal/v1": {
      target: backendUrl,
      changeOrigin: targetIsRemote,
    },
  };

  const buildId = process.env.VERCEL_GIT_COMMIT_SHA ?? Date.now().toString(36);

  /**
   * Error monitoring (src/lib/error-monitoring.ts). The Vercel Marketplace Sentry
   * integration sets NEXT_PUBLIC_SENTRY_DSN; SENTRY_DSN serves a manual setup. No DSN
   * means no SDK in the bundle. A malformed value fails the build rather than shipping
   * a client that cannot report.
   */
  const readBuildEnv = (name: string) => process.env[name] || fileEnv[name] || undefined;
  const sentryDsn = z
    .string()
    .url()
    .optional()
    .parse(readBuildEnv("SENTRY_DSN") ?? readBuildEnv("NEXT_PUBLIC_SENTRY_DSN"));
  const errorMonitoring = sentryDsn
    ? { dsn: sentryDsn, environment: process.env.VERCEL_ENV ?? mode }
    : null;

  // Source maps go to Sentry only when the integration's upload credentials are
  // present. They are built "hidden" (no sourceMappingURL comment) and deleted after
  // upload, so the deployment never serves them.
  const uploadsSourceMaps = Boolean(
    process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT,
  );
  const sourceMapUpload = uploadsSourceMaps
    ? sentryVitePlugin({
        authToken: process.env.SENTRY_AUTH_TOKEN,
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        release: { name: buildId },
        sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.map"] },
        telemetry: false,
      })
    : [];

  return {
    plugins: [react(), tailwindcss(), sourceMapUpload],
    build: { sourcemap: uploadsSourceMaps ? "hidden" : false },
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    define: {
      // Rendered as an unobtrusive `v<version>` tag on the login screen
      // (apps/lora-studio/web/CLAUDE.md "Versioning / build identity").
      __APP_VERSION__: JSON.stringify(version),
      // Changes on every build, unlike the version, which releases do not always bump.
      // Stored screen answers are keyed by it (src/lib/resource-cache.ts).
      // It is also the Sentry release, so uploaded source maps match the bundle.
      __BUILD_ID__: JSON.stringify(buildId),
      __ERROR_MONITORING__: JSON.stringify(errorMonitoring),
    },
    server: { port: 3000, proxy: apiProxy },
    preview: { port: 3000, proxy: apiProxy },
    test: {
      environment: "jsdom",
      globals: true,
      include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
      setupFiles: ["src/test-setup.ts"],
    },
  };
});
