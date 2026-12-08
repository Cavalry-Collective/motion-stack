import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { asValue } from "awilix";

import { buildApp } from "../../../src/app.js";
import { buildTestApp, testEnv, signIn } from "../../helpers/harness.js";

// specs/010-redesign US3 scenarios 4–5, FR-019, contracts/api.md "prompt-suggestions".

const app = await buildTestApp();
after(() => app.close());
const login = async (target) =>
  await signIn(target);
const cookie = await login(app);
const as = (target, targetCookie) => (options) => target.inject({ ...options, headers: { cookie: targetCookie, ...options.headers } });
const authed = as(app, cookie);

const createWorkflow = async (call, payload) =>
  (await call({ method: "POST", url: "/internal/v1/workflows", payload: { name: "Ava", type: "character", ...payload } })).json();
const suggest = (call, workflowId, payload = {}) =>
  call({ method: "POST", url: `/internal/v1/workflows/${workflowId}/prompt-suggestions`, payload });

test("an SDXL LoRA gets tags led by its trigger word", async () => {
  const workflow = await createWorkflow(authed, { trigger_word: "ava_lora", family: "sdxl" });
  const response = await suggest(authed, workflow.id);
  assert.equal(response.statusCode, 200);
  const { prompt } = response.json();
  assert.match(prompt, /^ava_lora, /);
  assert.ok(prompt.split(",").length > 2, "a comma-separated tag list");
});

test("a Flux or Krea LoRA gets one sentence led by its trigger word, for the idea asked for", async () => {
  for (const family of ["flux", "krea"]) {
    const workflow = await createWorkflow(authed, { trigger_word: "ava_lora", family });
    const { prompt } = (await suggest(authed, workflow.id, { idea: "Night" })).json();
    assert.match(prompt, /^ava_lora [a-z]/, family);
    assert.match(prompt, /night/i, `${family} prompt follows the idea`);
  }
});

test("the idea, the family's style and the captions reach the model, and its own leading trigger word is kept once", async () => {
  const prompts = [];
  const model = {
    generateJson: async (prompt, schema, options) => {
      prompts.push({ prompt, schema, options });
      return { prompt: "ava_lora, 1person, night, neon" };
    },
  };
  const own = await buildApp({ env: testEnv(), overrides: { geminiPort: asValue(model) } });
  await own.ready();
  const call = as(own, await login(own));
  try {
    const workflow = await createWorkflow(call, { trigger_word: "ava_lora", family: "sdxl" });
    const { prompt } = (await suggest(call, workflow.id, { idea: "Night" })).json();
    assert.equal(prompt, "ava_lora, 1person, night, neon");
    assert.match(prompts[0].prompt, /Idea: Night/);
    assert.match(prompts[0].prompt, /Style: tags/);
    assert.equal(prompts[0].schema.title, "PromptSuggestion");
    assert.equal(prompts[0].options.tier, "fast");

    // A plain-words description from the creator replaces the idea.
    await suggest(call, workflow.id, { description: "standing in a park at dusk, soft street light" });
    assert.match(prompts[1].prompt, /Description: standing in a park at dusk, soft street light/);
    assert.doesNotMatch(prompts[1].prompt, /Idea:/);

    // A reference photo goes to the model as an image, with its person left out, and the
    // description tweaks it.
    const photo = Buffer.from("fake-jpeg-bytes").toString("base64");
    const withPhoto = await suggest(call, workflow.id, {
      description: "make it night",
      reference_image: { data: photo, content_type: "image/jpeg" },
    });
    assert.equal(withPhoto.statusCode, 200);
    assert.match(prompts[2].prompt, /Copy its pose/);
    assert.match(prompts[2].prompt, /Ignore who is in it/);
    assert.match(prompts[2].prompt, /Description: make it night/);
    assert.equal(prompts[2].options.images.length, 1);
    assert.equal(prompts[2].options.images[0].contentType, "image/jpeg");
    assert.equal(prompts[2].options.images[0].buffer.toString(), "fake-jpeg-bytes");
  } finally {
    await own.close();
  }
});

test("the trigger word is put first when the model leaves it out", async () => {
  const model = { generateJson: async () => ({ prompt: "Standing on a rainy street at night" }) };
  const own = await buildApp({ env: testEnv(), overrides: { geminiPort: asValue(model) } });
  await own.ready();
  const call = as(own, await login(own));
  try {
    const workflow = await createWorkflow(call, { trigger_word: "ava_lora", family: "flux" });
    assert.equal((await suggest(call, workflow.id)).json().prompt, "ava_lora standing on a rainy street at night");
  } finally {
    await own.close();
  }
});

test("a LoRA without a trigger word or a family, an unknown LoRA, and a long idea are refused", async () => {
  const noTrigger = await createWorkflow(authed, { family: "sdxl" });
  const refused = await suggest(authed, noTrigger.id);
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().error.code, "TRIGGER_WORD_REQUIRED");
  assert.ok(refused.json().error.correlationId);

  const noFamily = await createWorkflow(authed, { trigger_word: "ava_lora" });
  assert.equal((await suggest(authed, noFamily.id)).json().error.code, "FAMILY_REQUIRED");

  const missing = await suggest(authed, randomUUID());
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "WORKFLOW_NOT_FOUND");

  const ready = await createWorkflow(authed, { trigger_word: "ava_lora", family: "sdxl" });
  assert.equal((await suggest(authed, ready.id, { idea: "x".repeat(41) })).statusCode, 400);
});
