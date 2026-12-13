import assert from "node:assert/strict";
import { test } from "node:test";

import { loadEnv } from "../../src/shared/aspects/env.js";

const requiredEnv = {
  DATABASE_URL: "postgresql://owner:secret@db.example/neondb",
  SESSION_SECRET: "x".repeat(32),
  APP_BASE_URL: "http://localhost:4000",
};

test("LORA_DATABASE_URL, when set, is the database; empty or unset falls back to DATABASE_URL", () => {
  const ownLogin = "postgresql://lora_studio:secret@db.example/lora_studio";
  assert.equal(loadEnv({ ...requiredEnv, LORA_DATABASE_URL: ownLogin }).DATABASE_URL, ownLogin);
  assert.equal(loadEnv({ ...requiredEnv, LORA_DATABASE_URL: "" }).DATABASE_URL, requiredEnv.DATABASE_URL);
  assert.equal(loadEnv(requiredEnv).DATABASE_URL, requiredEnv.DATABASE_URL);
});

test("test mode is refused on Vercel, where it would swap real providers for stubs", () => {
  const deployed = { ...requiredEnv, NODE_ENV: "production", VERCEL: "1" };
  assert.throws(() => loadEnv({ ...deployed, TEST_MODE_SIGNAL: "1" }), /TEST_MODE_SIGNAL/);
  assert.equal(loadEnv(deployed).TEST_MODE_SIGNAL, undefined);
});

test("DEV_AUTO_SIGN_IN is accepted on a local machine, with or without test mode, and never on Vercel", () => {
  const local = { ...requiredEnv, NODE_ENV: "development", TEST_MODE_SIGNAL: "1", DEV_AUTO_SIGN_IN: "1" };
  assert.equal(loadEnv(local).DEV_AUTO_SIGN_IN, "1");
  assert.equal(loadEnv({ ...local, TEST_MODE_SIGNAL: "" }).DEV_AUTO_SIGN_IN, "1");
  assert.throws(() => loadEnv({ ...local, VERCEL: "1" }), /DEV_AUTO_SIGN_IN/);
  assert.throws(() => loadEnv({ ...local, NODE_ENV: "production" }), /DEV_AUTO_SIGN_IN/);
  assert.equal(loadEnv({ ...requiredEnv, NODE_ENV: "development" }).DEV_AUTO_SIGN_IN, undefined);
});
