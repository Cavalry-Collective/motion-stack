# Test flows

One entry per user flow, with one test file per flow. Update this index in the same change as the tests.

A flow test checks every step of the flow in one run. Lower-level tests (rules, adapters, components) sit under the flow they serve and prove one behaviour each. A behaviour is tested at one level only.

Paths: `backend/` is `apps/lora-studio/api/tests/`, `frontend/` is `apps/lora-studio/web/src/`, `e2e/` is `apps/lora-studio/web/e2e/`.

## 1. Expand path: create, plan, expand, caption, train, preview, deliver
- **Test file:** `backend/flows/expand-path.flow.test.js` (API, test-mode, no external calls)
- **Browser variant:** `e2e/expand-path.spec.ts` (desktop and phone width)
- **Steps (API):**
  1. Start: create a workflow; it lands on step 1 and the list shows its stage line.
  2. Clothing: a character keeps the photos' clothing by default; Custom is refused without a description and saved with one.
  3. Source: choose `dataset_expand`; the list moves to the Dataset stage.
  4. References: upload two images; positions are 1 and 2.
  5. Plan: configure 10 slots, generate them, hand-edit one.
  6. Review: a pool the owner stopped (limit 0, intended 0) refuses Generate with `RUNPOD_POOL_DISABLED`; no item is written.
  7. Review: a pool RunPod lowered to 0 is restored to its intended limit; a batch RunPod then refuses returns `RUNPOD_SUBMIT_REFUSED` and leaves no item behind.
  8. Review: a plan with an unanswered slot is refused with `PLAN_INCOMPLETE`; no item is written.
  9. Review: expand the plan into items, every instruction and the reference photo dressed in the chosen clothing, dealt into one batch per worker, and complete every generation job. Every image a batch returned carries its likeness check.
  10. Review: regenerate one item; a v2 is appended and the current pointer moves. A refinement then edits v2 with the correction alone and keeps the planned instruction.
  11. Review: caption the full dataset before it can train. A refined image loses its written caption and is captioned again; an edited caption stays.
  12. Targets: add an SDXL and a Flux target.
  13. Train: the dataset zip matches `CONTRACTS.md`; captions are trigger-first. A square face crop of each reference photo follows the set three times; the whole photos stay out because the clothing changes.
  14. Runs: progress, then success for both targets, with files on the run. Each run's training test carries a likeness score for every render, judged against the reference photo.
  15. Preview: render a weight sweep for the SDXL target.
  16. Deliver: the listing starts as a draft, publish to both destinations, deliverables list everything.
