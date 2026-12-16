import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { buildTestApp, uploadFile, signIn } from "../../helpers/harness.js";

// Controller-ring contract tests for a plan composed by recipe.
// The planner is the fixture; expansion runs against the in-process RunPod stub so the
// "locked after expand" rule is exercised for real.

const app = await buildTestApp({
  envOverrides: { APP_BASE_URL: "https://studio.test", RUNPOD_ENDPOINT_QWEN_EDIT: "ep-qwen-test" },
});
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });

const createWorkflow = async (overrides = {}) =>
  (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Juno — character v1", trigger_word: "jun0", type: "character", family: "flux", ...overrides },
    })
  ).json();

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const addReference = (workflowId) =>
  uploadFile(app, cookie, `/internal/v1/workflows/${workflowId}/references`, {
    field: "file",
    filename: "ref_1.png",
    contentType: "image/png",
    data: png,
  });

const patchPlan = (workflowId, payload) =>
  authed({ method: "PATCH", url: `/internal/v1/workflows/${workflowId}/plan`, payload });
const patchSlot = (workflowId, slotId, payload) =>
  authed({ method: "PATCH", url: `/internal/v1/workflows/${workflowId}/plan/slots/${slotId}`, payload });
const deleteSlot = (workflowId, slotId) =>
  authed({ method: "DELETE", url: `/internal/v1/workflows/${workflowId}/plan/slots/${slotId}` });
const generate = (workflowId, payload = {}) =>
  authed({ method: "POST", url: `/internal/v1/workflows/${workflowId}/plan`, payload });

const bandCounts = (plan) =>
  ["close", "bust", "body"].map((band) => plan.slots.filter((slot) => slot.band === band).length);

test("PATCH plan {recipe} composes a set across three bands, sized by the LoRA's effort", async () => {
  const flux = await createWorkflow();
  const response = await patchPlan(flux.id, { recipe: {} });
  assert.equal(response.statusCode, 200);

  const plan = response.json();
  assert.deepEqual(plan.recipe, { size: "standard" });
  assert.equal(plan.slots.length, 16);
  assert.equal(plan.imageCount, 16);
  assert.deepEqual(bandCounts(plan), [6, 6, 4]);
  assert.deepEqual(plan.slots.map((slot) => slot.slot_id).slice(0, 3), ["S01", "S02", "S03"]);
  // Every slot is structured, owed an instruction, and labelled the way the planner reads.
  assert.ok(plan.slots.every((slot) => slot.attributes && slot.defaults && slot.tuned === false));
  assert.ok(plan.slots.every((slot) => slot.needs_instruction === true && slot.instruction === ""));
  assert.equal(plan.slots[0].label, "shot distance: face · viewpoint: front · context: plain studio backdrop · expression: neutral");
  // A client from before the fixed mix still sends Focus; it composes the same set.
  const legacy = (await patchPlan(flux.id, { recipe: { focus: 0 } })).json();
  assert.deepEqual(bandCounts(legacy), [6, 6, 4]);
  assert.deepEqual(legacy.recipe, { size: "standard" });
  // The derived axes keep Review's grouping and the planner prompt honest.
  assert.deepEqual(plan.axes[0], { name: "shot distance", values: ["face", "bust", "full-body"] });

  // Every family starts at Standard. Effort is the LoRA's, set on Subject: Max widens the
  // composed set at once.
  const sdxl = await createWorkflow({ family: "sdxl", trigger_word: "k1rasdxl" });
  assert.equal(sdxl.effort, "standard");
  assert.equal((await patchPlan(sdxl.id, { recipe: {} })).json().slots.length, 16);
  const raised = await authed({ method: "PATCH", url: `/internal/v1/workflows/${sdxl.id}`, payload: { effort: "max" } });
  assert.equal(raised.json().effort, "max");
  const larger = (await authed({ method: "GET", url: `/internal/v1/workflows/${sdxl.id}` })).json().plan;
  assert.equal(larger.slots.length, 24);
  assert.deepEqual(bandCounts(larger), [9, 9, 6]);
  assert.deepEqual(larger.recipe, { size: "max" });
  assert.equal((await patchPlan(sdxl.id, { recipe: {} })).json().slots.length, 24, "a recompose keeps the size");
  assert.equal((await patchPlan(sdxl.id, { recipe: { size: "max" } })).statusCode, 400, "the plan no longer takes a size of its own");
  assert.equal((await authed({ method: "PATCH", url: `/internal/v1/workflows/${sdxl.id}`, payload: { effort: "huge" } })).statusCode, 400);

  const missing = await patchPlan(randomUUID(), { recipe: {} });
  assert.equal(missing.statusCode, 404);
});

