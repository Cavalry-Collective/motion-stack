import { randomInt } from "node:crypto";

import { badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import { isTerminal } from "../../jobs/domain/job.js";
import { clothingTarget } from "../../workflows/domain/clothing.js";
import {
  captionWithTrigger,
  datasetFingerprint,
  defaultReferenceRepeats,
  isTrainableImage,
  referenceEntries,
  referenceImages,
  selectTrainableItems,
} from "../domain/dataset-zip.js";
import { isSameTraining, proposeRetrain } from "../domain/retrain-change.js";
import { buildTestSweep, defaultTestPrompts, ratedPromptsToReplay, testSeedOf, writtenTestPrompts } from "../domain/train-job.js";
import { paramsFromSettings, withBudgetRepeats } from "../domain/training-params.js";

/**
 * What the last finished version of a target trained on, read back from the job that ran
 * it: its parameters as sent, its dataset's fingerprint and size, how many reference images
 * it repeated and how often, and its seed. A run from before the record existed falls back
 * to its sent parameters and today's dataset size.
 */
function makeReadLastVersion({ runsRepo, jobsRepo }) {
  return async function readLastVersion(target, itemCount) {
    const runs = await runsRepo.listByTarget(target.id);
    const latest = runs.at(-1) ?? null;
    const previous = runs.findLast((run) => run.status === "succeeded") ?? null;
    if (!previous) return { latest, latestReason: null, previous: null };
    const job = previous.jobId ? await jobsRepo.findById(previous.jobId) : null;
    const record = job?.payload?.training ?? null;
    const latestJob = latest && latest !== previous && latest.jobId ? await jobsRepo.findById(latest.jobId) : null;
    const seed = previous.progress?.seed;
    return {
      latest,
      latestReason: latestJob?.payload?.training?.reason ?? null,
      previous: {
        run: previous,
        params: job?.payload?.input?.params ?? target.params,
        itemCount: record?.itemCount ?? itemCount,
        photoRepeats: record?.photoRepeats ?? 0,
        photoCount: record?.photoCount ?? null,
        datasetFingerprint: record?.datasetFingerprint ?? null,
        seed: Number.isInteger(seed) ? seed : undefined,
      },
    };
  };
}

/**
 * The reference images one repeat adds to the dataset (../domain/dataset-zip.js
 * `referenceImages`): the creator's photos the worker can train on, and a face crop of each
 * for a character. An uploaded dataset has no photos.
 */
async function trainableReferenceImages(referencesRepo, workflow) {
  const photos = (await referencesRepo.listByWorkflow(workflow.id)).filter((reference) => isTrainableImage(reference.pathname));
  return referenceImages({ type: workflow.type, photos, clothingChanged: Boolean(clothingTarget(workflow)) });
}

/**
 * GET /workflows/:id/retrain-proposal — what training again would change for a
 * thumbs-down reason, so Train can show it before anything is spent.
 */
export function makeRetrainProposal({ workflowsRepo, trainingTargetsRepo, datasetItemsRepo, runsRepo, jobsRepo, referencesRepo }) {
  const readLastVersion = makeReadLastVersion({ runsRepo, jobsRepo });
  return async function retrainProposal(workflowId, { target_id: targetId, reason }) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");
    const target = (await trainingTargetsRepo.listByWorkflow(workflowId)).find((each) => each.id === targetId);
    if (!target) throw notFound("TARGET_NOT_FOUND", "That training target is not on this workflow.");
    const items = await datasetItemsRepo.listByWorkflow(workflowId);
    const itemCount = items.filter((item) => item.status === "generated" && item.currentVersionId).length;
    const { previous } = await readLastVersion(target, itemCount);
    if (!previous) throw conflict("NO_TRAINED_VERSION", "Train a first version before training again.");
    const images = await trainableReferenceImages(referencesRepo, workflow);
    const proposal = proposeRetrain({ reason, previous, photoCount: images.length });
    return { ...proposal, family: target.family, version: previous.run.runNumber + 1 };
  };
}

/**
 * POST /workflows/:id/train — the Targets screen's "Queue N trainings".
 *
 * One dataset, N targets, N jobs: the zip is built once and every target trains from the
 * same URL, because a LoRA is architecture-locked but the dataset is not
 * (apps/lora-studio/workers/CONTRACTS.md "`lora-train`").
 *
 * Training again carries the change a thumbs-down reason maps to
 * (../domain/retrain-change.js), applied to the last version's own parameters. A run that
 * would repeat the last version exactly is refused: it costs GPU time and changes nothing.
 *
 * Order matters. Everything that can be checked cheaply is checked first, then the zip is
 * built, then jobs are submitted — so a workflow that fails validation has spent no GPU
 * time and written no run rows.
 */
