import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";

import { TOTP } from "otpauth";
import pg from "pg";
import { runner } from "node-pg-migrate";

import { buildApp } from "../../src/app.js";
import { TEST_MODE_AUTHENTICATOR_SECRET } from "../../src/modules/auth/repo/authenticator-secrets.js";
import { AUTHENTICATOR } from "../../src/modules/auth/domain/two-factor.js";
import { SESSION_COOKIE, SIGN_IN_COOKIE, TRUSTED_DEVICE_COOKIE } from "../../src/shared/aspects/auth.js";
import { loadEnv } from "../../src/shared/aspects/env.js";
import { deriveFileSigKey, signPathname } from "../../src/shared/utils/file-sig.js";
import {
  deriveBlobUploadKey,
  mintBlobUploadToken,
} from "../../src/shared/utils/local-blob-token.js";
import { buildOutputName, defaultParamsFor } from "../../src/modules/training/domain/training-params.js";

const { SEED_CHECKPOINTS } = createRequire(import.meta.url)("../../../db/migrations/1796688000000_create_checkpoints.cjs");

// Repo and controller tests run against the real local Postgres (apps/lora-studio/api/CLAUDE.md
// "Testing the rings"); `pnpm db:up` starts it. Tests own the schema themselves rather
// than depending on a migrate step having been run first.

const MIGRATIONS_GLOB = new URL("../../../db/migrations/*.cjs", import.meta.url).pathname;

const TABLES = [
  "settings",
  "workflows",
  "references",
  "plans",
  "dataset_items",
  "item_versions",
  "training_targets",
  "runs",
  "preview_batches",
  "publishes",
  "jobs",
];

export const TEST_PASSWORD = "test-password-1";

/**
 * Where the suite is allowed to run.
 *
 * `resetDatabase` truncates every table, including `settings` — which holds the sign-in
 * password hash. `pnpm test` loads the developer's own `.env`, so left to itself the
 * suite points at the database the app is running against and wipes it. That is exactly
 * what happened, more than once: the password row vanished mid-session, and because the
 * backend seeds it only at boot, a running server never recovered and sign-in stayed
 * broken until someone restarted it.
 *
 * So the URL is derived rather than trusted: `TEST_DATABASE_URL` when set, otherwise the
 * configured database name with `_test` appended. A caller that passes its own
 * `DATABASE_URL` override is taken at its word — it has already chosen a target.
 *
 * @param {string} configuredUrl
 */
function testDatabaseUrl(configuredUrl) {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;

  const url = new URL(configuredUrl);
  const name = url.pathname.replace(/^\//, "");
  if (!name) throw new Error(`DATABASE_URL names no database: ${configuredUrl}`);
  url.pathname = `/${name}_test`;
  return url.toString();
}

/** @param {Record<string, string>} [overrides] */
export function testEnv(overrides = {}) {
  const source = {
    ...process.env,
    NODE_ENV: "test",
    APP_PASSWORD: TEST_PASSWORD,
    // A developer's .env sets this to save GPU spend locally; the suite asserts the default.
    DEFAULT_DATASET_SIZE: "",
    ...overrides,
  };

  // Only redirect the inherited value. An explicit override is the caller's decision.
  if (source.DATABASE_URL && source.DATABASE_URL === process.env.DATABASE_URL) {
    source.DATABASE_URL = testDatabaseUrl(source.DATABASE_URL);
  }

  if (source.DATABASE_URL === process.env.DATABASE_URL) {
    throw new Error(
      "Refusing to run: the test database resolved to the same database as DATABASE_URL. " +
        "This suite truncates every table. Set TEST_DATABASE_URL to a throwaway database.",
    );
  }

  return loadEnv(source);
}

/**
 * Creates the test database if it is not there yet, so a fresh checkout needs no manual
 * setup step. Runs once; migrations follow.
 *
 * @param {string} databaseUrl
 */
async function ensureDatabaseExists(databaseUrl) {
  const target = new URL(databaseUrl);
  const name = target.pathname.replace(/^\//, "");

  const admin = new URL(databaseUrl);
  admin.pathname = "/postgres";

  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    // CREATE DATABASE cannot run inside a transaction, and has no IF NOT EXISTS.
    await client.query(`CREATE DATABASE "${name}"`);
  } catch (cause) {
    if (cause.code !== "42P04") throw cause; // duplicate_database — already there.
  } finally {
    await client.end();
  }
}

/**
 * @param {string} databaseUrl
 * @param {'up' | 'down'} direction
 * @param {number} [count]
 */
export async function migrate(databaseUrl, direction = "up", count = Infinity) {
  return runner({
    databaseUrl,
    dir: MIGRATIONS_GLOB,
    useGlob: true,
    direction,
    count,
    migrationsTable: "pgmigrations",
    verbose: false,
    log: () => {},
  });
}

let migrated;

export function ensureMigrated(databaseUrl) {
  migrated ??= ensureDatabaseExists(databaseUrl).then(() => migrate(databaseUrl, "up"));
  return migrated;
}

/**
 * Truncates every table so each suite starts from a known, empty database. The checkpoint
 * catalogue goes back to what the migration seeds, since a fresh install ships with it.
 */
export async function resetDatabase(databaseUrl) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      `TRUNCATE ${TABLES.map((table) => `"${table}"`).join(", ")}, "checkpoints" RESTART IDENTITY CASCADE`,
    );
    for (const checkpoint of SEED_CHECKPOINTS) {
      await client.query(
        `INSERT INTO checkpoints (id, display, family, hf_repo, page_url, note, is_base)
         VALUES ($1, $2, $3, $4, $5, $6, true)`,
        [checkpoint.id, checkpoint.display, checkpoint.family, checkpoint.hf_repo, checkpoint.page_url, checkpoint.note],
      );
    }
  } finally {
    await client.end();
  }
}