test("a deployment can start every new plan at another size, and a creator's choice still wins", async () => {
  const local = await buildTestApp({ envOverrides: { DEFAULT_DATASET_SIZE: "low" } });
  try {
    const localCookie = await signIn(local);
    const call = (options) => local.inject({ ...options, headers: { cookie: localCookie } });
    const created = (
      await call({
        method: "POST",
        url: "/internal/v1/workflows",
        payload: { name: "Juno — low", trigger_word: "jun0", type: "character", family: "flux" },
      })
    ).json();
    const plan = (await call({ method: "PATCH", url: `/internal/v1/workflows/${created.id}/plan`, payload: { recipe: {} } })).json();
    assert.deepEqual(plan.recipe, { size: "low" });
    assert.equal(plan.slots.length, 12);
    await call({ method: "PATCH", url: `/internal/v1/workflows/${created.id}`, payload: { effort: "standard" } });
    const chosen = (await call({ method: "GET", url: `/internal/v1/workflows/${created.id}` })).json().plan;
    assert.equal(chosen.slots.length, 16);
  } finally {
    await local.close();
  }
});

test("a tuned slot survives an effort change, and reset hands it back to the mix", async () => {
  const workflow = await createWorkflow();
  // Tune the last close-up — the first one a smaller size would take.
  const balanced = (await patchPlan(workflow.id, { recipe: {} })).json();
  const last = balanced.slots.filter((slot) => slot.band === "close").at(-1);
  const tuned = await patchSlot(workflow.id, last.slot_id, { attributes: { expression: "smile", viewpoint: "profile left" } });
  assert.equal(tuned.statusCode, 200);
  const tunedSlot = tuned.json().slots.find((slot) => slot.slot_id === last.slot_id);
  assert.equal(tunedSlot.tuned, true);
  assert.deepEqual(tunedSlot.attributes, { viewpoint: "profile left", context: "beach at golden hour", expression: "smile" });
  assert.equal(tunedSlot.label, "shot distance: face · viewpoint: profile left · context: beach at golden hour · expression: smile");
  assert.equal(tunedSlot.instruction, "");
  assert.equal(tunedSlot.needs_instruction, true);

  await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { effort: "low" } });
  const moved = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })).json().plan;
  // Low's four close-ups: the tuned one stays, and an untouched one makes room for it.
  assert.deepEqual(bandCounts(moved), [4, 5, 3]);
  const close = moved.slots.filter((slot) => slot.band === "close");
  assert.deepEqual(close.map((slot) => slot.tuned), [false, false, false, true]);
  assert.equal(close[3].attributes.expression, "smile");

  // Reset one slot, then reset every tuned slot through the recipe route.
  const resetOne = (await patchSlot(workflow.id, close[3].slot_id, { reset: true })).json();
  const restored = resetOne.slots.find((slot) => slot.slot_id === close[3].slot_id);
  assert.equal(restored.tuned, false);
  assert.deepEqual(restored.attributes, restored.defaults);

  await patchSlot(workflow.id, "S01", { attributes: { expression: "laugh" } });
  await patchSlot(workflow.id, "S02", { attributes: { expression: "sad" } });
  const resetAll = (await patchPlan(workflow.id, { reset_tuned: true })).json();
  assert.ok(resetAll.slots.every((slot) => slot.tuned === false));
  assert.deepEqual(resetAll.recipe, { size: "low" }, "a reset keeps the size");
  assert.deepEqual(bandCounts(resetAll), [4, 5, 3], "untuned, the set is the mix again");
});

test("DELETE plan slot drops the image and renumbers the rest", async () => {
  const workflow = await createWorkflow();
  const plan = (await patchPlan(workflow.id, { recipe: {} })).json();
  const second = plan.slots[1];

  const response = await deleteSlot(workflow.id, second.slot_id);
  assert.equal(response.statusCode, 200);
  const fewer = response.json();
  assert.equal(fewer.slots.length, 15);
  assert.equal(fewer.imageCount, 15);
  assert.equal(fewer.slots[1].slot_id, "S02");
  assert.equal(fewer.slots[1].attributes.viewpoint, plan.slots[2].attributes.viewpoint);

  assert.equal((await deleteSlot(workflow.id, "S99")).statusCode, 404);
  assert.equal((await deleteSlot(randomUUID(), "S01")).statusCode, 404);
});

