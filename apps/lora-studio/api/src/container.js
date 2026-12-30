import { asFunction, asValue, createContainer } from "awilix";

import {
  makeFixedAuthenticatorSecrets,
  makeRandomAuthenticatorSecrets,
} from "./modules/auth/repo/authenticator-secrets.js";
import { makeCredentialsRepo } from "./modules/auth/repo/credentials.repo.js";
import { renderQrCodeSvg } from "./modules/auth/repo/qr-code.js";
import { makeAuthenticate } from "./modules/auth/service/authenticate.js";
import { makeCheckSecondFactor } from "./modules/auth/service/check-second-factor.js";
import {
  makeConfirmReEnrolment,
  makeConfirmSignInEnrolment,
  makeStartReEnrolment,
  makeStartSignInEnrolment,
} from "./modules/auth/service/enrolment.js";
import { makeGetSignInStatus, makeSetUpPassword, makeVerifySignInCode } from "./modules/auth/service/sign-in.js";
import { makeGetTwoFactorStatus, makeRegenerateRecoveryCodes } from "./modules/auth/service/two-factor-settings.js";
import { makeDatasetItemsRepo } from "./modules/dataset/repo/dataset-items.repo.js";
import { makeItemVersionsRepo } from "./modules/dataset/repo/item-versions.repo.js";
import { makeDeleteItem } from "./modules/dataset/service/delete-item.js";
import { makeExpandWorkflow } from "./modules/dataset/service/expand-workflow.js";
import { makeListItems } from "./modules/dataset/service/list-items.js";
import { makeListVersions } from "./modules/dataset/service/list-versions.js";
import { makeRegenerateItem } from "./modules/dataset/service/regenerate-item.js";
import { makeRevertItem } from "./modules/dataset/service/revert-item.js";
import { makeCheckItemFidelity } from "./modules/dataset/service/check-item-fidelity.js";
import { makeGenerateItemThumbnail } from "./modules/dataset/service/generate-item-thumbnail.js";
import { makeRunCaptionsJob } from "./modules/dataset/service/run-captions-job.js";
import { makeSubmitItemGeneration } from "./modules/dataset/service/submit-item-generation.js";
import { makeSubmitDatasetBatch } from "./modules/dataset/service/submit-dataset-batch.js";
import { makeUpdateItem } from "./modules/dataset/service/update-item.js";
import { makeUploadItems } from "./modules/dataset/service/upload-items.js";
import { makeFixtureGemini } from "./modules/gemini/repo/fixture-gemini.js";
import { makeRestGemini } from "./modules/gemini/repo/rest-gemini.js";
import { makeProviderRouter } from "./modules/gemini/repo/provider-router.gemini.js";
import { makeRestGrok } from "./modules/gemini/repo/rest-grok.js";
import { makeJobsRepo } from "./modules/jobs/repo/jobs.repo.js";
import { makeHandleRunpodWebhook } from "./modules/jobs/service/handle-runpod-webhook.js";
import { makeListJobs } from "./modules/jobs/service/list-jobs.js";
import { makeDismissJob } from "./modules/jobs/service/dismiss-job.js";
import { makeListJobsInFlight } from "./modules/jobs/service/list-jobs-in-flight.js";
import { makeRerunJob } from "./modules/jobs/service/rerun-job.js";
import { makeMintUploadToken } from "./modules/jobs/service/mint-upload-token.js";
import { makeRecordJobProgress } from "./modules/jobs/service/record-job-progress.js";
import {
  makeReconcileInFlightJobs,
  makeReconcileWorkflowJobs,
} from "./modules/jobs/service/reconcile-runpod-jobs.js";
import { makeRenderRatingsRepo } from "./modules/preview/repo/render-ratings.repo.js";
import { makePreviewBatchesRepo } from "./modules/preview/repo/preview-batches.repo.js";
import { makeCreatePreview } from "./modules/preview/service/create-preview.js";
import { makeDeletePreviewBatch, makeDeletePreviewRender, makeRateRender, makeSetListedRenders } from "./modules/preview/service/delete-previews.js";
import { makeListPreviews } from "./modules/preview/service/list-previews.js";
import { makeScoreTrainingTest } from "./modules/preview/service/score-training-test.js";
import { makeSuggestPrompt } from "./modules/preview/service/suggest-prompt.js";
import { makeCivitaiPublisher } from "./modules/publishing/repo/civitai.publisher.js";
import { makePublishesRepo } from "./modules/publishing/repo/publishes.repo.js";
import { makeStubPublisher } from "./modules/publishing/repo/stub.publisher.js";
import { makeTensorartPublisher } from "./modules/publishing/repo/tensorart.publisher.js";
import { makeDraftListing } from "./modules/publishing/service/draft-listing.js";
import { makeListDeliverables } from "./modules/publishing/service/list-deliverables.js";
import { makePublishWorkflow } from "./modules/publishing/service/publish-workflow.js";
import { makeRecordPublish } from "./modules/publishing/service/record-publish.js";
import { makeClearPublish } from "./modules/publishing/service/clear-publish.js";
import { makeRestRunpodAdmin } from "./modules/runpod/repo/rest-runpod-admin.js";
import { makeRestRunpod } from "./modules/runpod/repo/rest-runpod.js";
import { makeStubRunpodAdmin } from "./modules/runpod/repo/stub-runpod-admin.js";
import { makeStubRunpod } from "./modules/runpod/repo/stub-runpod.js";
import { makeCancelRunpodJob } from "./modules/runpod/service/cancel-runpod-job.js";
import { makeCycleEndpointWorkers } from "./modules/runpod/service/cycle-endpoint-workers.js";
import { makeEndpointIds } from "./modules/runpod/service/endpoint-ids.js";
import { makeCheckReadiness } from "./modules/runpod/service/check-readiness.js";
import { makeListEndpointHealth } from "./modules/runpod/service/list-endpoint-health.js";
import { makeListWorkers } from "./modules/runpod/service/list-workers.js";
import { makeManagePool } from "./modules/runpod/service/manage-pool.js";
import { makeEnsurePool } from "./modules/runpod/service/ensure-pool.js";
import { makeChangePassword } from "./modules/settings/service/change-password.js";
import { makeEnsureSettingsSeeded } from "./modules/settings/service/ensure-settings-seeded.js";
import { makeGetSettings } from "./modules/settings/service/get-settings.js";
import { makeTestToken } from "./modules/settings/service/test-token.js";
import { makeUpdateSettings } from "./modules/settings/service/update-settings.js";
import { makeRestTokenTests } from "./modules/settings/repo/rest-token-tests.js";
import { makeSettingsRepo } from "./modules/settings/repo/settings.repo.js";
import { makeStubTokenTests } from "./modules/settings/repo/stub-token-tests.js";
import { makeReceiveBlobUpload } from "./modules/storage/service/receive-blob-upload.js";
import { makeLocalDirStorage } from "./modules/storage/repo/local-dir.storage.js";
import { makeLocalDirUploadTokens } from "./modules/storage/repo/local-dir.upload-tokens.js";
import { makeVercelBlobStorage } from "./modules/storage/repo/vercel-blob.storage.js";
import { makeVercelBlobUploadTokens } from "./modules/storage/repo/vercel-blob.upload-tokens.js";
import { makeCheckpointsRepo } from "./modules/training/repo/checkpoints.repo.js";
import { makeRunsRepo } from "./modules/training/repo/runs.repo.js";
import { makeTrainingTargetsRepo } from "./modules/training/repo/training-targets.repo.js";
import { makeAuthoriseCheckpointDownload } from "./modules/training/service/authorise-checkpoint-download.js";
import { makeBuildDatasetZip } from "./modules/training/service/build-dataset-zip.js";
import { makeCropReferenceFace } from "./modules/training/service/crop-reference-face.js";
import { makeManageCheckpoints } from "./modules/training/service/manage-checkpoints.js";
import { makeManageRuns } from "./modules/training/service/manage-runs.js";
import { makeManageTargets } from "./modules/training/service/manage-targets.js";
import { makeRetrainProposal, makeStartTraining } from "./modules/training/service/start-training.js";
import { makeTrainingSubmitter } from "./modules/training/service/training-submitter.js";
import { makePlansRepo } from "./modules/workflows/repo/plans.repo.js";
import { makeReferencesRepo } from "./modules/workflows/repo/references.repo.js";
import { makeWorkflowsRepo } from "./modules/workflows/repo/workflows.repo.js";
import { makeAddReference } from "./modules/workflows/service/add-reference.js";
import { makePrepareReferenceReplacement } from "./modules/workflows/service/replace-reference-image.js";
import { makeRefineReference } from "./modules/workflows/service/refine-reference.js";
import { makeCreateWorkflow } from "./modules/workflows/service/create-workflow.js";
import { makeDeleteWorkflow } from "./modules/workflows/service/delete-workflow.js";
import { makeDuplicateWorkflow } from "./modules/workflows/service/duplicate-workflow.js";
import { makeGeneratePlan } from "./modules/workflows/service/generate-plan.js";
import { makeGenerateTriggerWord } from "./modules/workflows/service/generate-trigger-word.js";
import { makeGetWorkflow } from "./modules/workflows/service/get-workflow.js";
import { makeListWorkflows } from "./modules/workflows/service/list-workflows.js";
import { makeRemoveReference } from "./modules/workflows/service/remove-reference.js";
import { makeTerminateJob, makeTerminateJobs } from "./modules/workflows/service/terminate-jobs.js";
import { makeUpdatePlanSettings } from "./modules/workflows/service/update-plan-settings.js";
import { makeRegeneratePlanSlot } from "./modules/workflows/service/regenerate-plan-slot.js";
import { makeUpdatePlanSlot } from "./modules/workflows/service/update-plan-slot.js";
import { makeRemovePlanSlot } from "./modules/workflows/service/remove-plan-slot.js";
import { makeUpdateWorkflow } from "./modules/workflows/service/update-workflow.js";
import { createPool, makeWithTransaction } from "./shared/aspects/db.js";
import { loadEnv } from "./shared/aspects/env.js";
import { hashPassword, verifyPassword } from "./shared/utils/password.js";
import { deriveTokenKey, makeTokenCipher } from "./shared/utils/token-cipher.js";
import { isTestMode } from "./shared/utils/runtime-mode.js";

