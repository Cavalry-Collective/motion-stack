import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { makeCivitaiPublisher } from "../../../src/modules/publishing/repo/civitai.publisher.js";
import { makeTensorartPublisher } from "../../../src/modules/publishing/repo/tensorart.publisher.js";
import { estimateGpuSpend } from "../../../src/modules/publishing/domain/gpu-spend.js";
import { addLegacyTarget, buildTestApp, uploadFile, signIn } from "../../helpers/harness.js";

// Controller-ring contract test for the Deliver step: deliverables, the Gemini listing
// draft, and publish. In test mode the publishers are stubs that succeed with fake URLs
//; the two real adapters are exercised
// directly at the bottom of this file, because neither destination has a public write API
// (same spec, "Learnings").

const APP_BASE_URL = "https://studio.test";

const app = await buildTestApp({
  envOverrides: {
    APP_BASE_URL,
    RUNPOD_ENDPOINT_LORA_TRAIN: "ep-train-test",
    // Deliverables with a Flux target need the family flag on.
    ENABLE_FLUX_TRAINING: "true",
  },
});
after(() => app.close());

const cookie = await signIn(app);
const authed = (options) => app.inject({ ...options, headers: { cookie, ...options.headers } });
const cradle = () => app.container.cradle;

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A workflow trained on `checkpointIds`, every run completed. */
async function seedDeliverableWorkflow({ checkpointIds = ["sdxl-1.0"], train = true } = {}) {
  const workflow = (
    await authed({
      method: "POST",
      url: "/internal/v1/workflows",
      payload: { name: "Mei — character v1", trigger_word: "me1char", type: "character" },
    })
  ).json();

  for (let index = 0; index < 10; index += 1) {
    await uploadFile(app, cookie, `/internal/v1/workflows/${workflow.id}/uploads`, {
      field: "files",
      filename: `shot_${index}.png`,
      contentType: "image/png",
      data: png,
    });
  }
  await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/captions`,
    payload: { style: "trigger_only", scope: "all" },
  });

  // The first through the API; any more the way a LoRA from before one checkpoint per
  // LoRA holds them.
  const [first, ...more] = checkpointIds;
  await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/targets`,
    payload: { checkpoint_id: first },
  });
  for (const checkpointId of more) {
    await addLegacyTarget(app, { workflowId: workflow.id, workflowName: workflow.name, checkpointId });
  }

  if (!train) return workflow;

  const { runs } = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: {} })
  ).json();
  for (const run of runs) {
    const job = await cradle().jobsRepo.findById(run.jobId);
    const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);
    await authed({
      method: "POST",
      url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`,
      payload: body,
    });
  }

  return workflow;
}

const validListing = {
  name: "Mei — character v1",
  description: "A photoreal character LoRA.",
  tags: ["character", "photoreal"],
  recommended: { weight_range: "0.6-0.9", steps: 30, cfg: 7, sampler: "dpmpp_2m_karras" },
  example_prompts: ["me1char, RAW photo, portrait"],
  trigger_word: "me1char",
};

test("deliverables list the shipped file, its intermediates, the prompt snippet and GPU spend", async () => {
  const workflow = await seedDeliverableWorkflow({ checkpointIds: ["sdxl-1.0", "flux-1-krea-dev"] });

  const response = await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/deliverables` });
  assert.equal(response.statusCode, 200);
  const deliverables = response.json();
  const detail = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })).json();
  assert.equal(detail.trained, true, "the studio marks Train done from this");

  assert.equal(deliverables.triggerWord, "me1char");
  assert.equal(deliverables.targets.length, 2);

  const sdxl = deliverables.targets.find((target) => target.family === "sdxl");
  assert.equal(sdxl.checkpointDisplay, "SDXL 1.0 base");
  assert.equal(sdxl.outputName, "mei_character_v1_sdxl");
  assert.equal(sdxl.final.final, true);
  assert.equal(sdxl.final.epoch, 10);
  assert.ok(sdxl.final.url.startsWith("/internal/v1/files/"));
  // save_every 2 over 10 epochs → four intermediates besides the shipped file, newest first.
  assert.equal(sdxl.intermediates.length, 4);
  assert.deepEqual(
    sdxl.intermediates.map((file) => file.epoch),
    [8, 6, 4, 2],
  );
  assert.equal(sdxl.promptSnippet, "<lora:mei_character_v1_sdxl:0.8> me1char");
  assert.equal(sdxl.metrics.final_loss, 0.081);

  // The second target is FLUX.1 Krea dev, which is the base of the `krea` family.
  const krea = deliverables.targets.find((target) => target.family === "krea");
  // 10 epochs, save_every 2 → four intermediates.
  assert.equal(krea.intermediates.length, 4);
  assert.equal(krea.promptSnippet, "<lora:mei_character_v1_krea:0.8> me1char");

  // Two runs at 60 wall-seconds each, priced per family — an estimate, and labelled as one.
  assert.equal(deliverables.gpuSpend.measuredRuns, 2);
  assert.equal(deliverables.gpuSpend.seconds, 120);
  assert.equal(deliverables.gpuSpend.usd, Math.round((60 / 3600) * (0.76 + 1.18) * 100) / 100);

  assert.equal(
    (await authed({ method: "GET", url: `/internal/v1/workflows/${randomUUID()}/deliverables` })).statusCode,
    404,
  );

  // Training again, for a reason, makes version 2, which ships by default; the creator can
  // ship version 1 instead, and go back to the newest.
  const { runs: [again] } = (
    await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/train`, payload: { target_ids: [sdxl.targetId], reason: "likeness" } })
  ).json();
  const job = await cradle().jobsRepo.findById(again.jobId);
  const body = await cradle().runpodPort.completeAsWorker(job.runpodRequestId);
  await authed({ method: "POST", url: `/internal/v1/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(job.webhookSecret)}`, payload: body });
  const shippedVersion = async () =>
    (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/deliverables` })).json().targets.find((target) => target.family === "sdxl").runNumber;
  assert.equal(await shippedVersion(), 2);
  const ship = (runId) => authed({ method: "PUT", url: `/internal/v1/targets/${sdxl.targetId}/shipped-run`, payload: { run_id: runId } });
  assert.equal((await ship(sdxl.runId)).statusCode, 200);
  assert.equal(await shippedVersion(), 1);
  // Only this target's finished runs can ship.
  assert.equal((await ship(krea.runId)).statusCode, 404);
  assert.equal((await ship(randomUUID())).statusCode, 404);
  assert.equal((await ship(null)).statusCode, 200);
  assert.equal(await shippedVersion(), 2);

  // An earlier checkpoint of a version can ship in place of its last one, and a new test
  // render uses the checkpoint that ships.
  const shipEpoch = (runId, epoch) =>
    authed({ method: "PUT", url: `/internal/v1/targets/${sdxl.targetId}/shipped-run`, payload: { run_id: runId, epoch } });
  const shippedFileOf = async () =>
    (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/deliverables` })).json().targets.find((target) => target.family === "sdxl").final;
  assert.equal((await shipEpoch(again.id, 4)).statusCode, 200);
  assert.equal((await shippedFileOf()).epoch, 4);
  const render = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/previews`,
    payload: { target_id: sdxl.targetId, renders: [{ prompt: "me1char, cafe", lora_weight: 0.8, seed: 1 }] },
  });
  assert.equal(render.statusCode, 201);
  assert.equal(render.json().request.epoch, 4);
  // An epoch the run never saved is refused, and an epoch needs its run.
  assert.equal((await shipEpoch(again.id, 3)).statusCode, 409);
  assert.equal((await shipEpoch(null, 4)).statusCode, 400);
  // Picking the last checkpoint is the same as picking the version.
  assert.equal((await shipEpoch(again.id, 10)).statusCode, 200);
  assert.equal((await shippedFileOf()).final, true);
});

