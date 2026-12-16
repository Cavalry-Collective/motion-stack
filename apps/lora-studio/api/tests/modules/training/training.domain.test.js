import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import {
  baseCheckpointOf,
  CHECKPOINT_FAMILIES,
  checkpointSourceProblem,
  withDownloadToken,
} from "../../../src/modules/training/domain/checkpoints.js";
import {
  captionWithTrigger,
  datasetFingerprint,
  defaultReferenceRepeats,
  imageExtension,
  imageStem,
  MAX_DATASET_IMAGES,
  referenceEntries,
  referenceImages,
  REFERENCE_REPEATS,
  selectTrainableItems,
} from "../../../src/modules/training/domain/dataset-zip.js";
import { faceBoxInPixels, faceCropBox } from "../../../src/modules/training/domain/face-crop.js";
import { buildTestSweep, defaultTestPrompts, finalFile, shippedFile, ratedPromptsToReplay, testSeedOf, toRunProgress, writtenTestPrompts } from "../../../src/modules/training/domain/train-job.js";
import {
  budgetRepeats,
  buildOutputName,
  FAMILIES,
  FAMILY_DEFAULTS,
  mergeParams,
  paramsFromSettings,
  resolveSteps,
  STEP_BUDGET,
  TRAINING_PARAM_KEYS,
  withBudgetRepeats,
} from "../../../src/modules/training/domain/training-params.js";

// Domain-ring unit tests: pure rules, no mocks, no I/O (apps/lora-studio/api/CLAUDE.md "Testing
// the rings").

/** Domain failures carry a stable `code`; the message is prose and is not asserted on. */
const failsWith = (code) => (error) => error.code === code;

const generated = (overrides = {}) => ({
  id: randomUUID(),
  status: "generated",
  caption: "me1char, portrait",
  currentVersionId: randomUUID(),
  ...overrides,
});

test("the trigger word leads every caption, and is never doubled", () => {
  assert.equal(
    captionWithTrigger({ triggerWord: "me1char", caption: "portrait, soft light" }),
    "me1char, portrait, soft light",
  );
  assert.equal(
    captionWithTrigger({ triggerWord: "me1char", caption: "me1char, portrait" }),
    "me1char, portrait",
    "a caption already written trigger-first is left exactly as typed",
  );
  assert.equal(
    captionWithTrigger({ triggerWord: "me1char", caption: "ME1CHAR portrait" }),
    "ME1CHAR portrait",
    "the leading-token check is case-insensitive",
  );
  assert.equal(
    captionWithTrigger({ triggerWord: "me1char", caption: "me1character in a coat" }),
    "me1char, me1character in a coat",
    "a longer word that merely starts with the trigger is not the trigger",
  );
});

test("image stems are zero-padded and extensions are limited to what the worker accepts", () => {
  assert.equal(imageStem(0), "000");
  assert.equal(imageStem(29), "029");
  assert.equal(imageExtension("workflows/w1/items/s1/v1.PNG"), ".png");
  assert.equal(imageExtension("https://blob.test/a/b/v2.jpeg?download=1"), ".jpeg");
  assert.throws(() => imageExtension("workflows/w1/items/s1/v1.webp"), failsWith("DATASET_IMAGE_UNSUPPORTED"));
});

test("a dataset is only trainable with enough captioned, generated images", () => {
  const ten = Array.from({ length: 10 }, () => generated());
  assert.equal(selectTrainableItems(ten).length, 10);

  assert.throws(
    () => selectTrainableItems(Array.from({ length: 9 }, () => generated())),
    failsWith("DATASET_TOO_SMALL"),
  );
  assert.throws(
    () => selectTrainableItems(Array.from({ length: MAX_DATASET_IMAGES + 1 }, () => generated())),
    failsWith("DATASET_TOO_LARGE"),
  );
  assert.throws(
    () => selectTrainableItems([...ten.slice(1), generated({ caption: "   " })]),
    failsWith("DATASET_NOT_CAPTIONED"),
  );

  // Items still generating, or failed, simply do not count towards the floor.
  const withPending = [...ten, generated({ status: "generating", caption: null })];
  assert.equal(selectTrainableItems(withPending).length, 10);
});