// The single composition root (apps/lora-studio/api/CLAUDE.md "Wiring"; stacks/vercel-csr/backend.md
// "Composition root"). Rings never import awilix directly — they receive dependencies
// through this container, resolved once at boot. Tests replace any registration by name
// through `overrides`.
export function buildContainer({ env, overrides = {} } = {}) {
  const container = createContainer();

  container.register({
    env: asValue(env ?? loadEnv()),

    // Infrastructure
    pool: asFunction(createPool).singleton(),
    withTransaction: asFunction(makeWithTransaction).singleton(),
    hashPassword: asValue(hashPassword),
    verifyPassword: asValue(verifyPassword),
    renderQrCode: asValue(renderQrCodeSvg),
    // Test mode enrols every authenticator with one documented key, so the e2e journeys
    // can compute codes; checking a code is the same in both modes
    // (add-ons/test-mode/README.md).
    authenticatorSecrets: asFunction(({ env: config }) =>
      isTestMode(config) ? makeFixedAuthenticatorSecrets() : makeRandomAuthenticatorSecrets(),
    ).singleton(),
    tokenCipher: asFunction(({ env: config }) =>
      makeTokenCipher(deriveTokenKey(config.SESSION_SECRET)),
    ).singleton(),

    // Outward ports (storage, upload tokens, Gemini, RunPod) — one boot-time selection
    // per deployment between the real adapter and its stub, per
    // src/shared/utils/runtime-mode.js.
    storagePort: asFunction(({ env: config }) =>
      !config.BLOB_READ_WRITE_TOKEN || isTestMode(config)
        ? makeLocalDirStorage({ env: config })
        : makeVercelBlobStorage({ env: config }),
    ).singleton(),
    // Follows storagePort's selection exactly: a client token is only meaningful against
    // the same store the rest of the app writes to.
    uploadTokenPort: asFunction(({ env: config }) =>
      !config.BLOB_READ_WRITE_TOKEN || isTestMode(config)
        ? makeLocalDirUploadTokens({ env: config })
        : makeVercelBlobUploadTokens({ env: config }),
    ).singleton(),
    // Grok vs Gemini is the one port choice that is NOT boot-time: it is an operator
    // setting (defaults.planner_provider), so it can be changed from Advanced
    // configuration without a redeploy, and so a key saved there is reachable at all
    // (repo/provider-router.gemini.js).
    geminiPort: asFunction(({ env: config, settingsRepo, tokenCipher: cipher }) =>
      isTestMode(config)
        ? makeFixtureGemini()
        : makeProviderRouter({
            settingsRepo,
            grok: makeRestGrok({ env: config, settingsRepo, tokenCipher: cipher }),
            gemini: makeRestGemini({ env: config, settingsRepo, tokenCipher: cipher }),
          }),
    ).singleton(),
    // Every submission passes the pool check first, here rather than in each submitter,
    // so a new kind of job cannot skip it.
    runpodPort: asFunction(({ env: config, settingsRepo, tokenCipher: cipher, storagePort: storage, ensurePool }) => {
      const port = isTestMode(config)
        ? makeStubRunpod({ storagePort: storage })
        : makeRestRunpod({ env: config, settingsRepo, tokenCipher: cipher });
      return {
        ...port,
        async submit(endpointId, ...rest) {
          await ensurePool.forEndpoint(endpointId);
          return port.submit(endpointId, ...rest);
        },
      };
    }).singleton(),
    ensurePool: asFunction(makeEnsurePool).singleton(),
    runpodEndpoints: asFunction(makeEndpointIds).singleton(),
    runpodCancelPort: asFunction(makeCancelRunpodJob).singleton(),
    runpodAdminPort: asFunction(({ env: config, settingsRepo, tokenCipher: cipher }) =>
      isTestMode(config)
        ? makeStubRunpodAdmin()
        : makeRestRunpodAdmin({ env: config, settingsRepo, tokenCipher: cipher }),
    ).singleton(),
    // Test mode's stub health never reports zero live workers on its own (it always
    // answers "healthy" so job submission never fails over), so the drain-confirmation
    // poll below would otherwise run out its real ~20s window for nothing every time a
    // suite exercises the reset action.
    cycleEndpointWorkers: asFunction(
      ({
        env: config,
        runpodEndpoints: endpointIds,
        runpodAdminPort: adminPort,
        runpodPort: port,
      }) =>
        makeCycleEndpointWorkers({
          endpointIds,
          runpodAdminPort: adminPort,
          runpodPort: port,
          ...(isTestMode(config) ? { drainPollIntervalMs: 5, drainPollAttempts: 2, restoreRetryDelayMs: 1 } : {}),
        }),
    ).singleton(),
    checkReadiness: asFunction(makeCheckReadiness).singleton(),
    listEndpointHealth: asFunction(makeListEndpointHealth).singleton(),
    listWorkers: asFunction(makeListWorkers).singleton(),
    managePool: asFunction(makeManagePool).singleton(),
    // One publisher per destination, keyed by the destination name the publish DTO
    // validates against (modules/publishing/domain/publisher-port.js). Neither real
    // adapter can publish today — both destinations document read-only APIs — so both
    // answer PUBLISH_UNSUPPORTED; the stubs are what make the Deliver flow drivable
    // locally.
    publisherPorts: asFunction(({ env: config }) =>
      isTestMode(config)
        ? {
            civitai: makeStubPublisher({ destination: "civitai" }),
            tensorart: makeStubPublisher({ destination: "tensorart" }),
          }
        : { civitai: makeCivitaiPublisher(), tensorart: makeTensorartPublisher() },
    ).singleton(),
    // Named dependencies, not the cradle itself: the adapter's optional `fetchImpl`
    // parameter defaults only when it is *absent*, and destructuring it off the cradle
    // proxy resolves it instead — which throws, because nothing registers it.
    tokenTestPort: asFunction((cradle) =>
      isTestMode(cradle.env)
        ? makeStubTokenTests({ settingsRepo: cradle.settingsRepo })
        : makeRestTokenTests({
            env: cradle.env,
            settingsRepo: cradle.settingsRepo,
            tokenCipher: cradle.tokenCipher,
            runpodEndpoints: cradle.runpodEndpoints,
          }),
    ).singleton(),

    // Repos
    settingsRepo: asFunction(makeSettingsRepo).singleton(),
    credentialsRepo: asFunction(makeCredentialsRepo).singleton(),
    workflowsRepo: asFunction(makeWorkflowsRepo).singleton(),
    referencesRepo: asFunction(makeReferencesRepo).singleton(),
    plansRepo: asFunction(makePlansRepo).singleton(),
    datasetItemsRepo: asFunction(makeDatasetItemsRepo).singleton(),
    itemVersionsRepo: asFunction(makeItemVersionsRepo).singleton(),
    trainingTargetsRepo: asFunction(makeTrainingTargetsRepo).singleton(),
    checkpointsRepo: asFunction(makeCheckpointsRepo).singleton(),
    runsRepo: asFunction(makeRunsRepo).singleton(),
    previewBatchesRepo: asFunction(makePreviewBatchesRepo).singleton(),
    renderRatingsRepo: asFunction(makeRenderRatingsRepo).singleton(),
    publishesRepo: asFunction(makePublishesRepo).singleton(),
    jobsRepo: asFunction(makeJobsRepo).singleton(),

    // Use cases — auth & settings
    authenticate: asFunction(makeAuthenticate).singleton(),
    checkSecondFactor: asFunction(makeCheckSecondFactor).singleton(),
    getSignInStatus: asFunction(makeGetSignInStatus).singleton(),
    setUpPassword: asFunction(makeSetUpPassword).singleton(),
    verifySignInCode: asFunction(makeVerifySignInCode).singleton(),
    startSignInEnrolment: asFunction(makeStartSignInEnrolment).singleton(),
    confirmSignInEnrolment: asFunction(makeConfirmSignInEnrolment).singleton(),
    startReEnrolment: asFunction(makeStartReEnrolment).singleton(),
    confirmReEnrolment: asFunction(makeConfirmReEnrolment).singleton(),
    getTwoFactorStatus: asFunction(makeGetTwoFactorStatus).singleton(),
    regenerateRecoveryCodes: asFunction(makeRegenerateRecoveryCodes).singleton(),
    // The session guard's per-request read (shared/aspects/auth.js).
    readSessionEpoch: asFunction(({ credentialsRepo }) => () => credentialsRepo.readSessionEpoch()).singleton(),
    ensureSettingsSeeded: asFunction(makeEnsureSettingsSeeded).singleton(),
    getSettings: asFunction(makeGetSettings).singleton(),
    updateSettings: asFunction(makeUpdateSettings).singleton(),
    changePassword: asFunction(makeChangePassword).singleton(),
    testToken: asFunction(makeTestToken).singleton(),

    // Use cases — workflows, references, plan
    createWorkflow: asFunction(makeCreateWorkflow).singleton(),
    listWorkflows: asFunction(makeListWorkflows).singleton(),
    getWorkflow: asFunction(makeGetWorkflow).singleton(),
    updateWorkflow: asFunction(makeUpdateWorkflow).singleton(),
    terminateJobs: asFunction(makeTerminateJobs).singleton(),
    terminateJob: asFunction(makeTerminateJob).singleton(),
    deleteWorkflow: asFunction(makeDeleteWorkflow).singleton(),
    duplicateWorkflow: asFunction(makeDuplicateWorkflow).singleton(),
    addReference: asFunction(makeAddReference).singleton(),
    removeReference: asFunction(makeRemoveReference).singleton(),
    refineReference: asFunction(makeRefineReference).singleton(),
    prepareReferenceReplacement: asFunction(makePrepareReferenceReplacement).singleton(),
    generatePlan: asFunction(makeGeneratePlan).singleton(),
    generateTriggerWord: asFunction(makeGenerateTriggerWord).singleton(),
    updatePlanSettings: asFunction(makeUpdatePlanSettings).singleton(),
    updatePlanSlot: asFunction(makeUpdatePlanSlot).singleton(),
    removePlanSlot: asFunction(makeRemovePlanSlot).singleton(),
    regeneratePlanSlot: asFunction(makeRegeneratePlanSlot).singleton(),

    // Use cases — dataset items (review + upload modes) & captions
    listItems: asFunction(makeListItems).singleton(),
    updateItem: asFunction(makeUpdateItem).singleton(),
    listVersions: asFunction(makeListVersions).singleton(),
    revertItem: asFunction(makeRevertItem).singleton(),
    deleteItem: asFunction(makeDeleteItem).singleton(),
    uploadItems: asFunction(makeUploadItems).singleton(),
    runCaptionsJob: asFunction(makeRunCaptionsJob).singleton(),

    // Use cases — dataset generation on RunPod
    submitItemGeneration: asFunction(makeSubmitItemGeneration).singleton(),
    submitDatasetBatch: asFunction(makeSubmitDatasetBatch).singleton(),
    checkItemFidelity: asFunction(makeCheckItemFidelity).singleton(),
    generateItemThumbnail: asFunction(makeGenerateItemThumbnail).singleton(),
    expandWorkflow: asFunction(makeExpandWorkflow).singleton(),
    regenerateItem: asFunction(makeRegenerateItem).singleton(),

    // Use cases — training targets, the dataset zip, and runs
    manageTargets: asFunction(makeManageTargets).singleton(),
    manageCheckpoints: asFunction(makeManageCheckpoints).singleton(),
    // Shared with preview: the single site that splices a Civitai token onto an outbound
    // job input, so no persisted payload ever holds one.
    authoriseCheckpointDownload: asFunction(makeAuthoriseCheckpointDownload).singleton(),
    cropReferenceFace: asFunction(makeCropReferenceFace).singleton(),
    buildDatasetZip: asFunction(makeBuildDatasetZip).singleton(),
    trainingSubmitter: asFunction(makeTrainingSubmitter).singleton(),
    startTraining: asFunction(makeStartTraining).singleton(),
    retrainProposal: asFunction(makeRetrainProposal).singleton(),
    manageRuns: asFunction(makeManageRuns).singleton(),

    // Use cases — preview batches
    createPreview: asFunction(makeCreatePreview).singleton(),
    listPreviews: asFunction(makeListPreviews).singleton(),
    deletePreviewBatch: asFunction(makeDeletePreviewBatch).singleton(),
    deletePreviewRender: asFunction(makeDeletePreviewRender).singleton(),
    setListedRenders: asFunction(makeSetListedRenders).singleton(),
    rateRender: asFunction(makeRateRender).singleton(),
    suggestPrompt: asFunction(makeSuggestPrompt).singleton(),
    scoreTrainingTest: asFunction(makeScoreTrainingTest).singleton(),

    // Use cases — deliver: listing draft, deliverables, publish
    listDeliverables: asFunction(makeListDeliverables).singleton(),
    draftListing: asFunction(makeDraftListing).singleton(),
    publishWorkflow: asFunction(makePublishWorkflow).singleton(),
    recordPublish: asFunction(makeRecordPublish).singleton(),
    clearPublish: asFunction(makeClearPublish).singleton(),

    // Use cases — jobs, including the RunPod/worker callbacks
    reconcileWorkflowJobs: asFunction(makeReconcileWorkflowJobs).singleton(),
    // Singleton is load-bearing, not a default: the sweep's throttle is closure state,
    // so a fresh instance per resolve would sweep on every poll.
    reconcileInFlightJobs: asFunction(makeReconcileInFlightJobs).singleton(),
    listJobs: asFunction(makeListJobs).singleton(),
    listJobsInFlight: asFunction(makeListJobsInFlight).singleton(),
    rerunJob: asFunction(makeRerunJob).singleton(),
    dismissJob: asFunction(makeDismissJob).singleton(),
    handleRunpodWebhook: asFunction(makeHandleRunpodWebhook).singleton(),
    recordJobProgress: asFunction(makeRecordJobProgress).singleton(),
    mintUploadToken: asFunction(makeMintUploadToken).singleton(),

    // Use case — the Blob client-upload protocol this backend serves itself when there is
    // no Blob store to serve it (modules/storage/service/receive-blob-upload.js).
    receiveBlobUpload: asFunction(makeReceiveBlobUpload).singleton(),

    ...overrides,
  });

  return container;
}