test("GPU spend reports null rather than $0.00 when nothing was measurable", () => {
  assert.deepEqual(estimateGpuSpend([{ family: "sdxl", wallSeconds: null }]), {
    usd: null,
    seconds: 0,
    measuredRuns: 0,
    unmeasuredRuns: 1,
  });
});

test("the listing draft comes back in the shape the Deliver screen renders", async () => {
  const workflow = await seedDeliverableWorkflow();

  const response = await authed({ method: "POST", url: `/internal/v1/workflows/${workflow.id}/listing` });
  assert.equal(response.statusCode, 200);
  const listing = response.json();

  assert.equal(listing.name, "Mei — character v1");
  assert.match(listing.description, /me1char/);
  assert.ok(listing.tags.includes("character"));
  assert.deepEqual(Object.keys(listing.recommended).sort(), ["cfg", "sampler", "steps", "weight_range"]);
  assert.ok(listing.example_prompts[0].startsWith("me1char"));
  assert.equal(listing.trigger_word, "me1char");
});

test("publish fans out one job per destination and records each outcome separately", async () => {
  const workflow = await seedDeliverableWorkflow();

  const response = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${workflow.id}/publish`,
    payload: { destinations: ["civitai", "tensorart"], listing: validListing, nsfw: true },
  });
  assert.equal(response.statusCode, 201);

  const { data } = response.json();
  assert.equal(data.length, 2);
  assert.ok(data.every((publish) => publish.status === "succeeded"));
  assert.ok(data.every((publish) => publish.remoteUrl.includes("/models/")));

  const jobs = await cradle().jobsRepo.listByWorkflow(workflow.id);
  const publishJobs = jobs.filter((job) => job.type === "publish");
  assert.equal(publishJobs.length, 2);
  assert.ok(publishJobs.every((job) => job.status === "succeeded"));
  assert.ok(
    publishJobs.every((job) => job.runpodRequestId === null),
    "a publish runs in-process; it never reaches RunPod",
  );

  // The stub records what it was asked to publish, so the file list is assertable.
  const [request] = cradle().publisherPorts.civitai.published;
  assert.equal(request.nsfw, true);
  assert.equal(request.files.length, 1);
  assert.equal(request.files[0].outputName, "mei_character_v1_sdxl");
  assert.ok(request.files[0].url.startsWith(`${APP_BASE_URL}/internal/v1/files/`));

  // The Deliver screen reads publish state back through the deliverables endpoint.
  const deliverables = (
    await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/deliverables` })
  ).json();
  assert.equal(deliverables.publishes.length, 2);
});