test("family defaults are the ones Settings shows, and a patch keeps the rest", () => {
  for (const family of FAMILIES) {
    const params = FAMILY_DEFAULTS[family];
    assert.equal(
      params.alpha,
      params.network_dim,
      `${family}: alpha below dim scales the learning rate down behind the operator's back`,
    );
    assert.equal(params.scheduler, "constant", `${family}: a short run has no tail to decay over`);
    assert.equal(params.lr, 1e-4);
  }

  for (const family of ["sdxl", "flux", "krea"]) {
    assert.equal(
      FAMILY_DEFAULTS[family].network_dim,
      16,
      `${family}: a single character is a low-rank concept`,
    );
  }

  for (const family of FAMILIES) {
    assert.equal(FAMILY_DEFAULTS[family].repeats, null, `${family}: the step budget sets repeats`);
  }

  const merged = mergeParams("sdxl", { epochs: 12 }, { ...FAMILY_DEFAULTS.sdxl, lr: 2e-4 });
  assert.equal(merged.epochs, 12);
  assert.equal(merged.lr, 2e-4, "a previously-saved value survives a patch that does not name it");
  assert.equal(merged.network_dim, FAMILY_DEFAULTS.sdxl.network_dim);
});

test("a target's recipe comes from Settings, falling back to the house default", () => {
  assert.deepEqual(paramsFromSettings("sdxl", null), FAMILY_DEFAULTS.sdxl);
  assert.deepEqual(paramsFromSettings("sdxl", {}), FAMILY_DEFAULTS.sdxl);

  const edited = paramsFromSettings("sdxl", {
    training_params_sdxl: { epochs: 20, network_dim: 32, sample_prompt: "a photo of zkx" },
  });
  assert.equal(edited.epochs, 20);
  assert.equal(edited.network_dim, 32);
  assert.equal(edited.sample_prompt, "a photo of zkx");
  assert.equal(edited.lr, FAMILY_DEFAULTS.sdxl.lr, "keys Settings does not name keep the default");
  // A repeat count Settings names wins; one it clears leaves the step budget to set it.
  assert.equal(paramsFromSettings("sdxl", { training_params_sdxl: { repeats: 8 } }).repeats, 8);
  assert.equal(paramsFromSettings("sdxl", { training_params_sdxl: { repeats: null } }).repeats, null);

  // A blank sample prompt is "no sampling", not an empty prompt sent to the worker.
  assert.equal(
    paramsFromSettings("sdxl", { training_params_sdxl: { sample_prompt: "  " } }).sample_prompt,
    undefined,
  );
  // A key that is not part of the recipe never reaches the worker payload.
  assert.equal(
    paramsFromSettings("sdxl", { training_params_sdxl: { rogue_key: 1 } }).rogue_key,
    undefined,
  );
});