- **Steps (browser):** Subject with one reference, under a hint asking for 3 to 5 photos with a front, profile and back view, after Continue pressed with no photo says "Add at least one reference photo" under the photos, in a tab titled with the LoRA and the stage; Dataset shows the fixed 6/6/4 shot mix with no Focus control and Continue to train off with its reason; Edit shot prompts first writes the prompts, with Rewrite shot prompts… and no Regenerate all; Generate dataset; finished images reach Review, missing captions write themselves, Continue to train stays in view after scrolling to the last tile, the creator's photo sits in the bar rather than among the tiles, one image opens in the drawer (a sheet at phone width) with its caption read-only, and an image removed from its tile hands focus to the next tile, names the short set, shows its Undo toast clear of the bottom action bar, and comes back with Ctrl+Z.
- **Lower levels:** writing instructions with the creator's guidance (trimmed, refused past 500 characters, used for that write only) in `backend/modules/workflows/plan.routes.test.js`, its place after every hard planner rule in `backend/modules/workflows/planner.domain.test.js`, and, in `DatasetStage.test.tsx`: Continue to train always in the header, off with its reason beside it until the set can train; Generate dataset writing the shot prompts and starting the images in one press, Edit shot prompts first stopping on the prompts, and their reasons (too few, too many, prompts missing); Rewrite shot prompts… as the only rewrite of every prompt, through the guidance dialog (guidance optional, kept per LoRA for the tab, edits kept unless ticked, focus back on the button after it closes); the Generating bar split by band with Stop beside it; Regenerate and Remove on each Review tile and for ticked images (the selection's actions beside Continue to train), focus moving to the next tile after a removal, images the creator stopped named as stopped, one image being redone named in Continue's reason with a GPU wait of seconds left uncounted, each checked image's likeness under its tile with its meaning said once in the bar, the creator's photo opening as "Your photo" with no shot prompt or Regenerate, "Drifted" on one still failing after its re-roll, and the drawer's score per criterion in columns for the score, the result and the minimum, with a Notes heading when the judge gave reasons, the change box marked optional and named Refine this image, and a warning before typed text is dropped, including when the open photo, Back or a cleared image address would close it, removal undone from a toast or Ctrl+Z and deleted only once Undo has passed or Continue is pressed, with the short set named in the bar; a planned image removed in Compose with the same Undo, sent before any other change to the plan; and the picture travelling between a tile and the drawer. The toast's action, its close step, its Ctrl+Z or ⌘Z shortcut outside text fields, its time held while focused, and a close from the caller in `components/molecules/Toast.test.tsx`. Where focus goes after a removal in `dataset-stage-model.test.ts`. The character shot mix (framing and angle counts per effort, back views never in a close-up, about half the expressions neutral, a different background for every image, slots kept across an effort change) in `backend/modules/workflows/composition.domain.test.js`, and the planner's shot rule for composed slots in `backend/modules/workflows/planner.domain.test.js`. Deleting one Test render or a whole Test batch (refused while it renders, scoped to the workflow, a trainer batch's sample files kept), keeping the creator's words beside a batch, picking renders for the listing (only the batch's own, a deleted render leaving the picks), and rating a render with a thumb, a reason and an optional note in `backend/modules/preview/preview.routes.test.js`; the recommended weight and the post-training test prompt on a LoRA in `backend/modules/workflows/workflows.routes.test.js`; the default test prompts, the test sweep rendering the creator's list (at most four) by weight, seed and size by effort, the test prompts kept in the creator's plain words and written as model prompts when Train is pressed, training again refused without a thumbs-down reason that changes the run (`TRAINING_UNCHANGED`), refused for a dataset gap (`RETRAIN_NEEDS_DATASET`) and while a run is in flight, the reason's one change carried into the new run and its retry, and the runs list saying what each version was trained with, the test rendered at every saved checkpoint with each render's epoch kept, a run's length set from the photo count (about 100 steps a photo within 1,500–2,500, unless Settings names a repeat count), a character's reference photos and their face crops added three times each with neutral trigger-first captions (the whole photo left out when the clothing changes), and the face crop's square around a found face or its upper-centre fallback in `backend/modules/training/training.domain.test.js` and `backend/modules/training/train.routes.test.js`; the trainer sampling at every save when asked and labelling each sample with its checkpoint's epoch in `workers/lora-train/tests/test_handler.py`; Settings leaving repeats on Auto, a cleared count sent as null, in `settings-model.test.ts`; saved recipes losing their fixed repeat count in `backend/migrations.test.js`; effort set on Subject, sizing a composed plan, and locked once the dataset has items in `backend/modules/workflows/plan-composition.routes.test.js`; effort sizing every other type's plan as a balanced share of its axis combinations in `backend/modules/workflows/planner.domain.test.js` and `backend/modules/workflows/plan.routes.test.js`, and the listing draft centring its weight range on it in `backend/modules/publishing/listing.domain.test.js`. Train's checkpoint choice with its recipe, time, cost and steps before Train is pressed, the post-training test's prompt list (defaults listed, edited, removed, added up to four, Reset to defaults), progress (focus moving to the new run's card, the table naming the run as training with one progress bar on the screen, epoch and step counts, the dataset, rank, learning rate, batch size, checkpoint interval and estimate), Stop, the results drawing their own shape with no actions while the test renders load, and the "Train again" label after a failed or stopped run with Training parameters linked from the failure, in `TrainStage.test.tsx`. In the same file, a trained version reviewed on Train: the auto-picked checkpoint and weight with a radio pill per saved checkpoint, and, once the test is scored, each pill's likeness in words and the pick by likeness with its rule line, the test as prompts by weights captioned in the creator's words with the model's prompt one press away and each weight header on two lines, Download as a link to the file, the checkpoint on view and the open comparison kept in the address across a refresh, a thumbs-down saved at once and What's wrong opened under its row on the first reason, its reasons one radio group moved through by the arrow keys, closed by Esc, the reason and note saved with the rating, a free checkpoint or weight offered first under the row with focus on its action and, once declined, Version 2 with its one change, time, cost and "Version 1 stays" with focus on Train Version 2, a dataset gap sent to Dataset with no retrain, Continue to publish asking first while the pick's renders are unrated (Rate first focuses the first unrated render, a failed move said beside the button), Version 2 beside Version 1 on the prompts rated down, Keep Version 1 moving focus to the line that names what ships, and Publish Version 2, and Try your own prompt asking for words when Render is pressed empty. The retired Review address landing on Train in `StudioStagePage.test.tsx`. Effort on Subject, with its help and its lock, the hint asking for 3 to 5 photos with the views to include and how many more would help, a fifth photo as the last slot, Continue naming a missing name or photo at its field, a photo picked before the name showing as a pending tile at once, the LoRA created from the name without pulling back a creator who left by a link, a GIF or an undecodable file refused before upload, and a removed photo confirmed with "Remove" and focus handed to the next, in `SubjectStage.test.tsx`; the refusal wording shared by both photo sources in `subject-model.test.ts`; no error reference on a refused request in `components/molecules/ActionError.test.tsx`; the five-photo cap in `backend/modules/workflows/workflows.routes.test.js`, `backend/repo/repos.test.js` and `backend/migrations.test.js`. The LoRA's name and checkpoint in the left rail, the stage as the main landmark and the tab title in `StudioShell.test.tsx`. Publish offering only the picked renders once any are picked in `preview-model.test.ts`. Publish picking the listing images, above the listing, from a plain grid of the shipped version's renders (only the shipped checkpoint's, which the file names), with a failed save put back and retried, in `PublishStage.test.tsx`; a target shipping its newest version, or one the creator picks, or an earlier checkpoint of it that a new render then uses, in `backend/modules/publishing/deliver.routes.test.js`. Batch times show seconds only when two share a minute, in `lib/format-date.test.ts`.

## 2. Upload path: create, upload, caption, train, deliver
- **Test file:** `backend/flows/upload-path.flow.test.js`
- **Browser variant:** `e2e/upload-path.spec.ts` (desktop and phone width)
- **Steps (API):**
  1. Start and Source: create the workflow, choose `upload_dataset`.
  2. Upload: 12 images arrive as items already generated.
  3. Captions: one job captions all 12 in chunks of 5.
  4. Captions: a hand-edited caption survives a re-run with overwrite off.
  5. Targets: add an SDXL and a Flux target.
  6. Train: the zip carries every caption trigger-first; the edited one is not double-prefixed.
  7. Runs: both targets complete with progress and files. Each finished run brings its post-training test, rendered by the trainer: the first caption and one unseen setting, each at weights 0.6, 0.8 and 1.0 on one seed, at the size the LoRA's effort sets.
  8. Deliver: deliverables show both trained targets.
- **Steps (browser):** Subject with the dataset source, a text file refused before upload in the same words as a refused reference photo, and ten images; Dataset captions written on request, then Train; choose a checkpoint and train; on Train, the results as prompts by weights at every saved checkpoint, a thumbs-down answered with an earlier checkpoint as the free fix (offered under its row with focus on its action, the pick then focused), the checkpoint on view kept in the address across a reload, and an own prompt rendered at three weights; Continue to publish past the unrated prompt with Publish anyway; Publish, pick one listing image from the plain grid, kept across a reload.

## 3. A job fails and the user reruns or dismisses it
- **Test file:** `backend/flows/failed-job.flow.test.js`
- **Steps:**
  1. A failed job stays on the jobs menu with its reason and whether it can be re-run.
  2. Starting a newer job or a new LoRA takes an older failure off the menu by itself; the job keeps its history.
  3. Dismiss removes it from the menu and leaves the job unchanged.
  4. Dismissing twice is not an error.
  5. A job that has not failed cannot be dismissed (409).
  6. An unknown job id is a 404 from both routes.
  7. A kind with no path back is refused on re-run and stays listed (409).
- **Lower levels:** which service a re-run dispatches to, in `backend/modules/jobs/rerun-job.test.js`; the menu and retry in `JobsIndicator.test.tsx` and `LoraTable.test.tsx`.

## 4. An operator configures Settings and checks endpoints
- **Test file:** `backend/flows/settings-endpoints.flow.test.js`
- **Steps:**
  1. Settings are seeded once from `APP_PASSWORD`; booting again adds no row.
  2. Every token provider answers `{ ok, detail, reason }`; an unsaved token is a result; an unknown provider is 400.
  3. A token is encrypted at rest and returned masked.
  4. A saved token tests ok and the result never echoes the secret.
  5. A blank token keeps the stored one; null clears it.
  6. A partial patch leaves other sections alone.
  6a. A save that moves only save every N epochs is checked against the stored epochs; the answer carries the recommended values.
  7. Clearing an endpoint id falls back to its env var.
  8. Endpoint health answers for every kind.
  8a. The RunPod balance answers with the account's credit and spend per hour.
  8b. Settings say whether RunPod and the chosen planner have a key; test mode's stubs count as ready.
  9. Workers list the pool, its maximum, queue and worker states.
  10. A pool maximum is set within 0 to 10, and becomes the pool's intended limit; anything else is 400.
  11. Reset-workers drains and restores the endpoint.
  12. Purge-queue reports how many jobs it removed.
  13. Stopping one worker is 409 while RunPod does not support it.
  14. An unknown endpoint kind is 400 on every route.
  15. Every settings and endpoint route needs a session.
  16. Changing the password: wrong current 401, too short 400, the new password re-gates sign-in, and the session that changed it carries on.
  17. Checkpoints: the catalogue starts with the three seeded bases. Adding one checks its id, family and single https source; a taken id is 409. Marking it as base unmarks the family's previous base, and the Train stage's catalogue shows the change. The base cannot be deleted or unmarked (`CHECKPOINT_IS_BASE`), a checkpoint a target uses cannot be deleted (`CHECKPOINT_IN_USE`), and an unused one is deleted.
- **Lower levels:** provider probe URLs and headers in `backend/modules/settings/token-probes.test.js`; the RunPod admin adapter, its balance query included, in `backend/modules/runpod/rest-runpod-admin.test.js`; the top bar's RunPod credit link and its low-credit wording in `Topbar.test.tsx`; which connections are ready, the planner following the chosen provider, in `backend/modules/settings/settings.domain.test.js`; Train offering Connect RunPod in place of starting a run while RunPod has no key in `TrainStage.test.tsx`; Home's warning and its link to Connections in `LoraTable.test.tsx`; Terminate all refusing a stopped pool and retrying its restore in `backend/modules/runpod/cycle-endpoint-workers.test.js`; form behaviour in `SettingsForm.test.tsx`, `WorkersSection.test.tsx` and `CheckpointsSection.test.tsx`; the id a checkpoint's name suggests, and when closing its dialog would lose typing, in `checkpoints-model.test.ts`; the Train stage's catalogue cache forgetting a Settings change in `services/training.test.ts`.

## 5. Manage LoRAs from Home
- **Test file:** `e2e/manage-loras.spec.ts` (desktop and phone width)
- **Steps:**
  1. Create a LoRA and return to Home.
  2. Rename from the row menu: clicking away keeps the edit open, and the tick saves it.
  3. New LoRA from this subject; tick both rows (a click beside the box ticks it, and no row moves), then Clear, which hands the keyboard to the search field; delete the copy behind a confirm that names it.
  4. Search narrows the table; the status filter lives in the address.
- **Lower levels:** list shape and filters, and deleting a LoRA removing every file it stored, in `backend/modules/workflows/workflows.routes.test.js`; row behaviour, and selecting several rows to delete them behind one confirm that names the count and lists up to three of them, with a failed row kept selected to try again, no stored list or detail drawing a deleted LoRA again, focus kept on the search field when the last page empties, a search with no results naming the search with Clear search and "0 of N", and the first-use mark setting its first piece when New LoRA is pointed at, in `LoraTable.test.tsx`.

## 6. First-time setup and two-step sign-in
- **Test file:** `backend/flows/sign-in.flow.test.js` (API, a fresh install with no `APP_PASSWORD`)
- **Browser variant:** every e2e journey signs in through `signIn()` in `e2e/helpers.ts`, which enrols on a fresh database and enters a code after that.
- **Steps:**
  1. A fresh install answers `setup-required`; the password step is refused with `SETUP_REQUIRED`; no app route opens.
  2. Two visitors set up at once: one wins, the other gets `SETUP_ALREADY_DONE`, and so does any later setup.
  3. After the password the visitor must enrol, and still reaches no app route.
  4. Enrolment shows the key, the `otpauth://` address and a QR code; a wrong code is `INVALID_CODE`; a right one signs in with ten recovery codes. Only the encrypted key and hashes are stored.
  5. Once enrolled, the password alone cannot enrol again (`TWO_FACTOR_ALREADY_ENROLLED`).
  6. A code that signed in is refused with `CODE_ALREADY_USED`; a code three steps ahead is `INVALID_CODE`; the next step's code signs in.
  7. A recovery code signs in once, in any case, and the answer says nine are left. A spent or never-issued recovery code is `INVALID_RECOVERY_CODE`.
  8. A password step older than 10 minutes is `SIGN_IN_EXPIRED`.
  9. A trusted device skips the code but not the password, for 30 days, and stays trusted after sign-out.
  10. New recovery codes ask for both factors, sign out every other session and end trust; the old codes stop working.
  11. Moving to a new phone asks for both factors, then a code from the new key; other sessions end.
  12. Changing the password signs out every other session; the one that changed it stays.
- **Lower levels:** code matching, drift, reuse, code shapes and cookie currency in `backend/modules/auth/two-factor.domain.test.js`; cookie flags, validation and the guard in `backend/modules/auth/auth.routes.test.js`; the screens in `SignInFlow.test.tsx` and `TwoFactorSection.test.tsx`.

## Rules (unit tests, grouped by rule)

| Rule | Test file |
|---|---|
| Caption style, trigger word and prefixing | `backend/modules/dataset/captions.domain.test.js`, `backend/modules/workflows/trigger-word.domain.test.js` |
| Dataset item fidelity judging, and how Review reads the verdict | `backend/modules/dataset/fidelity.domain.test.js`, `backend/modules/dataset/check-item-fidelity.test.js`, `dataset-stage-model.test.ts` |
| Image-edit job inputs, model aliases, and dealing a set across workers | `backend/modules/dataset/qwen-edit-job.domain.test.js` |
| Plan slots, axes and composition | `backend/modules/workflows/planner.domain.test.js`, `backend/modules/workflows/clothing.domain.test.js`, `backend/modules/workflows/composition.domain.test.js`, `backend/modules/settings/axes-catalog.test.js`, `plan-model.test.ts`, `composition-model.test.ts` |
| Workflow steps and stages | `backend/modules/workflows/workflow.domain.test.js`, `stage-model.test.ts`, `wizard-model.test.ts`, `routes.test.ts` |
| Training recipe, cost and targets | `backend/modules/training/training.domain.test.js`, `training-model.test.ts`, `train-stage-model.test.ts` |
| Training again: the thumbs-down reason's one change (weak likeness repeats the reference images 2 more times, up to 7), and the identical-run guard | `backend/modules/training/retrain-change.domain.test.js` |
| Train's results: the auto-pick (by likeness: the earliest checkpoint within 0.03 of the best, at the lowest weight that keeps it; else the latest at 0.8), the free fix for a thumbs-down, the grid and the unrated count | `train-results-model.test.ts` |
| Checkpoint likeness: the judge's prompt and the scores kept per render | `backend/modules/preview/checkpoint-likeness.domain.test.js` |
| Listing and publishing | `backend/modules/publishing/listing.domain.test.js` |
| Settings merge, masking and encryption | `backend/modules/settings/settings.domain.test.js`, `backend/modules/settings/prompt-for-family.test.js`, `settings-model.test.ts` |
| Pool decision: ready, restore or disabled | `backend/modules/runpod/pool.domain.test.js` |
| Endpoint health and readiness | `backend/modules/runpod/endpoint-health.domain.test.js`, `backend/modules/runpod/readiness.domain.test.js`, `backend/modules/runpod/runpod-port.test.js` |
| Re-run eligibility by job kind | `backend/modules/jobs/job-rerun.test.js` |
| Pagination | `backend/shared/pagination.test.js` |
| Error reports: off without a DSN, credentials scrubbed | `backend/shared/error-reports.test.js`, `apps/lora-studio/workers/common/tests/test_error_shaping.py` |
| Two-step sign-in: code matching, drift, reuse, recovery codes, cookie currency | `backend/modules/auth/two-factor.domain.test.js` |
| New password length and confirmation | `password-rules.test.ts` |
| Subject, dataset, preview and activity models | `subject-model.test.ts`, `dataset-stage-model.test.ts`, `dataset-model.test.ts`, `preview-model.test.ts`, `activity-model.test.ts` |
| Formatting, errors, theme | `format-date.test.ts`, `error-message.test.ts`, `theme.test.ts` |
| GPU worker inputs, catalogue, errors, progress | `apps/lora-studio/workers/common/tests/*`, `apps/lora-studio/workers/*/tests/test_handler.py` |
| Pools below their intended worker limit | `apps/lora-studio/workers/scripts/check_worker_limits.py --self-test` (run by `worker-limits.yml`) |

## Contract, adapter and component tests

These stay at their own level. Each serves the flows shown and does not repeat their steps.

| Level | Files | Flows |
|---|---|---|
| Contract (HTTP) | `backend/modules/workflows/*.routes.test.js`, `backend/modules/dataset/*.routes.test.js`, `backend/modules/training/train.routes.test.js`, `backend/modules/preview/*.routes.test.js`, `backend/modules/publishing/deliver.routes.test.js`, `backend/modules/jobs/callbacks.routes.test.js`, `backend/modules/storage/*.routes.test.js`, `backend/modules/runpod/test-worker.routes.test.js`, `backend/modules/auth/auth.routes.test.js`, `backend/app.test.js` | 1, 2, 5, 6 |
| Adapter and service | `backend/modules/gemini/*`, `backend/modules/runpod/rest-runpod*.test.js`, `backend/modules/runpod/{check-readiness,cycle-endpoint-workers,list-endpoint-health,list-workers,endpoint-ids}.test.js`, `backend/modules/jobs/{job-provider,reconcile-runpod-jobs,rerun-job}.test.js`, `backend/modules/storage/*.storage.test.js`, `backend/modules/dataset/{submit-item-generation,generate-item-thumbnail}.test.js`, `backend/modules/settings/token-probes.test.js` | 1, 2, 3, 4 |
| Repo and migrations | `backend/repo/repos.test.js`, `backend/migrations.test.js`, `backend/helpers/harness.guard.test.js` | all |
| Frontend services and hooks | `services/*.test.ts`, `lib/use-resource.test.ts`, `use-dataset-items.test.ts`, `use-runs.test.ts`, `downscale-image.test.ts` | 1, 2, 4, 5 |
| Frontend components | `organisms/studio/*.test.tsx`, `organisms/chrome/*.test.tsx`, `organisms/home/LoraTable.test.tsx`, `organisms/settings/*.test.tsx`, `organisms/auth/SignInFlow.test.tsx`, `organisms/wizard/WizardSubStepper.test.tsx`, `pages/studio/StudioStagePage.test.tsx`, shared atoms and molecules | 1, 2, 3, 4, 5, 6 |

## Cross-cutting variants

- **Viewport:** each browser flow runs on desktop and on a Pixel 7 (`playwright.config.ts` projects).
- **Error state:** a step inside the flow that can fail (flow 3 for jobs; 4xx steps in flows 1, 2 and 4).
- **Language:** `pnpm --filter lora-studio-web i18n:check` checks that the English and Chinese catalogues match.