export function makeStartTraining({
  workflowsRepo,
  trainingTargetsRepo,
  datasetItemsRepo,
  runsRepo,
  jobsRepo,
  referencesRepo,
  runpodEndpoints,
  buildDatasetZip,
  trainingSubmitter,
  settingsRepo,
  previewBatchesRepo,
  renderRatingsRepo,
  suggestPrompt,
}) {
  const readLastVersion = makeReadLastVersion({ runsRepo, jobsRepo });

  /**
   * Settings → Training is the only place a recipe is edited, so it has to win over
   * whatever the target row was created with — otherwise editing the parameters and then
   * pressing Queue trains the numbers the target happened to be born with. The resolved
   * set is written back, so the stored row is a record of what actually ran.
   *
   * @param {{ id: string, family: string, params: object }[]} targets
   */
  async function resolveParamsFromSettings(targets) {
    const settings = await settingsRepo.find();
    const resolved = [];
    for (const target of targets) {
      const params = paramsFromSettings(target.family, settings?.defaults);
      if (JSON.stringify(params) === JSON.stringify(target.params)) {
        resolved.push(target);
        continue;
      }
      resolved.push(await trainingTargetsRepo.update(target.id, { params, outputName: null }));
    }
    return resolved;
  }
  /**
   * A training run is the most expensive thing this app can start — tens of minutes of a
   * 24-48 GB GPU per target. Nothing about the request is idempotent, so a double-click, a
   * retried POST, or a second tab would queue the same target again and pay twice for the
   * same dataset. Requeue already refuses a run that has not finished
   * (./manage-runs.js "RUN_STILL_RUNNING"); this is the same rule at the other entry point.
   *
   * @param {{ id: string, checkpointDisplay?: string, checkpointId: string }[]} targets
   */
  async function assertNoRunInFlight(targets) {
    const busy = [];
    for (const target of targets) {
      const runs = await runsRepo.listByTarget(target.id);
      if (runs.some((run) => !isTerminal(run.status))) {
        busy.push(target.checkpointDisplay ?? target.checkpointId);
      }
    }
    if (busy.length > 0) {
      throw conflict(
        "TRAINING_ALREADY_RUNNING",
        `${busy.join(", ")} already has a training run in flight — wait for it, or terminate it first.`,
      );
    }
  }

  /**
   * The creator lists test prompts in plain words; each is written into the model's prompt
   * format here. Words an earlier version already had written keep that prompt, so versions
   * render the same thing. When the writer is unavailable, the words go as they are, after
   * the trigger word.
   */
  async function writeTestPrompts({ workflow, words, written }) {
    const prompts = [];
    for (const each of words) {
      let prompt = written.get(each);
      if (!prompt) {
        try {
          prompt = (await suggestPrompt(workflow.id, { description: each.slice(0, 500) })).prompt;
        } catch {
          prompt = captionWithTrigger({ triggerWord: workflow.triggerWord, caption: each });
        }
      }
      prompts.push({ prompt, description: each });
    }
    return prompts;
  }

  /**
   * What the trainer renders after its last step. A retrain keeps the target's test seed
   * and replays the prompts rated on the run before, so its images differ from that run's
   * only by what training changed.
   */
  async function postTrainingTest({ workflow, target, previous, batches, ratingsByBatch }) {
    const targetBatches = batches.filter((batch) => batch.targetId === target.id);
    const written = writtenTestPrompts(targetBatches);
    const listed = await writeTestPrompts({
      workflow,
      words: workflow.testPrompts ?? defaultTestPrompts({ testPrompt: workflow.testPrompt, type: workflow.type }),
      written,
    });
    const descriptionOf = new Map([...written].map(([words, prompt]) => [prompt, words]));
    for (const { prompt, description } of listed) descriptionOf.set(prompt, description);
    const finalSamples = buildTestSweep({
      prompts: listed.map(({ prompt }) => prompt),
      replay: previous ? ratedPromptsToReplay(targetBatches, ratingsByBatch, previous.run.id) : [],
      effort: workflow.effort,
      seed: testSeedOf(targetBatches) ?? randomInt(2 ** 31),
    });
    const testPrompts = [...new Set((finalSamples ?? []).map((render) => render.prompt))].map((prompt) => ({
      prompt,
      description: descriptionOf.get(prompt) ?? null,
    }));
    return { finalSamples, testPrompts };
  }

  return async function startTraining(workflowId, { target_ids: targetIds, seed, reason } = {}) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");
    if (!workflow.triggerWord) {
      throw badRequest(
        "TRIGGER_WORD_REQUIRED",
        "Set the workflow's trigger word before training — every caption has to start with it.",
      );
    }

    const allTargets = await trainingTargetsRepo.listByWorkflow(workflowId);
    const targets = targetIds
      ? allTargets.filter((target) => targetIds.includes(target.id))
      : allTargets;

    if (targets.length === 0) {
      throw badRequest("TARGETS_REQUIRED", "Add at least one training target first.");
    }
    if (targetIds && targets.length !== targetIds.length) {
      throw badRequest("TARGET_NOT_FOUND", "One of the selected targets is not on this workflow.");
    }
    if (reason && targets.length !== 1) {
      throw badRequest("RETRAIN_ONE_TARGET", "Train one target again at a time, so its change is clear.");
    }

    await assertNoRunInFlight(targets);

    const items = await datasetItemsRepo.listByWorkflow(workflowId);
    const trainable = selectTrainableItems(items);
    const images = await trainableReferenceImages(referencesRepo, workflow);

    // Each target's parameters, photo repeats and seed, checked before anything is built.
    const resolved = await resolveParamsFromSettings(targets);
    const plans = [];
    for (const target of resolved) {
      const last = await readLastVersion(target, trainable.length);
      // A retry of a failed or stopped retrain carries the change that run was started with.
      const retried = last.latest && last.latest !== last.previous?.run && isTerminal(last.latest.status);
      const retrainReason = reason ?? (retried ? last.latestReason : null);
      let params = target.params;
      let photoRepeats = defaultReferenceRepeats(workflow.type);
      if (retrainReason) {
        if (!last.previous) throw badRequest("NO_TRAINED_VERSION", "Train a first version before training again.");
        const proposal = proposeRetrain({ reason: retrainReason, previous: last.previous, photoCount: images.length });
        if (proposal.kind === "dataset") {
          throw badRequest(
            "RETRAIN_NEEDS_DATASET",
            "This reason is fixed in the dataset, not by training again. Add or fix images first.",
          );
        }
        if (proposal.kind === "exhausted") {
          throw badRequest(
            "RETRAIN_NOTHING_TO_CHANGE",
            "Training has nothing left to change for this reason. The dataset is the likely problem.",
          );
        }
        ({ params, photoRepeats } = proposal);
      }
      const runSeed = seed ?? last.previous?.seed;
      const references = referenceEntries({ triggerWord: workflow.triggerWord, family: workflow.family, images, repeats: photoRepeats });
      const fingerprint = datasetFingerprint({ triggerWord: workflow.triggerWord, items: trainable, references });
      const imageCount = trainable.length + references.length;
      if (
        last.previous &&
        isSameTraining(last.previous, { params: withBudgetRepeats(params, imageCount), datasetFingerprint: fingerprint, seed: runSeed })
      ) {
        throw badRequest(
          "TRAINING_UNCHANGED",
          "This would train exactly what the last version did: the same dataset, parameters and seed. Say what is wrong with it, or change the dataset, first.",
        );
      }
      plans.push({ target: { ...target, params }, last, photoRepeats, references, runSeed, fingerprint, retrainReason });
    }

    // Checked before the zip is built: a dataset uploaded against a missing endpoint is
    // wasted work, and the guard is free.
    await runpodEndpoints.forKind("lora_train");

    // A retrain is one target, so one zip still serves every plan: the plan that repeats
    // the reference images most decides them.
    const { references } = plans.reduce((most, plan) => (plan.photoRepeats > most.photoRepeats ? plan : most));
    const dataset = await buildDatasetZip({
      workflowId,
      triggerWord: workflow.triggerWord,
      items: trainable,
      references,
      // One zip, N targets — the manifest records the largest resolution any target will
      // train at, so it never understates what the images are expected to support.
      resolution: Math.max(...plans.map((plan) => plan.target.params.resolution ?? 1024)),
    });

    const batches = await previewBatchesRepo.listByWorkflow(workflowId);
    const ratingsByBatch = await renderRatingsRepo.listByBatches(batches.map((batch) => batch.id));

    const runs = [];
    for (const plan of plans) {
      const test = await postTrainingTest({ workflow, target: plan.target, previous: plan.last.previous, batches, ratingsByBatch });
      runs.push(
        await trainingSubmitter.submit({
          workflowId,
          workflow,
          target: plan.target,
          datasetLocator: dataset.locator,
          imageCount: dataset.count,
          seed: plan.runSeed,
          finalSamples: test.finalSamples,
          record: {
            datasetFingerprint: plan.fingerprint,
            itemCount: trainable.length,
            photoRepeats: plan.photoRepeats,
            photoCount: images.length,
            reason: plan.retrainReason,
            testPrompts: test.testPrompts,
          },
        }),
      );
    }

    return { dataset: { pathname: dataset.locator, bytes: dataset.bytes, count: dataset.count }, runs };
  };
}