test("output names are derived from the workflow name and satisfy the contract's pattern", () => {
  assert.equal(buildOutputName({ workflowName: "Mei — character v1", family: "sdxl" }), "mei_character_v1_sdxl");
  assert.equal(buildOutputName({ workflowName: "Mei — character v1", family: "flux" }), "mei_character_v1_flux");
  assert.equal(buildOutputName({ workflowName: "  ", family: "sdxl" }), "lora_sdxl");
  assert.equal(buildOutputName({ workflowName: "99 red balloons", family: "sdxl" }), "99_red_balloons_sdxl");

  const long = buildOutputName({ workflowName: "x".repeat(200), family: "sdxl" });
  assert.ok(long.length <= 80);
  assert.match(long, /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
});

test("epochs become steps exactly as apps/lora-studio/workers/CONTRACTS.md documents", () => {
  // 30 images x 10 repeats / batch 1 = 300 steps per epoch.
  assert.deepEqual(resolveSteps({ imageCount: 30, params: { ...FAMILY_DEFAULTS.sdxl, repeats: 10 } }), {
    stepsPerEpoch: 300,
    totalSteps: 3000,
    saveEverySteps: 600,
  });
  // Ceil, not floor: a partial batch is still a step.
  assert.equal(
    resolveSteps({ imageCount: 11, params: { ...FAMILY_DEFAULTS.sdxl, repeats: 1, batch_size: 2 } }).stepsPerEpoch,
    6,
  );
});

test("a run trains about 100 steps a photo, kept within 1,500-2,500 steps", () => {
  const stepsFor = (imageCount, params = FAMILY_DEFAULTS.flux) => resolveSteps({ imageCount, params }).totalSteps;
  // Inside the band: 100 a photo.
  assert.equal(stepsFor(16), 1600);
  assert.equal(stepsFor(24), 2400);
  // A small set is raised to the floor, a large one held near the ceiling, never past it.
  assert.equal(stepsFor(12), 1560);
  assert.equal(stepsFor(40), 2400);
  assert.ok(stepsFor(80) <= STEP_BUDGET.max);
  // More epochs mean fewer repeats, not a longer run.
  assert.equal(stepsFor(40, { ...FAMILY_DEFAULTS.sdxl, epochs: 12 }), 2400);
  // A count set in Settings wins over the budget.
  assert.equal(stepsFor(40, { ...FAMILY_DEFAULTS.flux, repeats: 10 }), 4000);
  assert.equal(budgetRepeats({ imageCount: 1, epochs: 1, batchSize: 1 }), 100, "never past the contract's 100");
  assert.equal(withBudgetRepeats({ ...FAMILY_DEFAULTS.flux }, 40).repeats, 6);
});

test("a character trains on each reference photo and its face crop, three times each, within the step budget", () => {
  const photos = [{ pathname: "refs/front.png" }, { pathname: "refs/back.jpg" }];
  assert.equal(defaultReferenceRepeats("character"), REFERENCE_REPEATS);
  assert.equal(REFERENCE_REPEATS, 3);
  // Another type's photo is not the subject: it is never added unless a retrain asks.
  assert.equal(defaultReferenceRepeats("style"), 0);

  assert.deepEqual(referenceImages({ type: "character", photos, clothingChanged: false }), [
    { locator: "refs/front.png", faceCrop: false },
    { locator: "refs/front.png", faceCrop: true },
    { locator: "refs/back.jpg", faceCrop: false },
    { locator: "refs/back.jpg", faceCrop: true },
  ]);
  // A clothing change leaves the whole photo out, so its clothing never trains in; the face stays.
  assert.deepEqual(referenceImages({ type: "character", photos, clothingChanged: true }), [
    { locator: "refs/front.png", faceCrop: true },
    { locator: "refs/back.jpg", faceCrop: true },
  ]);
  assert.deepEqual(referenceImages({ type: "object", photos, clothingChanged: false }), [
    { locator: "refs/front.png", faceCrop: false },
    { locator: "refs/back.jpg", faceCrop: false },
  ]);

  const images = referenceImages({ type: "character", photos: photos.slice(0, 1), clothingChanged: false });
  const prose = referenceEntries({ triggerWord: "mei_person", family: "flux", images, repeats: 3 });
  assert.equal(prose.length, 6);
  // Trigger first, then one neutral framing word; identity and hair stay with the trigger.
  assert.deepEqual([...new Set(prose.map((entry) => entry.caption))], ["mei_person, a photo", "mei_person, a close-up portrait"]);
  const tags = referenceEntries({ triggerWord: "mei_person", family: "sdxl", images, repeats: 1 });
  assert.deepEqual(tags.map((entry) => entry.caption), ["mei_person, photo", "mei_person, close-up, portrait"]);
  assert.deepEqual(referenceEntries({ triggerWord: "mei_person", family: "sdxl", images, repeats: 0 }), []);

  // Sixteen edits and five photos, each with its face, three times: still inside 1,500-2,500 steps.
  const many = referenceImages({ type: "character", photos: Array.from({ length: 5 }, (_, index) => ({ pathname: `p${index}.png` })), clothingChanged: false });
  const steps = resolveSteps({ imageCount: 16 + many.length * REFERENCE_REPEATS, params: FAMILY_DEFAULTS.sdxl }).totalSteps;
  assert.ok(steps >= STEP_BUDGET.min && steps <= STEP_BUDGET.max, `${steps} steps`);

  // The fingerprint changes with the reference images, so adding a photo is a new dataset.
  const items = [generated()];
  assert.notEqual(
    datasetFingerprint({ triggerWord: "mei_person", items, references: prose }),
    datasetFingerprint({ triggerWord: "mei_person", items, references: [] }),
  );
});

test("the face crop is twice the face around its centre, or the upper centre when no face is found", () => {
  const photo = { width: 1000, height: 1500 };
  const face = faceBoxInPixels({ ...photo, answer: { found: true, ymin: 100, xmin: 400, ymax: 300, xmax: 600 } });
  assert.deepEqual(face, { left: 400, top: 150, width: 200, height: 300 });
  assert.deepEqual(faceCropBox({ ...photo, face }), { left: 200, top: 0, width: 600, height: 600, detected: true });

  // Near an edge the square slides back inside the photo rather than shrinking.
  const corner = faceBoxInPixels({ ...photo, answer: { found: true, ymin: 900, xmin: 900, ymax: 980, xmax: 990 } });
  const cornerCrop = faceCropBox({ ...photo, face: corner });
  assert.equal(cornerCrop.left + cornerCrop.width, 1000);
  assert.ok(cornerCrop.top + cornerCrop.height <= 1500);

  // No face, an empty answer, a reversed or out-of-range box, or a speck: the fallback.
  for (const answer of [
    { found: false },
    null,
    { found: true, ymin: 300, xmin: 400, ymax: 100, xmax: 600 },
    { found: true, ymin: -5, xmin: 400, ymax: 300, xmax: 600 },
    { found: true, ymin: 100, xmin: 400, ymax: 110, xmax: 405 },
  ]) {
    assert.equal(faceBoxInPixels({ ...photo, answer }), null, JSON.stringify(answer));
  }
  assert.deepEqual(faceCropBox({ ...photo, face: null }), { left: 200, top: 150, width: 600, height: 600, detected: false });
  assert.deepEqual(faceCropBox({ width: 1, height: 1, face: null }), { left: 0, top: 0, width: 1, height: 1, detected: false });
});

test("worker progress is projected onto the four fields the Runs screen renders", () => {
  assert.deepEqual(
    toRunProgress({
      phase: "train",
      step: 600,
      total: 1200,
      metrics: { epoch: 5, total_epochs: 10, loss: 0.081, eta_s: 420 },
    }),
    { epoch: 5, total: 10, loss: 0.081, pct: 50, step: 600, totalSteps: 1200, phase: "train", etaSeconds: 420 },
  );

  // A download-phase ping carries no metrics at all; nothing is invented.
  assert.deepEqual(toRunProgress({ phase: "download" }), {
    epoch: null,
    total: null,
    loss: null,
    pct: null,
    step: null,
    totalSteps: null,
    phase: "download",
    etaSeconds: null,
  });
});

test("the shipped file is the final one, or the last save when no file was flagged final", () => {
  const files = [
    { pathname: "a_000000600.safetensors", epoch: 2, final: false },
    { pathname: "a.safetensors", epoch: 10, final: true },
  ];
  assert.equal(finalFile(files).pathname, "a.safetensors");
  assert.equal(finalFile(files.slice(0, 1)).pathname, "a_000000600.safetensors");
  assert.equal(finalFile([]), null);
  // An earlier checkpoint picked on Review ships in its place; one the run never saved does not.
  assert.equal(shippedFile(files, 2).pathname, "a_000000600.safetensors");
  assert.equal(shippedFile(files, 7).pathname, "a.safetensors");
  assert.equal(shippedFile(files, null).pathname, "a.safetensors");
  assert.equal(finalFile(null), null);
});

const HF_CHECKPOINT = {
  id: "sdxl-1.0",
  display: "SDXL 1.0 base",
  family: "sdxl",
  hfRepo: "stabilityai/stable-diffusion-xl-base-1.0",
  downloadUrl: null,
  pageUrl: null,
  note: null,
  base: true,
};
const CIVITAI_CHECKPOINT = {
  ...HF_CHECKPOINT,
  id: "example-civitai-checkpoint",
  hfRepo: null,
  downloadUrl: "https://civitai.com/api/download/models/100001",
  base: false,
};

test("a checkpoint reaches the worker by its repo or its URL, and only a Civitai URL is tokenised", () => {
  const hfEntry = baseCheckpointOf(HF_CHECKPOINT);
  assert.deepEqual(hfEntry, { id: "sdxl-1.0", hf_repo: "stabilityai/stable-diffusion-xl-base-1.0" });
  assert.deepEqual(withDownloadToken(hfEntry, "secret"), hfEntry, "an hf_repo entry is never rewritten");

  const civitai = baseCheckpointOf(CIVITAI_CHECKPOINT);
  assert.deepEqual(civitai, { id: "example-civitai-checkpoint", url: "https://civitai.com/api/download/models/100001" });
  assert.match(withDownloadToken(civitai, "secret").url, /[?&]token=secret$/);
  assert.equal(withDownloadToken(civitai, null).url, civitai.url, "no token, no rewrite");

  const elsewhere = baseCheckpointOf({ ...CIVITAI_CHECKPOINT, downloadUrl: "https://example.com/model.safetensors" });
  assert.deepEqual(withDownloadToken(elsewhere, "secret"), elsewhere, "the token never goes to another host");
});

test("a checkpoint has exactly one source, and a download is https", () => {
  assert.equal(checkpointSourceProblem(HF_CHECKPOINT), null);
  assert.equal(checkpointSourceProblem(CIVITAI_CHECKPOINT), null);
  assert.equal(checkpointSourceProblem({ hfRepo: "a/b", downloadUrl: "https://example.com/m" }).field, "download_url");
  assert.equal(checkpointSourceProblem({ hfRepo: null, downloadUrl: null }).field, "hf_repo");
  assert.equal(checkpointSourceProblem({ hfRepo: null, downloadUrl: "http://example.com/m" }).field, "download_url");
});

test("every family a target can carry has a full recipe", () => {
  for (const family of FAMILIES) {
    assert.deepEqual(
      Object.keys(FAMILY_DEFAULTS[family]).sort(),
      TRAINING_PARAM_KEYS.slice().sort(),
      `${family}: a recipe missing a key writes an incomplete target row`,
    );
  }
});

test("the app offers exactly the families both workers can train", () => {
  // Both GPU workers declare their supported families by hand, so a family the app
  // offers but a worker rejects is an option nothing can ever produce — it is refused at
  // input validation after the operator has already picked it.
  assert.deepEqual(CHECKPOINT_FAMILIES.slice().sort(), ["flux", "krea", "sdxl"]);
});

test("the post-training test renders one prompt at three weights on one seed, sized by effort", () => {
  // A first run lists, in plain words, one prompt for likeness and one unseen setting.
  const defaults = defaultTestPrompts({ testPrompt: null, type: "character" });
  assert.deepEqual(defaults, ["A portrait in soft daylight", "Walking through a busy night market, neon signs, candid photo"]);
  const newSetting = defaults[1];
  // A LoRA whose creator set the older single prompt keeps it in place of the likeness words.
  assert.deepEqual(defaultTestPrompts({ testPrompt: " me1char on a boat ", type: "character" }), ["me1char on a boat", newSetting]);
  assert.deepEqual(defaultTestPrompts({ testPrompt: null, type: "unknown" }), []);
  const sweep = buildTestSweep({ prompts: defaults, effort: "standard", seed: 7 });
  assert.deepEqual(
    sweep,
    defaults.flatMap((prompt) =>
      [0.6, 0.8, 1.0].map((lora_weight) => ({ prompt, lora_weight, seed: 7, width: 1024, height: 1024 })),
    ),
  );
  // The creator's list renders as listed; Low renders smaller; a LoRA from before effort renders at Standard's size.
  const low = buildTestSweep({ prompts: ["me1char on a beach"], effort: "low", seed: 7 });
  assert.deepEqual([...new Set(low.map((render) => render.prompt))], ["me1char on a beach"]);
  assert.ok(low.every((render) => render.width === 768 && render.height === 768));
  assert.equal(buildTestSweep({ prompts: ["x", "  "], effort: null, seed: 1 }).length, 3);
  assert.equal(buildTestSweep({ prompts: [], effort: "max", seed: 1 }), null);
  // A retrain keeps the list, so versions compare like for like, and adds what was rated
  // in the places left free; a rated prompt already listed renders once.
  const promptsOf = (renders) => [...new Set(renders.map((render) => render.prompt))];
  assert.deepEqual(promptsOf(buildTestSweep({ prompts: ["x", newSetting], replay: ["me1char, red dress", "x"], effort: "max", seed: 7 })), ["x", newSetting, "me1char, red dress"]);
  // Four prompts is the trainer's twelve-render limit, so a full list leaves no place for a replay.
  assert.deepEqual(promptsOf(buildTestSweep({ prompts: ["a", "b", "c", "d"], replay: ["e"], effort: "max", seed: 7 })), ["a", "b", "c", "d"]);
});

test("a retrain replays the prompts rated on the run before, thumbs-down first, on the target's first test seed", () => {
  const batch = (id, runId, prompts, createdAt = "2026-12-01T00:00:00Z", source) => ({
    id,
    createdAt,
    request: { run_id: runId, source, renders: prompts.map((prompt, index) => ({ prompt, seed: 40 + index })) },
    results: { renders: prompts.map((_, index) => ({ pathname: `${id}-${index}.png` })) },
  });
  const batches = [
    batch("old", "run-0", ["me1char, old"]),
    batch("test", "run-1", ["me1char, cafe", "me1char, cafe", "me1char, market"], "2026-12-02T00:00:00Z", "training"),
    batch("mine", "run-1", ["me1char, red dress"]),
  ];
  const ratings = new Map([
    ["old", [{ pathname: "old-0.png", rating: -1 }]],
    ["test", [{ pathname: "test-0.png", rating: 1 }, { pathname: "test-1.png", rating: 1 }, { pathname: "test-2.png", rating: null }]],
    ["mine", [{ pathname: "mine-0.png", rating: -1 }]],
  ]);
  // Only run-1's ratings; the thumbs-down first; each prompt once; a note alone does not count.
  assert.deepEqual(ratedPromptsToReplay(batches, ratings, "run-1"), ["me1char, red dress", "me1char, cafe"]);
  assert.deepEqual(ratedPromptsToReplay(batches, ratings, "run-9"), []);

  // The seed is the earliest trainer test's; creator renders do not set it.
  assert.equal(testSeedOf([batch("later", "run-2", ["x"], "2026-12-05T00:00:00Z", "training"), ...batches]), 40);
  assert.equal(testSeedOf([batch("mine", "run-1", ["x"])]), null);

  // Words an earlier test had written keep their prompt, so versions render the same thing.
  const written = writtenTestPrompts([
    { request: { source: "training", renders: [{ prompt: "me1char, cafe", description: "In a cafe" }, { prompt: "me1char, x" }] } },
    { request: { renders: [{ prompt: "me1char, mine", description: "Mine" }] } },
  ]);
  assert.deepEqual([...written], [["In a cafe", "me1char, cafe"]]);
});