/**
 * A migrated, empty database plus a booted app whose settings row was just seeded from
 * TEST_PASSWORD.
 */
export async function buildTestApp({ envOverrides } = {}) {
  const env = testEnv(envOverrides);
  await ensureMigrated(env.DATABASE_URL);
  await resetDatabase(env.DATABASE_URL);

  const app = await buildApp({ env });
  await app.ready();
  return app;
}

/** A direct connection for asserting what actually landed in the database. */
export async function withDbClient(databaseUrl, work) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * The exact `upload.token` a local-dir deployment mints for a job (../../src/modules/
 * storage/repo/local-dir.upload-tokens.js) — what a worker gets in place of a Vercel
 * client token, which this deployment has no store to sign. Golden-payload route tests
 * assert against this rather than reading the value back off the submission under test.
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {{ jobId: string, prefix: string }} claims
 */
export function localUploadToken(app, { jobId, prefix }) {
  const { env } = app.container.cradle;
  return mintBlobUploadToken(deriveBlobUploadKey(env.SESSION_SECRET), { jobId, prefix });
}

/**
 * The exact absolute, signed `/internal/v1/files/...` URL `storagePort.url(pathname,
 * { signed: true })` builds for a job input (../../src/modules/storage/repo/
 * local-dir.storage.js) — what a RunPod worker or publish destination gets instead of a
 * relative, unsigned URL. Golden-payload route tests assert job submissions against this
 * rather than hand-rolling the query string.
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {string} pathname
 */
export function signedFileUrl(app, pathname) {
  const { env } = app.container.cradle;
  const key = deriveFileSigKey(env.SESSION_SECRET);
  return `${env.APP_BASE_URL}/internal/v1/files/${pathname}?sig=${signPathname(key, pathname)}`;
}

/** @param {import('light-my-request').Response} response */
export function sessionCookie(response) {
  const header = response.headers["set-cookie"];
  const cookies = Array.isArray(header) ? header : [header];
  return cookies.map((cookie) => cookie.split(";")[0]).join("; ");
}

/** One named cookie from a response, as a `name=value` pair, or null. */
export function cookieFrom(response, name) {
  const cookie = response.cookies.find((entry) => entry.name === name && entry.value !== "");
  return cookie ? `${cookie.name}=${cookie.value}` : null;
}

/**
 * The code a test-mode authenticator shows at `timestamp`. Test mode enrols every
 * authenticator with this one key (add-ons/test-mode/README.md).
 */
export function authenticatorCode(timestamp = Date.now()) {
  return new TOTP({ ...AUTHENTICATOR, secret: TEST_MODE_AUTHENTICATOR_SECRET }).generate({ timestamp });
}

const STEP_MS = AUTHENTICATOR.period * 1000;

/**
 * Sends the current code, then the next step's (inside the drift window) when the
 * current one has already signed in; past both, waits for a fresh step. A code works
 * once, and a suite signs in faster than codes roll over.
 *
 * @param {(code: string) => Promise<import('light-my-request').Response>} send
 */
export async function sendFreshCode(send) {
  for (;;) {
    for (const offset of [0, STEP_MS]) {
      const response = await send(authenticatorCode(Date.now() + offset));
      if (response.statusCode !== 401 || response.json().error.code !== "CODE_ALREADY_USED") return response;
    }
    await sleep(STEP_MS - (Date.now() % STEP_MS) + 50);
  }
}

const trustedDevices = new WeakMap();

/**
 * Signs in through the real two steps and returns the session cookie. The first sign-in
 * on a fresh database enrols the test-mode authenticator; later ones present a code and
 * trust the device, so a suite that signs in often rarely needs a code at all.
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {{ password?: string }} [options]
 */
