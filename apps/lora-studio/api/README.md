# LoRA Studio backend

Fastify backend for the wizard API (`specs/002-wrapper-api/spec.md`). Read
[`CLAUDE.md`](CLAUDE.md) for the architecture (onion rings, composition root); this file is
about running it.

## Run the wizard locally in test-mode

test-mode (`add-ons/test-mode/README.md`) replaces every external side effect — RunPod,
Gemini, the publish destinations, and (unless `BLOB_READ_WRITE_TOKEN` is set) Vercel Blob —
with an in-process stub, so the **entire wizard** (create → source → references/upload →
plan/expand or captions → targets → train → preview → deliver) is drivable with **zero
external calls and zero spend**. `node --test` always runs in test-mode (`NODE_ENV=test`
forces it, `src/shared/utils/runtime-mode.js`); a local `dev` server needs
`TEST_MODE_SIGNAL` set in `.env` to get the same stubs.

1. **Start Postgres and migrate** (from the repo root):
   ```bash
   pnpm db:up
   pnpm migrate
   ```
2. **Copy `.env.example` → `.env`** and fill in `APP_PASSWORD` / `SESSION_SECRET` (any
   value ≥ 8 / ≥ 32 characters works locally). Leave `RUNPOD_*`, `GEMINI_API_KEY`,
   `BLOB_READ_WRITE_TOKEN`, `CIVITAI_TOKEN`, and `TENSORART_TOKEN` blank — test-mode never
   reads them. Set `TEST_MODE_SIGNAL` to any non-empty value.
3. **Run the backend:**
   ```bash
   pnpm --filter lora-studio-api dev
   ```
   Every request the frontend (or `curl`) sends now runs the real route/service/repo code
   with RunPod, Gemini, and the publishers replaced by their stubs — a `POST .../expand`
   really creates jobs and rows, it just completes them by having the stub RunPod adapter
   play the worker's part instead of a GPU (`src/modules/runpod/repo/stub-runpod.js`).

### The two wizard paths as executable documentation

Both are one file, one flow, ordered top to bottom — a green run *is* proof the wizard
works end to end. Reading them is the fastest way to see every request/response shape the
wizard makes, in the order a user makes them:

- [`tests/e2e/expand-path.e2e.test.js`](tests/e2e/expand-path.e2e.test.js) — `source_mode:
  dataset_expand`: create a character workflow, upload two references, generate and
  hand-edit a plan, expand it into ten dataset items and complete every generation job,
  regenerate one item (a second version, pointer moved), caption the dataset, add an SDXL
  and a Flux target, train (assert the dataset zip's exact bytes against
  `apps/lora-studio/workers/CONTRACTS.md`), complete both runs with progress callbacks, render a preview
  weight sweep, draft a listing, and publish to both destinations.
- [`tests/e2e/upload-path.e2e.test.js`](tests/e2e/upload-path.e2e.test.js) —
  `source_mode: upload_dataset`: create a workflow, batch-upload twelve images, run the
  chunked captions job, hand-edit one caption and prove a re-run with
  `overwrite_edited: false` leaves it alone, add targets, train (zip asserts again), and
  complete both runs.

Every request in both files asserts the workflow's own `current_step` / stage line
(`GET /workflows` `stageLine`, `stepIndex`) advances the way the wizard's five-tab rail
expects, alongside the DB state transition the step causes.

Run just these two:

```bash
pnpm --filter lora-studio-api test -- tests/e2e/
```

Run the whole suite (what CI runs):

```bash
pnpm test
```

## Definition of Done

`pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` green; migrations round-trip
(`pnpm --filter lora-studio-api migrate` → `migrate:down` → `migrate` clean); `pnpm seed` runs
twice without erroring. See the root `CLAUDE.md` and `.github/workflows/ci.yml` for the
enforced gate list — CI needs no environment variable beyond what `ci.yml` already sets
(the suite forces test-mode itself via `NODE_ENV=test`).
