import assert from "node:assert/strict";
import { after, test } from "node:test";

import { buildTestApp } from "./helpers/harness.js";

// Controller-ring contract test (apps/lora-studio/api/CLAUDE.md "Testing the rings") —
// Fastify's app.inject() exercises the real handler with no listener needed.
const app = await buildTestApp();

after(() => app.close());

test("GET /health returns 200 with a liveness payload", async () => {
  const response = await app.inject({ method: "GET", url: "/health" });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "ok" });
});

test("every response carries a correlation id", async () => {
  const response = await app.inject({ method: "GET", url: "/health" });

  assert.match(response.headers["x-correlation-id"], /[0-9a-f-]{36}/);
});

test("an unknown route answers with the error envelope", async () => {
  const response = await app.inject({ method: "GET", url: "/nope" });

  assert.equal(response.statusCode, 404);
  assert.equal(response.json().error.code, "ROUTE_NOT_FOUND");
  assert.equal(response.json().error.correlationId, response.headers["x-correlation-id"]);
});

test("a Content-Type Fastify has no parser for is a clean 400, not a leaked 415/500", async () => {
  // application/xml matches neither the built-in json nor text/plain parsers, so
  // Fastify's own content-type dispatch rejects it before any route handler runs —
  // even one, like /jobs/:id/terminate, that never reads a body (shared/aspects/errors.js).
  const response = await app.inject({
    method: "POST",
    url: "/internal/v1/auth/login",
    headers: { "content-type": "application/xml" },
    payload: "<not-json/>",
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "MALFORMED_REQUEST");
  assert.equal(response.json().error.correlationId, response.headers["x-correlation-id"]);
});
