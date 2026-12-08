import assert from "node:assert/strict";
import { test } from "node:test";

import * as Sentry from "@sentry/node";

import { initErrorMonitoring, scrubErrorReport } from "../../src/shared/aspects/error-monitoring.js";
import { loadEnv } from "../../src/shared/aspects/env.js";

const requiredEnv = {
  DATABASE_URL: "postgresql://localhost/test",
  SESSION_SECRET: "x".repeat(32),
  APP_BASE_URL: "http://localhost:4000",
};

test("monitoring stays off without a DSN", () => {
  assert.equal(initErrorMonitoring({ NODE_ENV: "test" }), false);
  assert.equal(Sentry.isInitialized(), false);
});

test("the DSN is read from SENTRY_DSN or the Vercel integration's NEXT_PUBLIC_SENTRY_DSN", () => {
  const dsn = "https://public@o1.ingest.us.sentry.io/2";
  assert.equal(loadEnv({ ...requiredEnv, NEXT_PUBLIC_SENTRY_DSN: dsn }).SENTRY_DSN, dsn);
  assert.equal(loadEnv({ ...requiredEnv, SENTRY_DSN: dsn, NEXT_PUBLIC_SENTRY_DSN: "" }).SENTRY_DSN, dsn);
  assert.equal(loadEnv({ ...requiredEnv, SENTRY_DSN: "" }).SENTRY_DSN, undefined);
});

test("a report loses the session, credentials and request body before it is sent", () => {
  const scrubbed = scrubErrorReport({
    request: {
      url: "https://api.example/internal/v1/settings?token=abc123",
      cookies: { session: "signed-session" },
      data: { civitaiToken: "civitai-secret" },
      query_string: "token=abc123",
      headers: {
        cookie: "session=signed-session",
        authorization: "Bearer runpod-key",
        "x-test-mode-token": "signal",
        "user-agent": "Safari",
      },
    },
    breadcrumbs: [{ message: "GET https://civitai.com/api/download?token=abc123" }],
    exception: { values: [{ type: "Error", value: "download failed: ?token=abc123&type=Model" }] },
  });

  assert.equal(scrubbed.request.cookies, undefined);
  assert.equal(scrubbed.request.data, undefined);
  assert.equal(scrubbed.request.query_string, undefined);
  assert.deepEqual(scrubbed.request.headers, { "user-agent": "Safari" });
  assert.equal(scrubbed.request.url, "https://api.example/internal/v1/settings?token=[redacted]");
  assert.equal(scrubbed.breadcrumbs, undefined);
  assert.equal(scrubbed.exception.values[0].value, "download failed: ?token=[redacted]&type=Model");
});
