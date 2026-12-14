import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { asValue } from "awilix";

import { buildApp } from "../../../src/app.js";
import { buildTestApp, testEnv, uploadFile, signIn } from "../../helpers/harness.js";

const app = await buildTestApp();
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });

const createWorkflow = async (overrides = {}) =>
  (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Mei — character v1", trigger_word: "me1char", type: "character", effort: "max", ...overrides },
    })
  ).json();

test("POST /workflows/:id/plan builds exactly 18 slots for a character workflow via the fixture Gemini", async () => {
  const workflow = await createWorkflow();

  const response = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });
  assert.equal(response.statusCode, 200);

  const plan = response.json();
  // 3 viewpoints x 3 shot distances x 2 contexts — the face/upper-body-first defaults
  // (workflows/domain/planner.js AXES_CATALOG).
  assert.equal(plan.slots.length, 18);
  assert.deepEqual(
    plan.slots.map((slot) => slot.slot_id).slice(0, 2),
    ["S01", "S02"],
  );
  assert.ok(plan.slots.every((slot) => slot.instruction.length > 0));

  const missing = await authed({ method: "POST", url: `/internal/v1/workflows/${randomUUID()}/plan`, payload: {} });
  assert.equal(missing.statusCode, 404);
});

test("a location workflow's plan is sized by its effort: all 24 combinations its defaults multiply to (4x3x2) at Max, 12 at Low", async () => {
  const workflow = await createWorkflow({ name: "Neon alley", type: "location", trigger_word: "n30nalley" });

  const response = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });
  assert.equal(response.json().slots.length, 24);

  const low = await createWorkflow({ name: "Quick alley", type: "location", trigger_word: "qu1ckalley", effort: "low" });
  const lowPlan = (await authed({ method: "POST", url: `/internal/v1/workflows/${low.id}/plan`, payload: {} })).json();
  assert.equal(lowPlan.slots.length, 12);
  // Every time of day still appears.
  for (const time of ["midday", "golden hour", "night"]) {
    assert.ok(lowPlan.slots.some((slot) => slot.label.includes(`time of day: ${time}`)), time);
  }
});

test("PATCH /workflows/:id/plan/slots/:slotId marks a slot hand_edited and it survives regenerate", async () => {
  const workflow = await createWorkflow();
  await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });

  const patched = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan/slots/S01`,
    payload: { instruction: "my own custom instruction" },
  });
  assert.equal(patched.statusCode, 200);
  const editedSlot = patched.json().slots.find((slot) => slot.slot_id === "S01");
  assert.equal(editedSlot.instruction, "my own custom instruction");
  assert.equal(editedSlot.hand_edited, true);

  // Full regenerate replaces hand edits by default; preserve_hand_edited keeps them.
  const replaced = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    payload: { guidance: "make it moodier" },
  });
  const overwritten = replaced.json().slots.find((slot) => slot.slot_id === "S01");
  assert.notEqual(overwritten.instruction, "my own custom instruction");
  assert.equal(overwritten.hand_edited, false);

  await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan/slots/S01`,
    payload: { instruction: "my own custom instruction" },
  });
  const regenerated = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    payload: { guidance: "make it moodier", preserve_hand_edited: true },
  });
  const stillEdited = regenerated.json().slots.find((slot) => slot.slot_id === "S01");
  assert.equal(stillEdited.instruction, "my own custom instruction", "hand-edited slots are preserved when requested");
  assert.equal(stillEdited.hand_edited, true);

  const unknownSlot = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan/slots/S99`,
    payload: { instruction: "x" },
  });
  assert.equal(unknownSlot.statusCode, 404);

  const invalidBody = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan/slots/S01`,
    payload: { instruction: "" },
  });
  assert.equal(invalidBody.statusCode, 400);
});

