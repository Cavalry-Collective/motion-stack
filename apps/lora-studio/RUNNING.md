# Running LoRA Studio locally (test-mode)

The whole wizard — create → source → references/upload → plan/expand or captions →
targets → train → preview → deliver — runs on a laptop with **zero external calls and
zero spend**, because test-mode replaces RunPod, Gemini, Vercel Blob and both publish
destinations with in-process stubs (`add-ons/test-mode/README.md`;
`apps/lora-studio/api/README.md` for what each stub does).

This file is the runbook: database, both servers, the password, and the e2e suite.
`apps/lora-studio/api/README.md` covers the backend on its own; `apps/lora-studio/web/CLAUDE.md` covers
the frontend's conventions.

## 1. One-time setup

```bash
pnpm install
cp .env.example .env          # then edit, see below
```

`.env` needs, at minimum:

| Key | Local value | Why |
|---|---|---|
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5432/lora_studio` | matches `pnpm db:up` |
| `APP_PASSWORD` | anything ≥ 8 chars (e.g. `lora-studio-dev`) | the shared sign-in password |
| `SESSION_SECRET` | anything ≥ 32 chars | signs the session cookie |
| `APP_BASE_URL` | `http://localhost:4000` | base for the webhook/progress callbacks |
| `BACKEND_URL` | `http://localhost:4000` | the frontend's `/api` rewrite destination |
| `TEST_MODE_SIGNAL` | any non-empty value | **flips the backend to the stubs** |
| `RUNPOD_ENDPOINT_QWEN_EDIT` | `ep-qwen-test` | see below |
| `RUNPOD_ENDPOINT_LORA_TRAIN` | `ep-train-test` | see below |
| `RUNPOD_ENDPOINT_PREVIEW` | `ep-preview-test` | see below |

Leave `RUNPOD_API_KEY`, `GEMINI_API_KEY`, `BLOB_READ_WRITE_TOKEN`, `CIVITAI_TOKEN` and
`TENSORART_TOKEN` blank — test-mode never reads them.

**The three endpoint ids are not optional, even in test-mode.** The stub replaces the
network call, not the configuration: submitting still asks which endpoint to submit *to*,
so without them Expand / Queue training / Generate previews fail with
`RUNPOD_ENDPOINT_NOT_CONFIGURED` (a 502 the screen shows as "Couldn't expand the plan").
Any placeholder string works — the values above are what the backend's own e2e tests use.
They can also be set in-app under Settings → Endpoints, which is what a deployed
environment does.

## 2. Database

```bash
pnpm db:up      # starts (or reuses) the shared `lora-studio-postgres` container
pnpm migrate
```

## 3. Both servers

Two terminals — or `pnpm dev` from the root, which runs both in parallel:

```bash
pnpm --filter lora-studio-api dev     # http://localhost:4000  (Fastify, test-mode)
pnpm --filter lora-studio-web dev    # http://localhost:3000  (Vite dev server)
```

Use the frontend origin. The browser only ever talks to `localhost:3000`; Vite's dev
proxy rewrites `/api/*` to the backend's `/internal/v1/*`, so the session cookie stays
first-party and CORS never enters the picture (`apps/lora-studio/web/vite.config.ts`). The
proxy's destination is `BACKEND_URL`, defaulting to `http://localhost:4000` — set it in
`.env` if your backend listens elsewhere.

**The frontend is a static SPA** (root `CLAUDE.md` → *Learnings*, 2026-07-27): nothing
renders on a server, so `/w/abc/plan` typed straight into the address bar is served
`index.html` and routed in the browser. To drive the *built* bundle instead of the dev
server — which is what CI's accessibility scan and a deployment serve:

```bash
pnpm --filter lora-studio-web build      # -> apps/lora-studio/web/dist
pnpm --filter lora-studio-web preview    # http://localhost:3000, same /api proxy
```

Sign in at <http://localhost:3000/login> with `APP_PASSWORD`.

> **The password is seeded once, on first boot** — it lives in the `settings` row from
> then on, and changing `.env` afterwards changes nothing. Two things reset it:
> Settings → Access (in the app), or wiping the row:
>
> ```bash
> docker exec lora-studio-postgres psql -U postgres -d lora_studio -c 'DELETE FROM settings;'
> ```
>
> then restart the backend, which re-seeds from `.env`.
>
> **`pnpm test` no longer touches this database.** It used to: the suite truncates every
> table, `settings` included, and it inherited `DATABASE_URL` from this same `.env`. A
> test run therefore deleted the password hash, and since the backend seeds it only at
> boot, a server that was already running never recovered — sign-in stayed broken with no
> obvious cause. The suite now redirects itself to `<database>_test`, creating it on
> first run, and refuses to start if that ever resolves back to `DATABASE_URL`
> (`apps/lora-studio/api/tests/helpers/harness.js`). Point it somewhere else with
> `TEST_DATABASE_URL` if you need to.

## 3b. A finished sample workflow

Every later screen — Review, Captions, Targets, Runs, Preview, Deliver — needs a workflow
that has already reached it, and the wizard only goes forward. Rather than pay for a real
run to look at them:

