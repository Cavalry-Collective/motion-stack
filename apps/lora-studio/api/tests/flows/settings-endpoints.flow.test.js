import assert from "node:assert/strict";
import { after, test } from "node:test";

import { buildApp } from "../../src/app.js";
import { buildTestApp, sessionCookie, signIn, TEST_PASSWORD, testEnv, withDbClient } from "../helpers/harness.js";

// Flow: an operator configures Settings and checks endpoints (specs/test-flows.md, flow 4).
// One test, one ordered step per action, over HTTP against the real app, a real database
// and the test-mode stub RunPod. NODE_ENV=test resolves the stub admin/runpod ports with a
// squeezed poll budget (src/container.js), so the drain/restore sequence runs fast.
// How each provider probe talks to its API is proved in
// modules/settings/token-probes.test.js; the RunPod admin adapter in
// modules/runpod/rest-runpod-admin.test.js.

const env = testEnv();
const app = await buildTestApp({ envOverrides: { RUNPOD_ENDPOINT_LORA_TRAIN: "ep-train-test" } });
after(() => app.close());

const login = (password) =>
  app.inject({ method: "POST", url: "/internal/v1/auth/login", payload: { password } });
const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });

const readSettingsRow = () =>
  withDbClient(env.DATABASE_URL, async (client) => {
    const { rows } = await client.query(
      "SELECT tokens_encrypted, endpoints, defaults, password_hash FROM settings",
    );
    return rows[0];
  });

const patchSettings = (payload) => authed({ method: "PATCH", url: "/internal/v1/settings", payload });