test("PATCH /workflows/:id/plan reconfigures image_count and axes for the next generation", async () => {
  const workflow = await createWorkflow({ type: "object", name: "A prop" });

  const settings = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    payload: { image_count: 6, axes: [{ name: "variation", values: ["a", "b", "c", "d", "e", "f"] }] },
  });
  assert.equal(settings.statusCode, 200);
  assert.equal(settings.json().imageCount, 6);

  const generated = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });
  assert.equal(generated.json().slots.length, 6);

  const empty = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    payload: {},
  });
  assert.equal(empty.statusCode, 400, "at least one of image_count/axes is required");
});

test("PATCH /workflows/:id/plan rejects axes whose product exceeds the 50-image ceiling", async () => {
  const workflow = await createWorkflow({ type: "object", name: "Large plan" });
  const response = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    payload: {
      axes: [
        {
          name: "variation",
          values: Array.from({ length: 51 }, (unused, index) => `v${index + 1}`),
        },
      ],
    },
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "PLAN_DATASET_TOO_LARGE");
});

test("a malformed planner response is surfaced as a 502 with a clear error code, not a 500", async () => {
  const env = testEnv();
  const brokenGemini = { generateJson: async () => ({ not: "the expected shape" }) };
  const brokenApp = await buildApp({ env, overrides: { geminiPort: asValue(brokenGemini) } });
  await brokenApp.ready();

  const brokenCookie = await signIn(brokenApp);
  const workflow = await (
    await brokenApp.inject({
      method: "POST",
      url: "/internal/v1/workflows",
      headers: { cookie: brokenCookie },
      payload: { name: "Broken planner test", type: "character", effort: "max" },
    })
  ).json();

  const response = await brokenApp.inject({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    headers: { cookie: brokenCookie },
    payload: {},
  });

  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error.code, "PLANNER_INVALID_RESPONSE");

  await brokenApp.close();
});

