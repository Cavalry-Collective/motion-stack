import * as Sentry from "@sentry/react";

/**
 * Error monitoring through Sentry. The DSN is fixed at build time (vite.config.ts), and
 * a build without one compiles every call here to nothing, so the SDK is not even in the
 * bundle for local dev, tests or the e2e stack.
 *
 * Errors only: no tracing and no Session Replay. Speed Insights already measures page
 * performance, and both would add tens of KB to every page load.
 */
export function startErrorMonitoring() {
  if (!__ERROR_MONITORING__) return;
  Sentry.init({
    dsn: __ERROR_MONITORING__.dsn,
    environment: __ERROR_MONITORING__.environment,
    release: __BUILD_ID__,
    // The SDK collects all of these by default; none helps diagnose a crash, and
    // request data can carry the settings tokens a form submits.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
  });
}

/** For React's `createRoot` options: errors no boundary caught. */
export const onUncaughtError = __ERROR_MONITORING__ ? Sentry.reactErrorHandler() : undefined;

/** Reports an error a boundary caught, tagged with the backend's correlation id if any. */
export function reportError(error: unknown, correlationId?: string | null) {
  if (!__ERROR_MONITORING__) return;
  Sentry.captureException(error, correlationId ? { tags: { correlationId } } : undefined);
}