```bash
pnpm seed
```

That plants **"Mei — character v1 (sample)"**, complete through Deliver: 3 references, a
12-slot plan, 12 generated and captioned images, 2 training targets with finished runs, a
weight sweep, and a published listing. Images are placeholder SVGs and the weights are
placeholder bytes — nothing here came from a GPU. Re-running replaces the sample and
leaves your own workflows alone.

## 4. Driving the wizard

Everything works: the plan really calls the (fixture) planner, expanding really creates a
job per slot, training really builds the dataset zip. The one thing no local worker does
is *finish* a RunPod job — nothing is listening on the other end of the webhook. Test-mode
exposes that half over HTTP so the e2e suite (or you, with `curl`) can play the worker:

```bash
# 1. find the open job
curl -b cookies.txt localhost:3000/api/workflows/$WF/jobs | jq '.data[0]'

# 2. play the worker: writes the output file(s), returns RunPod's webhook body
curl -b cookies.txt -X POST localhost:3000/api/test/jobs/$JOB/worker-output \
     -H 'content-type: application/json' -d '{}' > body.json

# 3. deliver the webhook, exactly as RunPod would
curl -X POST "localhost:3000/api/webhooks/runpod?job=$JOB&secret=$SECRET" \
     -H 'content-type: application/json' -d @body.json
```

`POST /test/jobs/:id/worker-output` is registered **only** in test-mode
(`apps/lora-studio/api/src/modules/runpod/controller/routes.js`) — outside it the path does not
exist, which `apps/lora-studio/api/tests/modules/runpod/test-worker.routes.test.js` asserts.
Pass `{"outcome":"failed"}` to play a failed worker instead.

## 5. End-to-end tests

Playwright drives the real screens against the stack above. Browsers are not bundled —
install Chromium once:

```bash
pnpm --filter lora-studio-web test:e2e:install
```

### The e2e suite must run against its own test-mode backend — never a live one

**This is a money rule, not a tidiness rule.** The specs drive the real screens, and the
real screens submit RunPod jobs. Pointed at a backend that is *not* in test-mode, the
suite bills real GPU time and writes into whatever database that backend holds. A backend
already listening on your usual port is not evidence of anything — check the mode, don't
assume it.

Stand the suite's stack up separately: its own port, its own database, its own storage
directory, and no API keys at all, so a stub that fails open still has nothing to spend.

```bash
# 1. a scratch database, migrated (never the dev/prod one)
docker exec lora-studio-postgres psql -U postgres \
  -c 'DROP DATABASE IF EXISTS lora_studio_test;' -c 'CREATE DATABASE lora_studio_test;'
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/lora_studio_test \
  pnpm --filter lora-studio-api migrate

# 2. a test-mode backend of its own, keys blanked
cd apps/lora-studio/api && PORT=4899 TEST_MODE_SIGNAL=e2e \
  DATABASE_URL=postgresql://postgres:postgres@localhost:5432/lora_studio_test \
  LOCAL_STORAGE_DIR=/tmp/lora-studio-e2e APP_BASE_URL=http://localhost:4899 \
  APP_PASSWORD=lora-studio-dev \
  RUNPOD_API_KEY= GEMINI_API_KEY= CIVITAI_TOKEN= TENSORART_TOKEN= BLOB_READ_WRITE_TOKEN= \
  RUNPOD_ENDPOINT_QWEN_EDIT=ep-qwen-test RUNPOD_ENDPOINT_LORA_TRAIN=ep-train-test \
  RUNPOD_ENDPOINT_PREVIEW=ep-preview-test \
  node --env-file=../../../.env src/server.js

# 3. a frontend whose proxy points at *that* backend, on a port it is guaranteed to get
cd apps/lora-studio/web && BACKEND_URL=http://localhost:4899 pnpm preview --strictPort
```

**Two checks before you start the suite** — both take a second and both have been the
difference between a stub and a bill:

```bash
# test-mode is on: this must be 401 (auth), never 404 (ROUTE_NOT_FOUND)
curl -s -o /dev/null -w '%{http_code}\n' \
  localhost:3000/api/test/jobs/00000000-0000-0000-0000-000000000000/callback-secrets
# the proxy really reaches the scratch database: this must be an empty list
curl -s -b cookies.txt localhost:3000/api/workflows
```

**Always pass `--strictPort`.** Vite silently falls back to the next free port when the
one you asked for is taken — so a second `preview` can end up on `:3001` while `:3000` is
still an older server with an older `BACKEND_URL`, and the suite then runs against a
backend you didn't choose. `--strictPort` turns that into a startup error instead.

Then, **with both servers running** (Playwright starts no server of its own — the backend
needs test-mode and a docker Postgres, which a `webServer` block cannot arrange). Either
frontend server works: `pnpm --filter lora-studio-web dev`, or `build` + `preview` to drive the
same static bundle a deploy serves:

```bash
pnpm --filter lora-studio-web test:e2e                      # desktop + Pixel 7
pnpm --filter lora-studio-web test:e2e -- --project=desktop  # just one viewport
pnpm --filter lora-studio-web test:e2e -- --ui               # watch it happen
```