export async function signIn(app, { password = TEST_PASSWORD } = {}) {
  const trusted = trustedDevices.get(app);
  const login = await app.inject({
    method: "POST",
    url: "/internal/v1/auth/login",
    payload: { password },
    headers: trusted ? { cookie: trusted } : {},
  });
  if (login.statusCode !== 200) throw new Error(`sign-in failed: ${login.statusCode} ${login.body}`);

  const { status } = login.json();
  if (status === "signed-in") return cookieFrom(login, SESSION_COOKIE);
  const cookie = cookieFrom(login, SIGN_IN_COOKIE);

  if (status === "enrolment-required") {
    await app.inject({ method: "POST", url: "/internal/v1/auth/login/enrolment", headers: { cookie } });
    const confirmed = await app.inject({
      method: "POST",
      url: "/internal/v1/auth/login/enrolment/confirm",
      headers: { cookie },
      payload: { code: authenticatorCode() },
    });
    if (confirmed.statusCode !== 200) throw new Error(`enrolment failed: ${confirmed.body}`);
    return cookieFrom(confirmed, SESSION_COOKIE);
  }

  const verified = await sendFreshCode((code) =>
    app.inject({
      method: "POST",
      url: "/internal/v1/auth/login/code",
      headers: { cookie },
      payload: { code, trustDevice: true },
    }),
  );
  if (verified.statusCode !== 200) throw new Error(`code step failed: ${verified.body}`);
  trustedDevices.set(app, cookieFrom(verified, TRUSTED_DEVICE_COOKIE));
  return cookieFrom(verified, SESSION_COOKIE);
}

const MULTIPART_BOUNDARY = "----loraStudioTestBoundary";

/**
 * Hand-builds a single-file multipart/form-data body — app.inject() has no multipart
 * form builder of its own, and pulling in a browser-side FormData polyfill just for
 * tests would be more moving parts than this.
 *
 * @param {{ field: string, filename: string, contentType: string, data: Buffer, fields?: Record<string, string> }} file
 */
export function multipartBody({ field, filename, contentType, data, fields = {} }) {
  const parts = Object.entries(fields).map(
    ([name, value]) => `--${MULTIPART_BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  );
  const head =
    `${parts.join("")}--${MULTIPART_BOUNDARY}\r\n` +
    `Content-Disposition: form-data; name="${field}"; filename="${filename}"\r\n` +
    `Content-Type: ${contentType}\r\n\r\n`;
  const tail = `\r\n--${MULTIPART_BOUNDARY}--\r\n`;
  return Buffer.concat([Buffer.from(head), data, Buffer.from(tail)]);
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {string} cookie
 * @param {string} url
 * @param {{ field: string, filename: string, contentType: string, data: Buffer, fields?: Record<string, string> }} file
 */
export function uploadFile(app, cookie, url, file) {
  return app.inject({
    method: "POST",
    url,
    headers: { cookie, "content-type": `multipart/form-data; boundary=${MULTIPART_BOUNDARY}` },
    payload: multipartBody(file),
  });
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {string} cookie
 * @param {string} url
 * @param {{ field: string, filename: string, contentType: string, data: Buffer }[]} files
 */
export function uploadFiles(app, cookie, url, files) {
  const parts = files.flatMap(({ field, filename, contentType, data }) => [
    `--${MULTIPART_BOUNDARY}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
    data,
    "\r\n",
  ]);
  const payload = Buffer.concat(
    [...parts, `--${MULTIPART_BOUNDARY}--\r\n`].map((chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))),
  );

  return app.inject({
    method: "POST",
    url,
    headers: { cookie, "content-type": `multipart/form-data; boundary=${MULTIPART_BOUNDARY}` },
    payload,
  });
}

/** A Civitai-only checkpoint, for the paths that splice the Civitai token onto its URL. */
export const EXAMPLE_CIVITAI_CHECKPOINT = {
  id: "example-civitai-checkpoint",
  display: "Example Civitai checkpoint",
  family: "sdxl",
  hfRepo: null,
  downloadUrl: "https://civitai.com/api/download/models/100001",
  pageUrl: "https://civitai.com/models/100000",
  note: null,
  base: false,
};

/** Adds a checkpoint to the catalogue, as an operator would in Settings → Checkpoints. */
export function addCatalogueCheckpoint(app, checkpoint) {
  return app.container.cradle.checkpointsRepo.insert(checkpoint);
}

/**
 * A second training target, stored the way a LoRA from before the one-checkpoint rule
 * holds it. The API now replaces a target rather than
 * adding one, so the paths that still serve several targets are reached through the repo.
 */
export async function addLegacyTarget(app, { workflowId, workflowName, checkpointId }) {
  const checkpoint = await app.container.cradle.checkpointsRepo.findById(checkpointId);
  return app.container.cradle.trainingTargetsRepo.insert({
    workflowId,
    family: checkpoint.family,
    checkpointId: checkpoint.id,
    checkpointDisplay: checkpoint.display,
    params: defaultParamsFor(checkpoint.family),
    outputName: buildOutputName({ workflowName, family: checkpoint.family }),
  });
}
