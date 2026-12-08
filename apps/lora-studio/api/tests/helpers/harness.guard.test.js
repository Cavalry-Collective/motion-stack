import assert from "node:assert/strict";
import { test } from "node:test";

import { testEnv } from "./harness.js";

// The suite truncates every table, `settings` included — and that table holds the
// sign-in password hash. Running it against the developer's own database wipes the
// password out from under a running backend, which seeds it only at boot. These guard
// that the suite can never point there again.

test("the suite runs against a *_test database, never the configured one", () => {
  const configured = process.env.DATABASE_URL;
  assert.ok(configured, "this test needs DATABASE_URL set, as pnpm test provides");

  const env = testEnv();
  assert.notEqual(env.DATABASE_URL, configured);
  assert.match(new URL(env.DATABASE_URL).pathname, /_test$/);
});

test("the redirect keeps everything about the connection except the database name", () => {
  const configured = new URL(process.env.DATABASE_URL);
  const used = new URL(testEnv().DATABASE_URL);

  assert.equal(used.host, configured.host);
  assert.equal(used.username, configured.username);
  assert.equal(
    used.pathname,
    `${configured.pathname}_test`,
    "only the database name should differ",
  );
});

test("an explicit override is taken at its word", () => {
  const chosen = "postgresql://postgres:postgres@localhost:5432/somewhere_else";
  assert.equal(testEnv({ DATABASE_URL: chosen }).DATABASE_URL, chosen);
});

test("TEST_DATABASE_URL wins when it is set", () => {
  const previous = process.env.TEST_DATABASE_URL;
  process.env.TEST_DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/named_test";
  try {
    assert.equal(
      testEnv().DATABASE_URL,
      "postgresql://postgres:postgres@localhost:5432/named_test",
    );
  } finally {
    if (previous === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = previous;
  }
});

test("a TEST_DATABASE_URL pointing back at the real database is refused", () => {
  const previous = process.env.TEST_DATABASE_URL;
  process.env.TEST_DATABASE_URL = process.env.DATABASE_URL;
  try {
    assert.throws(() => testEnv(), /Refusing to run/);
  } finally {
    if (previous === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = previous;
  }
});