test("publish refuses a workflow with nothing trained, and an unvalidatable listing", async () => {
  const untrained = await seedDeliverableWorkflow({ train: false });

  const nothing = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${untrained.id}/publish`,
    payload: { destinations: ["civitai"], listing: validListing, nsfw: false },
  });
  assert.equal(nothing.statusCode, 400);
  assert.equal(nothing.json().error.code, "NOTHING_TO_PUBLISH");

  const badListing = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${untrained.id}/publish`,
    payload: { destinations: ["civitai"], listing: { name: "x" }, nsfw: false },
  });
  assert.equal(badListing.statusCode, 400);
  assert.equal(badListing.json().error.code, "VALIDATION_FAILED");

  const badDestination = await authed({
    method: "POST",
    url: `/internal/v1/workflows/${untrained.id}/publish`,
    payload: { destinations: ["huggingface"], listing: validListing, nsfw: false },
  });
  assert.equal(badDestination.statusCode, 400);
});

test("both production publishers report PUBLISH_UNSUPPORTED with the manual upload page", async () => {
  // Neither destination has a documented write API. That is a classified, permanent failure — never a retry — and the
  // adapters say so rather than pretending to have published.
  for (const publisher of [makeCivitaiPublisher(), makeTensorartPublisher()]) {
    await assert.rejects(
      () => publisher.publish({ listing: validListing, nsfw: false, files: [], samples: [] }),
      (error) => {
        assert.equal(error.code, "PUBLISH_UNSUPPORTED");
        assert.equal(error.destination, publisher.destination);
        assert.match(error.toDetail(), /^PUBLISH_UNSUPPORTED: /);
        assert.match(error.toDetail(), /Upload manually at https:\/\//);
        assert.match(error.toDetail(), /API reference: https:\/\//);
        return true;
      },
    );
  }
});

test("a publish that fails is recorded as failed with the reason, not silently dropped", async () => {
  const workflow = await seedDeliverableWorkflow();

  // Swap one destination's stub for the real adapter to drive the failure path end to end
  // through the route, exactly as a production deployment would hit it.
  const stub = cradle().publisherPorts.civitai;
  cradle().publisherPorts.civitai = makeCivitaiPublisher();
  try {
    const response = await authed({
      method: "POST",
      url: `/internal/v1/workflows/${workflow.id}/publish`,
      payload: { destinations: ["civitai", "tensorart"], listing: validListing, nsfw: false },
    });
    assert.equal(response.statusCode, 201, "one destination failing never fails the request");

    const { data } = response.json();
    const civitai = data.find((publish) => publish.destination === "civitai");
    const tensorart = data.find((publish) => publish.destination === "tensorart");

    assert.equal(civitai.status, "failed");
    assert.match(civitai.error, /PUBLISH_UNSUPPORTED/);
    assert.equal(civitai.remoteUrl, null);
    assert.equal(tensorart.status, "succeeded", "the other destination still went ahead");
  } finally {
    cradle().publisherPorts.civitai = stub;
  }
});

test("a pasted model link records the site as published, refuses another site's link, and clears", async () => {
  const workflow = await seedDeliverableWorkflow({ train: false });
  const url = `/internal/v1/workflows/${workflow.id}/publishes/civitai`;

  const recorded = await authed({ method: "PUT", url, payload: { remote_url: "https://civitai.com/models/1000001" } });
  assert.equal(recorded.statusCode, 200);
  assert.equal(recorded.json().status, "succeeded");
  assert.equal(recorded.json().remoteUrl, "https://civitai.com/models/1000001");
  assert.equal(recorded.json().destination, "civitai");

  const wrongSite = await authed({ method: "PUT", url, payload: { remote_url: "https://tensor.art/models/1000002" } });
  assert.equal(wrongSite.statusCode, 400);
  assert.equal(wrongSite.json().error.code, "VALIDATION_FAILED");
  assert.match(wrongSite.json().error.message, /civitai/);
  assert.deepEqual(wrongSite.json().error.details, [{ field: "remote_url", message: "wrong_site" }], "the screen words the refusal from this code");
  const notALink = await authed({ method: "PUT", url, payload: { remote_url: "civitai models 1" } });
  assert.deepEqual(notALink.json().error.details, [{ field: "remote_url", message: "not_a_link" }]);
  const notWeb = await authed({ method: "PUT", url, payload: { remote_url: "ftp://civitai.com/models/1" } });
  assert.deepEqual(notWeb.json().error.details, [{ field: "remote_url", message: "not_web" }]);
  assert.ok(wrongSite.json().error.correlationId);

  const tensor = await authed({
    method: "PUT",
    url: `/internal/v1/workflows/${workflow.id}/publishes/tensorart`,
    payload: { remote_url: "https://tensor.art/models/1000002" },
  });
  assert.equal(tensor.statusCode, 200);

  const deliverables = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}/deliverables` })).json();
  const civitai = deliverables.publishes.find((each) => each.destination === "civitai");
  assert.equal(civitai.remoteUrl, "https://civitai.com/models/1000001", "the refused link recorded nothing");
  const detail = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })).json();
  assert.deepEqual(detail.publishedOn.toSorted(), ["civitai", "tensorart"], "the studio marks Publish done from this");

  const cleared = await authed({ method: "DELETE", url });
  assert.equal(cleared.statusCode, 200);
  assert.equal(cleared.json().status, "pending");
  assert.equal(cleared.json().remoteUrl, null);
  const afterClear = (await authed({ method: "GET", url: `/internal/v1/workflows/${workflow.id}` })).json();
  assert.deepEqual(afterClear.publishedOn, ["tensorart"]);

  assert.equal((await authed({ method: "PUT", url: `/internal/v1/workflows/${workflow.id}/publishes/somewhere`, payload: { remote_url: "https://x.test" } })).statusCode, 400);
  assert.equal((await authed({ method: "PUT", url: `/internal/v1/workflows/${randomUUID()}/publishes/civitai`, payload: { remote_url: "https://civitai.com/models/1" } })).statusCode, 404);
});