test("An operator configures Settings and checks endpoints", async (t) => {
  await t.test("settings are seeded once from APP_PASSWORD and the seed is idempotent", async () => {
    const row = await readSettingsRow();

    assert.ok(row.password_hash.startsWith("$2"), "expected a bcrypt hash");
    assert.deepEqual(row.tokens_encrypted, {});

    // Booting again against the seeded database is the "every boot after the first" path:
    // it must not add a second row or re-hash the password.
    const second = await buildApp({ env });
    await second.ready();
    const rows = await withDbClient(env.DATABASE_URL, async (client) =>
      client.query("SELECT password_hash FROM settings").then((result) => result.rows),
    );
    await second.close();

    assert.equal(rows.length, 1);
    assert.equal(rows[0].password_hash, row.password_hash);
  });

  await t.test("every provider answers { ok, detail, reason }, and an unsaved token is a result rather than an error", async () => {
    for (const name of ["runpod", "gemini", "civitai", "tensorart"]) {
      const response = await authed({ method: "POST", url: `/internal/v1/settings/tokens/${name}/test` });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(Object.keys(response.json()).sort(), ["detail", "ok", "reason"]);
      assert.equal(response.json().ok, false, "nothing is saved yet, so nothing can pass");
      assert.equal(response.json().reason, "missing");
      assert.match(response.json().detail, /No .* token is saved yet\./);
    }

    const unknown = await authed({ method: "POST", url: "/internal/v1/settings/tokens/huggingface/test" });
    assert.equal(unknown.statusCode, 400);
    assert.equal(unknown.json().error.code, "VALIDATION_FAILED");
  });

  await t.test("a token round-trips through encryption and comes back masked, never in the clear", async () => {
    const patched = await patchSettings({
      tokens: { runpod: "rp_live_secret_9c41", gemini: "AIzaSy_secret_7f2a" },
      endpoints: { qwen_edit: "ep-qwen", lora_train: "ep-train", preview: "ep-preview" },
      defaults: { edit_model: "qwen-image-edit-2511-fp8", dataset_size: 30 },
    });

    assert.equal(patched.statusCode, 200);
    assert.deepEqual(patched.json().tokens.runpod, { present: true, last4: "9c41", source: "settings" });
    assert.deepEqual(patched.json().tokens.tensorart, { present: false, last4: null, source: null });
    assert.deepEqual(patched.json().endpoints.preview, { value: "ep-preview", source: "settings" });
    assert.equal(patched.json().defaults.dataset_size, 30);

    const row = await readSettingsRow();
    const stored = JSON.stringify(row.tokens_encrypted);
    assert.ok(!stored.includes("rp_live_secret_9c41"), "token must not be stored in the clear");
    assert.ok(!stored.includes("AIzaSy_secret_7f2a"), "token must not be stored in the clear");
    assert.ok(row.tokens_encrypted.runpod.iv && row.tokens_encrypted.runpod.tag);

    const fetched = await authed({ method: "GET", url: "/internal/v1/settings" });
    assert.equal(fetched.statusCode, 200);
    assert.deepEqual(fetched.json().tokens.gemini, { present: true, last4: "7f2a", source: "settings" });
    assert.ok(!fetched.payload.includes("rp_live_secret_9c41"));
  });

  await t.test("a saved token tests ok and the result never echoes the secret", async () => {
    await patchSettings({ tokens: { civitai: "civitai-key-abcd" } });

    const saved = await authed({ method: "POST", url: "/internal/v1/settings/tokens/civitai/test" });
    assert.equal(saved.json().ok, true);
    assert.ok(
      !saved.json().detail.includes("civitai-key-abcd"),
      "a test result never echoes the secret it tested",
    );
  });

  await t.test("a blank token keeps the stored one; an explicit null clears it", async () => {
    const blanked = await patchSettings({ tokens: { civitai: "" } });
    assert.deepEqual(blanked.json().tokens.civitai, { present: true, last4: "abcd", source: "settings" });

    const cleared = await patchSettings({ tokens: { civitai: null } });
    // Clearing the stored blob falls through to the env bootstrap key when one is set
    // (CIVITAI_TOKEN in this suite's .env), otherwise the token is fully absent.
    const civitai = cleared.json().tokens.civitai;
    if (process.env.CIVITAI_TOKEN) {
      assert.equal(civitai.present, true);
      assert.equal(civitai.source, "env");
      assert.equal(civitai.last4, process.env.CIVITAI_TOKEN.slice(-4));
    } else {
      assert.deepEqual(civitai, { present: false, last4: null, source: null });
    }
  });

  await t.test("a partial patch leaves the sections it does not mention alone", async () => {
    await patchSettings({ endpoints: { qwen_edit: "ep-a", preview: "ep-b" } });
    const patched = await patchSettings({ defaults: { save_every: 2 } });

    assert.deepEqual(patched.json().endpoints.qwen_edit, { value: "ep-a", source: "settings" });
    assert.equal(patched.json().defaults.save_every, 2);
  });

  await t.test("a save that moves only save every N epochs is checked against the stored epochs", async () => {
    assert.equal((await patchSettings({ defaults: { training_params_sdxl: { epochs: 6 } } })).statusCode, 200);

    const tooLarge = await patchSettings({ defaults: { training_params_sdxl: { save_every: 8 } } });
    assert.equal(tooLarge.statusCode, 400);
    assert.equal(tooLarge.json().error.code, "VALIDATION_FAILED");
    assert.deepEqual(
      tooLarge.json().error.details.map((detail) => detail.field),
      ["defaults.training_params_sdxl.save_every"],
    );
    assert.equal((await readSettingsRow()).defaults.training_params_sdxl.save_every, undefined, "nothing was stored");

    const fits = await patchSettings({ defaults: { training_params_sdxl: { save_every: 3 } } });
    assert.equal(fits.statusCode, 200);
    assert.equal(fits.json().defaults.training_params_sdxl.save_every, 3);
    // Reset to recommended needs the recommendation even after the operator saved their own.
    assert.equal(fits.json().recommended.training_params_sdxl.epochs, 10);
  });

  await t.test("clearing a stored endpoint id with null falls back to its env var, if one is set", async () => {
    await patchSettings({ endpoints: { preview: "ep-override" } });
    const cleared = await patchSettings({ endpoints: { preview: null } });

    const preview = cleared.json().endpoints.preview;
    if (process.env.RUNPOD_ENDPOINT_PREVIEW) {
      assert.equal(preview.source, "env");
      assert.equal(preview.value, process.env.RUNPOD_ENDPOINT_PREVIEW);
    } else {
      assert.deepEqual(preview, { value: null, source: null });
    }
  });

  await t.test("settings say which connections are ready, and test mode's stubs count as ready", async () => {
    const response = await authed({ method: "GET", url: "/internal/v1/settings" });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().connections, { runpod: true, planner: true, plannerProvider: "grok" });
  });

  await t.test("endpoint health answers for every kind at once, with the counts it read", async () => {
    const response = await authed({ method: "GET", url: "/internal/v1/runpod/endpoints/health" });

    assert.equal(response.statusCode, 200);
    const { data } = response.json();
    assert.deepEqual(
      data.map((row) => row.kind),
      ["qwen_edit", "lora_train", "preview"],
    );
    // The stub always reports one running worker and an empty queue (../repo/stub-runpod.js).
    assert.equal(data[0].state, "working");
    assert.equal(data[0].workers.running, 1);
    assert.equal(data[0].queue.inQueue, 0);
  });

  await t.test("the RunPod balance answers with the account's credit and current spend", async () => {
    const response = await authed({ method: "GET", url: "/internal/v1/runpod/balance" });

    assert.equal(response.statusCode, 200);
    const { data } = response.json();
    assert.equal(typeof data.balance, "number");
    assert.equal(typeof data.spendPerHour, "number");
  });

  await t.test("workers lists the pool with its maximum, queue and each worker's state", async () => {
    const response = await authed({ method: "GET", url: "/internal/v1/runpod/preview/workers" });

    assert.equal(response.statusCode, 200);
    const { data } = response.json();
    assert.equal(data.kind, "preview");
    assert.ok(data.endpointId);
    assert.equal(typeof data.workersMax, "number");
    assert.deepEqual(data.queue, { inQueue: 0, inProgress: 0 });
    assert.equal(data.canTerminateWorker, false);
    assert.deepEqual(
      data.workers.map((worker) => [worker.id, worker.status, worker.dataCenter, worker.job]),
      [
        ["stub-worker-running", "running", "US-TX-3", null],
        ["stub-worker-idle", "idle", "EU-RO-1", null],
      ],
    );
    assert.equal(typeof data.workers[0].uptimeSeconds, "number");
  });

  await t.test("a pool's maximum is set within 0 to 10, and anything else is a 400", async () => {
    const patch = (payload) => authed({ method: "PATCH", url: "/internal/v1/runpod/lora_train", payload });

    const set = await patch({ workers_max: 4 });
    assert.equal(set.statusCode, 200);
    assert.deepEqual(set.json(), { data: { workersMax: 4 } });
    const listed = await authed({ method: "GET", url: "/internal/v1/runpod/lora_train/workers" });
    assert.equal(listed.json().data.workersMax, 4, "the stub endpoint now reports the new maximum");
    const settings = await app.container.cradle.settingsRepo.find();
    assert.equal(settings.workerLimits.lora_train, 4, "the owner's choice becomes the pool's intended limit");

    for (const payload of [{ workers_max: 11 }, { workers_max: -1 }, { workers_max: 1.5 }, {}]) {
      const refused = await patch(payload);
      assert.equal(refused.statusCode, 400, JSON.stringify(payload));
      assert.equal(refused.json().error.code, "VALIDATION_FAILED");
    }
  });

  await t.test("reset-workers drains and restores the stub endpoint, returning the cycle result", async () => {
    const response = await authed({ method: "POST", url: "/internal/v1/runpod/qwen_edit/reset-workers" });

    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.ok(body.endpointId, "the stub resolves an endpoint id from the test env's bootstrap value");
    assert.equal(typeof body.workersMaxRestored, "number");
    assert.equal(typeof body.drainConfirmed, "boolean");
  });

  await t.test("purging a pool's queue answers how many jobs it removed", async () => {
    const response = await authed({ method: "POST", url: "/internal/v1/runpod/qwen_edit/purge-queue" });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { data: { removed: 0 } });
  });

  await t.test("stopping one worker is a 409 while RunPod does not support it", async () => {
    const response = await authed({
      method: "POST",
      url: "/internal/v1/runpod/preview/workers/stub-worker-idle/terminate",
    });

    assert.equal(response.statusCode, 409);
    assert.equal(response.json().error.code, "WORKER_TERMINATE_UNSUPPORTED");
  });

  await t.test("an unknown endpoint kind is a 400, not a 502 from the endpoint resolver", async () => {
    for (const [method, url] of [
      ["POST", "/internal/v1/runpod/not_a_real_kind/reset-workers"],
      ["GET", "/internal/v1/runpod/nope/workers"],
      ["POST", "/internal/v1/runpod/nope/purge-queue"],
      ["PATCH", "/internal/v1/runpod/nope"],
    ]) {
      const response = await authed({ method, url, payload: method === "PATCH" ? { workers_max: 1 } : undefined });
      assert.equal(response.statusCode, 400, `${method} ${url}`);
    }
  });

  await t.test("checkpoints are added, moved to base, and deleted only when nothing depends on them", async () => {
    const checkpointsUrl = "/internal/v1/settings/checkpoints";
    const list = async () => (await authed({ method: "GET", url: checkpointsUrl })).json().data;
    const baseOf = async (family) => (await list()).find((checkpoint) => checkpoint.family === family && checkpoint.base)?.id;

    assert.deepEqual((await list()).map((checkpoint) => checkpoint.id).sort(), ["flux-1-dev", "flux-1-krea-dev", "sdxl-1.0"]);

    const fineTune = {
      id: "example-civitai-checkpoint",
      display: "Example fine-tune",
      family: "sdxl",
      download_url: "https://civitai.com/api/download/models/100001",
      page_url: "https://civitai.com/models/100000",
      note: "",
    };
    for (const [body, code] of [
      [{ ...fineTune, id: "Not A Slug" }, "VALIDATION_FAILED"],
      [{ ...fineTune, family: "h3" }, "VALIDATION_FAILED"],
      [{ ...fineTune, page_url: "http://civitai.com/models/100000" }, "VALIDATION_FAILED"],
      [{ ...fineTune, hf_repo: "example/repo" }, "CHECKPOINT_SOURCE_INVALID"],
      [{ ...fineTune, download_url: null }, "CHECKPOINT_SOURCE_INVALID"],
      [{ ...fineTune, download_url: "http://civitai.com/api/download/models/100001" }, "CHECKPOINT_SOURCE_INVALID"],
    ]) {
      const refused = await authed({ method: "POST", url: checkpointsUrl, payload: body });
      assert.equal(refused.statusCode, 400, JSON.stringify(body));
      assert.equal(refused.json().error.code, code, JSON.stringify(body));
    }

    const created = await authed({ method: "POST", url: checkpointsUrl, payload: fineTune });
    assert.equal(created.statusCode, 201);
    assert.equal(created.json().note, null, "a blank note is stored as none");
    assert.equal(created.json().base, false);
    const taken = await authed({ method: "POST", url: checkpointsUrl, payload: fineTune });
    assert.equal(taken.statusCode, 409);
    assert.equal(taken.json().error.code, "CHECKPOINT_EXISTS");

    // Marking it as base takes the base from SDXL 1.0, in one change.
    const { id, ...fields } = fineTune;
    const promoted = await authed({ method: "PUT", url: `${checkpointsUrl}/${id}`, payload: { ...fields, is_base: true } });
    assert.equal(promoted.statusCode, 200);
    assert.equal(await baseOf("sdxl"), id);
    const picker = (await authed({ method: "GET", url: "/internal/v1/checkpoints" })).json().data;
    assert.equal(picker.find((checkpoint) => checkpoint.base && checkpoint.family === "sdxl").id, id);

    // The base only moves: it cannot be deleted, unmarked or moved to another family.
    for (const attempt of [
      { method: "DELETE", url: `${checkpointsUrl}/${id}` },
      { method: "PUT", url: `${checkpointsUrl}/${id}`, payload: { ...fields, is_base: false } },
      { method: "PUT", url: `${checkpointsUrl}/${id}`, payload: { ...fields, family: "flux", is_base: true } },
    ]) {
      const refused = await authed(attempt);
      assert.equal(refused.statusCode, 409, `${attempt.method} ${JSON.stringify(attempt.payload)}`);
      assert.equal(refused.json().error.code, "CHECKPOINT_IS_BASE");
    }

    const sdxlBase = (await list()).find((checkpoint) => checkpoint.id === "sdxl-1.0");
    const restored = await authed({
      method: "PUT",
      url: `${checkpointsUrl}/sdxl-1.0`,
      payload: { display: sdxlBase.display, family: "sdxl", hf_repo: sdxlBase.hfRepo, page_url: sdxlBase.pageUrl, note: null, is_base: true },
    });
    assert.equal(restored.statusCode, 200);
    assert.equal(await baseOf("sdxl"), "sdxl-1.0");

    // A training target keeps its checkpoint id, so a checkpoint in use stays.
    await withDbClient(env.DATABASE_URL, async (client) => {
      const { rows } = await client.query(
        `INSERT INTO workflows (name, trigger_word, type, family) VALUES ('Uses fine-tune', 'usesft', 'character', 'sdxl') RETURNING id`,
      );
      await client.query(`INSERT INTO training_targets (workflow_id, family, checkpoint_id) VALUES ($1, 'sdxl', $2)`, [rows[0].id, id]);
    });
    const inUse = await authed({ method: "DELETE", url: `${checkpointsUrl}/${id}` });
    assert.equal(inUse.statusCode, 409);
    assert.equal(inUse.json().error.code, "CHECKPOINT_IN_USE");
    await withDbClient(env.DATABASE_URL, (client) => client.query(`DELETE FROM workflows WHERE name = 'Uses fine-tune'`));

    const deleted = await authed({ method: "DELETE", url: `${checkpointsUrl}/${id}` });
    assert.equal(deleted.statusCode, 204);
    assert.ok(!(await list()).some((checkpoint) => checkpoint.id === id));
    const gone = await authed({ method: "DELETE", url: `${checkpointsUrl}/${id}` });
    assert.equal(gone.statusCode, 404);
    assert.equal(gone.json().error.code, "CHECKPOINT_NOT_FOUND");
  });

  await t.test("every settings and endpoint route needs a session", async () => {
    for (const [method, url] of [
      ["GET", "/internal/v1/settings"],
      ["GET", "/internal/v1/settings/checkpoints"],
      ["POST", "/internal/v1/settings/checkpoints"],
      ["PUT", "/internal/v1/settings/checkpoints/sdxl-1.0"],
      ["DELETE", "/internal/v1/settings/checkpoints/sdxl-1.0"],
      ["POST", "/internal/v1/settings/tokens/runpod/test"],
      ["GET", "/internal/v1/runpod/endpoints/health"],
      ["GET", "/internal/v1/runpod/balance"],
      ["GET", "/internal/v1/runpod/preview/workers"],
      ["POST", "/internal/v1/runpod/qwen_edit/reset-workers"],
    ]) {
      const response = await app.inject({ method, url });
      assert.equal(response.statusCode, 401, `${method} ${url}`);
    }
  });

  await t.test("changing the password rejects a wrong current one and re-gates on the new one", async () => {
    const change = (payload) => authed({ method: "POST", url: "/internal/v1/settings/password", payload });

    const wrongCurrent = await change({ current: "not-the-password", next: "second-password-2" });
    assert.equal(wrongCurrent.statusCode, 401);
    assert.equal(wrongCurrent.json().error.code, "INVALID_PASSWORD");

    const tooShort = await change({ current: TEST_PASSWORD, next: "short" });
    assert.equal(tooShort.statusCode, 400);
    assert.equal(tooShort.json().error.code, "VALIDATION_FAILED");
    assert.equal((await login(TEST_PASSWORD)).statusCode, 200, "a rejected change stores nothing");

    const changed = await change({ current: TEST_PASSWORD, next: "second-password-2" });
    assert.equal(changed.statusCode, 204);

    assert.equal((await login(TEST_PASSWORD)).statusCode, 401);
    assert.equal((await login("second-password-2")).statusCode, 200);

    // The change re-issued this session in the new epoch, so it carries on.
    const restored = await app.inject({
      method: "POST",
      url: "/internal/v1/settings/password",
      headers: { cookie: sessionCookie(changed) },
      payload: { current: "second-password-2", next: TEST_PASSWORD },
    });
    assert.equal(restored.statusCode, 204);
  });
});