test("POST plan writes an instruction for every composed slot and keeps the composition on the rewrite", async () => {
  const workflow = await createWorkflow();
  await addReference(workflow.id);
  await patchPlan(workflow.id, { recipe: {} });
  await patchSlot(workflow.id, "S03", { attributes: { viewpoint: "over the shoulder" } });

  const generated = (await generate(workflow.id)).json();
  assert.equal(generated.slots.length, 16);
  assert.ok(generated.slots.every((slot) => slot.instruction.length > 0 || slot.operation === "reuse"));
  assert.ok(generated.slots.every((slot) => slot.needs_instruction !== true));
  assert.ok(generated.slots.every((slot) => typeof slot.band === "string" && slot.attributes), "band and attributes ride along");
  assert.equal(generated.slots[2].tuned, true);
  assert.equal(generated.imageCount, 16);
  assert.deepEqual(generated.recipe, { size: "standard" });

  // A hand edit survives the next write when asked to, and an effort change keeps it too.
  await patchSlot(workflow.id, "S01", { instruction: "Keep the camera straight on." });
  const rewritten = (await generate(workflow.id, { preserve_hand_edited: true })).json();
  assert.equal(rewritten.slots[0].instruction, "Keep the camera straight on.");
  assert.equal(rewritten.slots[0].hand_edited, true);
  await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { effort: "max" } });
  const moved = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })).json().plan;
  assert.equal(moved.slots.length, 24);
  assert.equal(moved.slots[0].instruction, "Keep the camera straight on.");
  // A fresh slot the move added is owed its instruction; the rest keep theirs.
  assert.ok(moved.slots.some((slot) => slot.needs_instruction === true));
  assert.ok(moved.slots.some((slot) => slot.instruction.length > 0));
});

test("the composition and the effort lock once the dataset is generated", async () => {
  const workflow = await createWorkflow();
  await addReference(workflow.id);
  await patchPlan(workflow.id, { recipe: {} });
  await generate(workflow.id);

  const expanded = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/expand` });
  assert.equal(expanded.statusCode, 201);

  for (const attempt of [
    patchPlan(workflow.id, { recipe: {} }),
    patchPlan(workflow.id, { reset_tuned: true }),
    patchSlot(workflow.id, "S01", { attributes: { expression: "smile" } }),
    patchSlot(workflow.id, "S01", { reset: true }),
    deleteSlot(workflow.id, "S01"),
  ]) {
    const response = await attempt;
    assert.equal(response.statusCode, 409);
    assert.equal(response.json().error.code, "PLAN_LOCKED");
  }

  // The effort sized the set that was generated, so it is fixed too.
  const effort = await authed({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: { effort: "max" } });
  assert.equal(effort.statusCode, 409);
  assert.equal(effort.json().error.code, "WORKFLOW_EFFORT_SET");

  // Instructions are still editable after expansion, as before.
  const edited = await patchSlot(workflow.id, "S01", { instruction: "Soften the smile." });
  assert.equal(edited.statusCode, 200);
});

test("the composition is character-only and one change per request", async () => {
  const location = await createWorkflow({ type: "location", name: "Pier", trigger_word: "p1er" });
  const refused = await patchPlan(location.id, { recipe: {} });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error.code, "PLAN_COMPOSITION_UNSUPPORTED");

  const workflow = await createWorkflow();
  await patchPlan(workflow.id, { recipe: {} });

  const twoAtOnce = await patchSlot(workflow.id, "S01", { attributes: { expression: "smile" }, instruction: "x" });
  assert.equal(twoAtOnce.statusCode, 400);
  const unknownValue = await patchSlot(workflow.id, "S01", { attributes: { viewpoint: "from above" } });
  assert.equal(unknownValue.statusCode, 400);
  const wrongBand = await patchSlot(workflow.id, "S01", { attributes: { pose: "walking" } });
  assert.equal(wrongBand.statusCode, 400);
  assert.equal(wrongBand.json().error.code, "PLAN_ATTRIBUTE_INVALID");
  const backCloseUp = await patchSlot(workflow.id, "S01", { attributes: { viewpoint: "back" } });
  assert.equal(backCloseUp.statusCode, 400);
  assert.equal(backCloseUp.json().error.code, "PLAN_ATTRIBUTE_INVALID");

  // An axis plan has nothing to tune or drop.
  const axisWorkflow = await createWorkflow({ trigger_word: "k1raax" });
  await patchPlan(axisWorkflow.id, { axes: [{ name: "viewpoint", values: ["front", "back"] }] });
  await generate(axisWorkflow.id);
  const notComposed = await patchSlot(axisWorkflow.id, "S01", { attributes: { viewpoint: "back" } });
  assert.equal(notComposed.statusCode, 400);
  assert.equal(notComposed.json().error.code, "PLAN_SLOT_NOT_COMPOSED");
  assert.equal((await deleteSlot(axisWorkflow.id, "S01")).statusCode, 400);
});