/** A planner that answers every slot, marking the ones named in `skipIds` impossible. */
const plannerSkipping = (skipIds) => ({
  generateJson: async (prompt) => ({
    slots: [...prompt.matchAll(/^- (S\d+) \(/gm)].map(([, slotId]) =>
      skipIds.includes(slotId)
        ? { slot_id: slotId, skip: true, skip_reason: `${slotId} cannot be rendered.` }
        : { slot_id: slotId, instruction: `Change something for ${slotId}.`, operation: "edit" },
    ),
  }),
});

const appWithPlanner = async (planner) => {
  const app = await buildApp({ env: testEnv(), overrides: { geminiPort: asValue(planner) } });
  await app.ready();
  const cookie = await signIn(app);
  return { app, cookie };
};

test("pruned slots stay in the plan but do not count towards the images that will be generated", async () => {
  const { app: pruningApp, cookie: pruningCookie } = await appWithPlanner(plannerSkipping(["S02", "S05"]));

  const workflow = await (
    await pruningApp.inject({
      method: "POST",
      url: "/internal/v1/workflows",
      headers: { cookie: pruningCookie },
      payload: { name: "Pruning test", type: "character", effort: "max" },
    })
  ).json();

  const response = await pruningApp.inject({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    headers: { cookie: pruningCookie },
    payload: {},
  });

  assert.equal(response.statusCode, 200);
  const plan = response.json();

  // The reviewer has to be able to see what was dropped and why, so the rows survive.
  assert.equal(plan.slots.length, 18, "every combination is still listed");
  const skipped = plan.slots.filter((slot) => slot.skipped);
  assert.deepEqual(skipped.map((slot) => slot.slot_id), ["S02", "S05"]);
  assert.equal(skipped[0].skip_reason, "S02 cannot be rendered.");
  assert.ok(skipped.every((slot) => !slot.instruction), "a pruned slot carries no instruction");

  // The count is the promise the Expand button makes; it must exclude the pruned rows.
  assert.equal(plan.imageCount, 16, "18 combinations minus the 2 that cannot be rendered");

  await pruningApp.close();
});

test("a planner that prunes every slot is a 502, not a workflow with nothing to generate", async () => {
  const { app: emptyApp, cookie: emptyCookie } = await appWithPlanner({
    generateJson: async (prompt) => ({
      slots: [...prompt.matchAll(/^- (S\d+) \(/gm)].map(([, slotId]) => ({
        slot_id: slotId,
        skip: true,
        skip_reason: "no",
      })),
    }),
  });

  const workflow = await (
    await emptyApp.inject({
      method: "POST",
      url: "/internal/v1/workflows",
      headers: { cookie: emptyCookie },
      payload: { name: "Everything pruned", type: "character", effort: "max" },
    })
  ).json();

  const response = await emptyApp.inject({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    headers: { cookie: emptyCookie },
    payload: {},
  });

  assert.equal(response.statusCode, 502);
  assert.equal(response.json().error.code, "PLANNER_PRUNED_EVERYTHING");

  await emptyApp.close();
});

/** Answers every slot, but withholds an instruction for `withhold` slots until `after` calls. */
const plannerWithholding = ({ withhold, until }) => {
  let calls = 0;
  const port = {
    generateJson: async (prompt) => {
      calls += 1;
      const ids = [...prompt.matchAll(/^- (S\d+) \(/gm)].map(([, slotId]) => slotId);
      return {
        slots: ids.map((slotId) =>
          withhold.includes(slotId) && calls < until
            ? { slot_id: slotId }
            : { slot_id: slotId, instruction: `Change something for ${slotId}.`, operation: "edit" },
        ),
      };
    },
  };
  return { port, calls: () => calls };
};

test("slots the planner leaves blank are re-asked for on their own, not by regenerating the plan", async () => {
  // Blank on the first call, answered on the second — one repair round settles it.
  const planner = plannerWithholding({ withhold: ["S01", "S07"], until: 2 });
  const { app: repairApp, cookie: repairCookie } = await appWithPlanner(planner.port);

  const workflow = await (
    await repairApp.inject({
      method: "POST",
      url: "/internal/v1/workflows",
      headers: { cookie: repairCookie },
      payload: { name: "Repairable planner", type: "character", effort: "max" },
    })
  ).json();

  const response = await repairApp.inject({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    headers: { cookie: repairCookie },
    payload: {},
  });

  assert.equal(response.statusCode, 200);
  const plan = response.json();
  assert.equal(planner.calls(), 2, "the first call plus one repair round");
  assert.ok(
    plan.slots.every((slot) => slot.instruction),
    "every slot ends up with an instruction",
  );
  assert.ok(!plan.slots.some((slot) => slot.needs_instruction));
  assert.equal(plan.imageCount, 18, "a repaired slot counts towards the images again");

  await repairApp.close();
});

test("a slot the planner never answers is marked for its own regenerate instead of failing the plan", async () => {
  // Never answers S01, so all repair rounds are spent on it.
  const planner = plannerWithholding({ withhold: ["S01"], until: Infinity });
  const { app: stubbornApp, cookie: stubbornCookie } = await appWithPlanner(planner.port);

  const workflow = await (
    await stubbornApp.inject({
      method: "POST",
      url: "/internal/v1/workflows",
      headers: { cookie: stubbornCookie },
      payload: { name: "Stubborn planner", type: "character", effort: "max" },
    })
  ).json();

  const response = await stubbornApp.inject({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/plan`,
    headers: { cookie: stubbornCookie },
    payload: {},
  });

  assert.equal(response.statusCode, 200, "17 good slots are worth keeping");
  const plan = response.json();
  assert.equal(planner.calls(), 4, "the first call plus three repair rounds, then it gives up");

  const stuck = plan.slots.filter((slot) => slot.needs_instruction);
  assert.deepEqual(stuck.map((slot) => slot.slot_id), ["S01"]);
  assert.equal(plan.imageCount, 17, "the unanswered slot does not count as an image");

  await stubbornApp.close();

  // Reusing a photo that does not match the slot turns it into an edit the planner never
  // wrote. The repair pass asks for that edit in the same request, rather than leaving the
  // slot for its own Regenerate.
  const reusePlanner = {
    generateJson: async (prompt) => {
      const asked = [...prompt.matchAll(/^- (S\d+) \(/gm)].map(([, slotId]) => slotId);
      const isRepair = asked.length === 1;
      return {
        references: [{ reference_key: "R1", observations: [] }],
        slots: asked.map((slotId) =>
          slotId === "S01" && !isRepair
            ? { slot_id: slotId, operation: "reuse", reference_key: "R1" }
            : { slot_id: slotId, instruction: `Change something for ${slotId}.`, operation: "edit", reference_key: "R1" },
        ),
      };
    },
  };
  const { app: reuseApp, cookie: reuseCookie } = await appWithPlanner(reusePlanner);
  const withPhoto = await (
    await reuseApp.inject({
      method: "POST",
      url: "/internal/v1/workflows",
      headers: { cookie: reuseCookie },
      payload: { name: "Mismatched reuse", type: "character", effort: "max" },
    })
  ).json();
  await uploadFile(reuseApp, reuseCookie, `/internal/v1/workflows/${withPhoto.id}/references`, {
    field: "file",
    filename: "ref_1.png",
    contentType: "image/png",
    data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  });
  const reused = await reuseApp.inject({
    method: "POST",
    url: `/internal/v1/workflows/${withPhoto.id}/plan`,
    headers: { cookie: reuseCookie },
    payload: {},
  });
  assert.equal(reused.statusCode, 200, reused.body);
  const reusedPlan = reused.json();
  const demoted = reusedPlan.slots.find((slot) => slot.slot_id === "S01");
  assert.equal(demoted.needs_instruction, undefined, "the repair pass answered it");
  assert.equal(demoted.operation, "edit");
  assert.equal(demoted.instruction, "Change something for S01.");
  assert.equal(reusedPlan.imageCount, 18);

  await reuseApp.close();
});

test("what a character wears steers the planner, and a clothing change rules out reusing a photo", async () => {
  const prompts = [];
  // No reference observations, so the planner's own "reuse" is taken as an exact match.
  const planner = {
    generateJson: async (prompt) => {
      prompts.push(prompt);
      const asked = [...prompt.matchAll(/^- (S\d+) \(/gm)].map(([, slotId]) => slotId);
      return {
        slots: asked.map((slotId) =>
          slotId === "S01"
            ? { slot_id: slotId, operation: "reuse", reference_key: "R1" }
            : { slot_id: slotId, instruction: `Change something for ${slotId}.`, operation: "edit", reference_key: "R1" },
        ),
      };
    },
  };
  const { app: clothingApp, cookie } = await appWithPlanner(planner);
  const inject = (options) => clothingApp.inject({ ...options, headers: { cookie } });
  const planFor = async (clothing) => {
    const workflow = (
      await inject({ method: "POST", url: "/internal/v1/workflows", payload: { name: "Dressed", type: "character", effort: "max" } })
    ).json();
    if (clothing) await inject({ method: "PATCH", url: `/internal/v1/workflows/${workflow.id}`, payload: clothing });
    await uploadFile(clothingApp, cookie, `/internal/v1/workflows/${workflow.id}/references`, {
      field: "file",
      filename: "ref_1.png",
      contentType: "image/png",
      data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    });
    const response = await inject({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });
    assert.equal(response.statusCode, 200, response.body);
    return { plan: response.json(), prompt: prompts.at(-1) };
  };

  // The photos' own clothing is the default, so the planner may reuse a photo as it is.
  const unchosen = await planFor(null);
  assert.doesNotMatch(unchosen.prompt, /CLOTHING\./);
  assert.equal(unchosen.plan.slots.find((slot) => slot.slot_id === "S01").operation, "reuse");

  const plain = await planFor({ clothing_mode: "plain_fitted" });
  assert.match(plain.prompt, /Change the clothing to plain, opaque, fitted athletic wear/);
  assert.equal(plain.plan.slots.find((slot) => slot.slot_id === "S01").operation, "edit");

  const custom = await planFor({ clothing_mode: "custom", clothing_description: "a black wetsuit" });
  assert.match(custom.prompt, /Change the clothing to a black wetsuit\./);

  const kept = await planFor({ clothing_mode: "keep" });
  assert.doesNotMatch(kept.prompt, /CLOTHING\./);
  assert.equal(kept.plan.slots.find((slot) => slot.slot_id === "S01").operation, "reuse");

  await clothingApp.close();
});

test("a slot the planner never answered can be regenerated on its own, leaving the rest alone", async () => {
  const planner = plannerWithholding({ withhold: ["S01"], until: Infinity });
  const { app: slotApp, cookie: slotCookie } = await appWithPlanner(planner.port);
  const inject = (options) => slotApp.inject({ ...options, headers: { cookie: slotCookie } });

  const workflow = await (
    await inject({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Per-slot regenerate", type: "character", effort: "max" },
    })
  ).json();

  const before = (
    await inject({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} })
  ).json();
  assert.equal(before.imageCount, 17);
  assert.ok(before.slots.find((slot) => slot.slot_id === "S01").needs_instruction);
  const untouched = before.slots.find((slot) => slot.slot_id === "S02").instruction;

  // The planner has stopped withholding by the time the reviewer presses the button.
  planner.port.generateJson = async (prompt) => ({
    slots: [...prompt.matchAll(/^- (S\d+) \(/gm)].map(([, slotId]) => ({
      slot_id: slotId,
      instruction: `Freshly written for ${slotId}.`,
      operation: "edit",
    })),
  });

  const response = await inject({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/plan/slots/S01/regenerate`,
  });

  assert.equal(response.statusCode, 200);
  const plan = response.json();
  const repaired = plan.slots.find((slot) => slot.slot_id === "S01");
  assert.equal(repaired.instruction, "Freshly written for S01.");
  assert.ok(!repaired.needs_instruction, "the slot is no longer flagged");
  assert.equal(
    plan.slots.find((slot) => slot.slot_id === "S02").instruction,
    untouched,
    "regenerating one slot does not rewrite its neighbours",
  );

  await slotApp.close();
});

test("regenerating a slot the planner calls impossible records the skip rather than erroring", async () => {
  const planner = plannerWithholding({ withhold: ["S01"], until: Infinity });
  const { app: skipApp, cookie: skipCookie } = await appWithPlanner(planner.port);
  const inject = (options) => skipApp.inject({ ...options, headers: { cookie: skipCookie } });

  const workflow = await (
    await inject({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Per-slot skip", type: "character", effort: "max" },
    })
  ).json();
  await inject({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });

  planner.port.generateJson = async () => ({
    slots: [{ slot_id: "S01", skip: true, skip_reason: "This combination cannot be rendered." }],
  });

  const response = await inject({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/plan/slots/S01/regenerate`,
  });

  assert.equal(response.statusCode, 200);
  const slot = response.json().slots.find((entry) => entry.slot_id === "S01");
  assert.equal(slot.skipped, true);
  assert.equal(slot.skip_reason, "This combination cannot be rendered.");
  assert.ok(!slot.needs_instruction);

  await skipApp.close();
});

test("a manual skip survives regenerate, and so does a manual restore of a pruned slot", async () => {
  // The planner always prunes S03 and always writes the rest.
  const planner = {
    generateJson: async (prompt) => ({
      slots: [...prompt.matchAll(/^- (S\d+) \(/gm)].map(([, slotId]) =>
        slotId === "S03"
          ? { slot_id: slotId, skip: true, skip_reason: "Planner says impossible." }
          : { slot_id: slotId, instruction: `Change something for ${slotId}.`, operation: "edit" },
      ),
    }),
  };
  const { app: overrideApp, cookie: overrideCookie } = await appWithPlanner(planner);
  const inject = (options) => overrideApp.inject({ ...options, headers: { cookie: overrideCookie } });

  const workflow = await (
    await inject({ method: "POST", url: "/internal/v1/workflows", payload: { name: "Overrides", type: "character", effort: "max" } })
  ).json();
  const first = (
    await inject({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} })
  ).json();
  assert.equal(first.imageCount, 17, "the planner pruned one of the eighteen");

  // The reviewer overrules both ways: keep S03 despite the prune, drop S05 despite the
  // planner being happy with it.
  await inject({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan/slots/S03`,
    payload: { skipped: false },
  });
  const afterSkip = (
    await inject({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}/plan/slots/S05`,
      payload: { skipped: true },
    })
  ).json();

  assert.equal(afterSkip.slots.find((slot) => slot.slot_id === "S05").skipped, true);
  assert.ok(!afterSkip.slots.find((slot) => slot.slot_id === "S03").skipped);
  // 18 minus S05 (manually skipped) minus S03, which is restored but has no instruction
  // yet — the planner had skipped it, so it renders nothing until it is regenerated.
  assert.equal(afterSkip.imageCount, 16);
  assert.equal(afterSkip.slots.find((slot) => slot.slot_id === "S03").needs_instruction, true);

  // The decisions have to outlive a regenerate, or the planner would quietly undo them.
  const regenerated = (
    await inject({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} })
  ).json();

  const s03 = regenerated.slots.find((slot) => slot.slot_id === "S03");
  const s05 = regenerated.slots.find((slot) => slot.slot_id === "S05");
  assert.ok(!s03.skipped, "the planner pruned S03 again, but the reviewer had overruled it");
  assert.equal(s03.skip_override, "keep");
  assert.equal(s05.skipped, true, "a manual skip is not undone by regenerating");
  assert.equal(s05.skip_override, "skip");

  // Handing a slot back to the planner drops the override.
  const cleared = (
    await inject({
      method: "PATCH",
      url: `/internal/v1/workflows/${workflow.id}/plan/slots/S05`,
      payload: { skipped: null },
    })
  ).json();
  assert.ok(!cleared.slots.find((slot) => slot.slot_id === "S05").skip_override);

  await overrideApp.close();
});

test("a slot patch cannot set an instruction and a skip in one request", async () => {
  const workflow = await createWorkflow();
  await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });

  const response = await authed({
    method: "PATCH",
    url: `/internal/v1/workflows/${workflow.id}/plan/slots/S01`,
    payload: { instruction: "do a thing", skipped: true },
  });

  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, "VALIDATION_FAILED");
});

/** A planner that answers every slot it is asked about and keeps every prompt it was sent. */
const recordingPlanner = () => {
  const prompts = [];
  return {
    prompts,
    generateJson: async (prompt) => {
      prompts.push(prompt);
      return {
        slots: [...prompt.matchAll(/^- (S\d+) \(/gm)].map(([, slotId]) => ({
          slot_id: slotId,
          instruction: `Change something for ${slotId}.`,
          operation: "edit",
        })),
      };
    },
  };
};

test("a Flux workflow is planned with the Flux planner instructions, not the SDXL ones", async () => {
  const planner = recordingPlanner();
  const { app: flux, cookie: fluxCookie } = await appWithPlanner(planner);
  const as = (options) => flux.inject({ ...options, headers: { cookie: fluxCookie } });

  const before = (await as({ method: "GET", url: "/internal/v1/settings" })).json().defaults;
  const saved = await as({
    method: "PATCH",
    url: "/internal/v1/settings",
    payload: { defaults: { planner_prompt_sdxl: "SDXL SHELL\n{{slots}}", planner_prompt_flux: "FLUX SHELL\n{{slots}}" } },
  });
  assert.equal(saved.statusCode, 200);

  try {
    const workflow = (
      await as({ method: "POST", url: "/internal/v1/workflows", payload: { name: "Flux plan", type: "character", family: "flux", effort: "max" } })
    ).json();
    const planned = await as({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/plan`, payload: {} });
    assert.equal(planned.statusCode, 200);
    assert.ok(planner.prompts[0].startsWith("FLUX SHELL"), "the Flux workflow's own family key");
  } finally {
    await as({
      method: "PATCH",
      url: "/internal/v1/settings",
      payload: { defaults: { planner_prompt_sdxl: before.planner_prompt_sdxl, planner_prompt_flux: before.planner_prompt_flux } },
    });
    await flux.close();
  }
});

test("a LoRA's own planner instructions and the owner's guidance steer the planner, and the instructions reach every planner call", async () => {
  const planner = recordingPlanner();
  const { app: custom, cookie: customCookie } = await appWithPlanner(planner);
  const as = (options) => custom.inject({ ...options, headers: { cookie: customCookie } });

  try {
    const workflow = (
      await as({ method: "POST", url: "/internal/v1/workflows", payload: { name: "Own planner", type: "character", effort: "max" } })
    ).json();
    const planUrl = `/internal/v1/workflows/${workflow.id}/plan`;

    const stored = await as({ method: "PATCH", url: planUrl, payload: { planner_prompt: "OWN SHELL\n{{slots}}" } });
    assert.equal(stored.statusCode, 200);
    assert.equal(stored.json().plannerPrompt, "OWN SHELL\n{{slots}}");

    const detail = (await as({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })).json();
    assert.equal(detail.plan.plannerPrompt, "OWN SHELL\n{{slots}}");
    assert.equal(typeof detail.plan.plannerPromptDefault, "string");
    assert.ok(detail.plan.plannerPromptDefault.length > 0, "the default the screen offers to reset to");

    assert.equal((await as({ method: "POST", url: planUrl, payload: {} })).statusCode, 200);
    assert.ok(planner.prompts.at(-1).startsWith("OWN SHELL"), "generate uses the override");

    // The owner's guidance is one write's steering; the shell above has no place for it.
    const guided = await as({ method: "POST", url: planUrl, payload: { guidance: "  Keep every shot outdoors.  " } });
    assert.equal(guided.statusCode, 200);
    assert.match(planner.prompts.at(-1), /OWNER'S GUIDANCE\..*\n"Keep every shot outdoors\."\n/);
    assert.equal((await as({ method: "POST", url: planUrl, payload: {} })).statusCode, 200);
    assert.doesNotMatch(planner.prompts.at(-1), /OWNER'S GUIDANCE/, "guidance is not kept for the next write");
    const longGuidance = await as({ method: "POST", url: planUrl, payload: { guidance: "x".repeat(501) } });
    assert.equal(longGuidance.statusCode, 400);
    assert.equal(longGuidance.json().error.code, "VALIDATION_FAILED");

    const regenerated = await as({ method: "POST", url: `${planUrl}/slots/S01/regenerate`, payload: {} });
    assert.equal(regenerated.statusCode, 200);
    assert.ok(planner.prompts.at(-1).startsWith("OWN SHELL"), "regenerating one slot uses it too");

    const reset = await as({ method: "PATCH", url: planUrl, payload: { planner_prompt: null } });
    assert.equal(reset.statusCode, 200);
    assert.equal(reset.json().plannerPrompt, null);
    assert.equal((await as({ method: "POST", url: planUrl, payload: {} })).statusCode, 200);
    assert.ok(!planner.prompts.at(-1).startsWith("OWN SHELL"), "reset goes back to the default");

    const tooLong = await as({ method: "PATCH", url: planUrl, payload: { planner_prompt: "x".repeat(8001) } });
    assert.equal(tooLong.statusCode, 400);
    assert.equal(tooLong.json().error.code, "VALIDATION_FAILED");
  } finally {
    await custom.close();
  }
});
