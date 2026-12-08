import * as Sentry from "@sentry/node";

// Error monitoring through Sentry. Off unless SENTRY_DSN is set, so local dev, tests and
// the e2e test-mode stack never load a client or open a connection. Only 5xx failures
// are reported, from the single error-mapping site (errors.js): a 4xx is a domain
// answer, not an incident.

// Headers that carry the session or a credential. Any header naming a token, secret or
// key is dropped as well, so a new provider header is covered without a code change.
const SENSITIVE_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization)$|token|secret|key/i;

// Civitai download URLs carry `?token=`, and an upstream error message can quote one.
const CREDENTIAL_IN_TEXT = /\b(token|key|secret|password|sig|signature)=[^&\s"']+/gi;

/**
 * Removes everything that could carry a credential or user content before an event
 * leaves the process. Request bodies hold settings tokens and passwords; cookies hold
 * the session; breadcrumbs hold log lines and outbound URLs.
 *
 * @template {import("@sentry/node").Event} T
 * @param {T} event
 * @returns {T}
 */
export function scrubErrorReport(event) {
  if (event.request) {
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
    if (event.request.headers) {
      event.request.headers = Object.fromEntries(
        Object.entries(event.request.headers).filter(([name]) => !SENSITIVE_HEADER.test(name)),
      );
    }
    if (event.request.url) event.request.url = redactCredentials(event.request.url);
  }
  delete event.breadcrumbs;
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = redactCredentials(exception.value);
  }
  if (event.message) event.message = redactCredentials(event.message);
  return event;
}

function redactCredentials(text) {
  return text.replace(CREDENTIAL_IN_TEXT, "$1=[redacted]");
}

/**
 * Starts the Sentry client once per process. Returns whether monitoring is on.
 *
 * @param {{ SENTRY_DSN?: string, VERCEL_GIT_COMMIT_SHA?: string, VERCEL_ENV?: string, NODE_ENV: string }} config
 */
export function initErrorMonitoring(config) {
  if (!config.SENTRY_DSN) return false;
  if (Sentry.isInitialized()) return true;
  Sentry.init({
    dsn: config.SENTRY_DSN,
    release: config.VERCEL_GIT_COMMIT_SHA,
    environment: config.VERCEL_ENV ?? config.NODE_ENV,
    // The SDK collects all of these by default. scrubErrorReport still runs on every
    // event, so a new default in a later SDK cannot leak what this list misses.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
      databaseQueryData: false,
    },
    // Errors only. Vercel Observability already times every request, and tracing would
    // add instrumentation to the cold start for data nobody reads.
    tracesSampleRate: 0,
    maxBreadcrumbs: 0,
    beforeSend: scrubErrorReport,
  });
  return true;
}

/**
 * Reports one unexpected server failure. A no-op when monitoring is off. On Vercel the
 * SDK holds the function open with `waitUntil` until the event is sent, so the response
 * is never delayed by the report.
 *
 * @param {unknown} error
 * @param {{ correlationId: string | null, method: string, route: string | undefined }} context
 */
export function reportServerFailure(error, { correlationId, method, route }) {
  if (!Sentry.isInitialized()) return;
  Sentry.captureException(error, {
    tags: { correlationId: correlationId ?? undefined, method, route },
  });
}
