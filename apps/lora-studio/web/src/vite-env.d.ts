/// <reference types="vite/client" />

/** The app's version, inlined at build time from package.json (vite.config.ts). */
declare const __APP_VERSION__: string;

/** Unique to each build: the deployed commit, or the build time (vite.config.ts). */
declare const __BUILD_ID__: string;

/** Error monitoring settings, or null when the build has no Sentry DSN (vite.config.ts). */
declare const __ERROR_MONITORING__: { dsn: string; environment: string } | null;