| Env var | Default | Purpose |
|---|---|---|
| `E2E_BASE_URL` | `http://localhost:3000` | point the suite at a deployed preview instead |
| `E2E_PASSWORD` | `lora-studio-dev` | the sign-in password on that target |

Sign-in has a second step. A test-mode backend enrols every authenticator with one fixed key, and `signIn()` in `e2e/helpers.ts` computes the code from it (`add-ons/test-mode/README.md` → *Two-step sign-in*). A preview that is not in test mode cannot be signed into by the suite.

The specs in `apps/lora-studio/web/e2e/` follow the flows in `specs/test-flows.md`, each on desktop and
on a Pixel 7 (`expand-path`, `upload-path`, `manage-loras`):

- upload path — ten images to Subject, captioned on arrival in Dataset, on to Train, then one
  checkpoint, a completed run, its results rated with a free fix for a thumbs-down, an own
  render, on to Publish;
- expand path — a reference, the fixed shot mix, edit shot prompts first, generate, every
  job completed, one image opened in the drawer and closed with Escape, one removed from
  its tile and brought back with Undo;
- Home — rename with Enter, duplicate, delete the copy behind its named confirm, search
  and the status filter.

They are **not** part of `pnpm test` and not wired into CI: the pack runs e2e against
previews, not the CI job (`.github/workflows/ci.yml` stays as it is).

## 6. The full gate

What CI enforces, runnable locally:

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm --filter lora-studio-web i18n:check
pnpm --filter lora-studio-web routes:check
```

> **`pnpm test` is destructive to whatever `DATABASE_URL` points at.** The backend suite
> owns its database: it truncates tables between cases, so running it against your dev
> database deletes the workflows in it *and* the seeded `settings` row — after which the
> running backend can't authenticate until it is restarted (or the row is re-seeded by
> booting a throwaway instance against the same database). CI is safe because its
> Postgres service is empty and per-run. Locally, give it a scratch database:
>
> ```bash
> docker exec lora-studio-postgres psql -U postgres \
>   -c 'DROP DATABASE IF EXISTS lora_studio_test;' -c 'CREATE DATABASE lora_studio_test;'
> export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/lora_studio_test
> pnpm --filter lora-studio-api migrate && pnpm test
> ```
>
> The frontend half never touches a database: `pnpm --filter lora-studio-web test` is safe
> anywhere.

CI additionally runs pa11y against the built bundle; reproduce it with:

```bash
pnpm --filter lora-studio-web preview --port 3100 --strictPort &
npx pa11y http://localhost:3100/login
```

## 7. Deploying the frontend

`vite build` emits static files to `apps/lora-studio/web/dist/` — there is no Node server to
run. `apps/lora-studio/web/vercel.json` carries the deployment contract:

- **`/api/*` → the backend deployment**, rewritten to `/internal/v1/*`. Its destination
  is a **placeholder** (`https://BACKEND-DEPLOYMENT-URL.example.com`) — replace it with
  the backend URL for the environment being deployed. This is the production twin of
  Vite's dev proxy, and it is what keeps the session cookie first-party.
- **Every other path → `/index.html`**, so a deep link or a refresh reaches the SPA
  instead of a 404.
- **Security headers**, including the report-only CSP. Its `style-src`/`font-src`
  allow-list the two Google Fonts origins `index.html` links, and nothing else.

## 8. Error monitoring

Sentry receives unexpected errors from the frontend, the backend and the GPU workers. Each part stays off until it has a DSN, so local dev, tests and the e2e stack never contact Sentry.

To turn it on:

1. Install the Sentry integration from the Vercel Marketplace on both Vercel projects (frontend and backend). It sets `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_AUTH_TOKEN`.
2. Redeploy both projects. The frontend reads the DSN at build time, so a deployment made before the integration has no monitoring.
3. On each RunPod template (`qwen-image-edit`, `lora-train`, `preview-render`), set the environment variable `SENTRY_DSN` to the DSN of the Sentry project the workers report to. Workers pick it up on their next start.

What each part sends:

| Part | Reports | Never sends |
|---|---|---|
| Frontend | errors no boundary caught, and errors the route error page shows, tagged with the backend correlation id | cookies, headers, request bodies, query strings, user data |
| Backend | 5xx failures and a failed boot; 4xx answers are not reported | request bodies, cookies, auth and token headers, breadcrumbs; `token=`-style values in messages are redacted |
| Workers | failures outside the known `invalid_input`, `download_failed` and `upload_failed` codes | local variables (job inputs hold upload tokens), breadcrumbs; `token=`-style values in messages are redacted |

- The release is the deployed commit (`VERCEL_GIT_COMMIT_SHA`, or the worker image's `GIT_SHA`).
- The frontend uploads source maps only when `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` are all present at build. It deletes the `.map` files after upload, so the site never serves them.
- `SENTRY_DSN` works in place of `NEXT_PUBLIC_SENTRY_DSN` on either Vercel project, for a setup without the integration.
