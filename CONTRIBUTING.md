# Contributing

Motion Stack is a monorepo of self-hosted apps. LoRA Studio, the first, lives under `apps/lora-studio/`: a web frontend, an API, database migrations and three GPU workers. A change here can spend someone's GPU budget or touch their production database, so read the rules for the area you change before you start.

## Before you open a PR

- Work on a short-lived branch off `main` and open a PR.
- Read the `CLAUDE.md` for each area you touch. [`CLAUDE.md`](CLAUDE.md) at the root covers the whole repo, and each area has its own: `api/`, `web/`, `db/` and `infra/` under `apps/lora-studio/`.
- Start a non-trivial feature with a short spec under `specs/`. [`specs/README.md`](specs/README.md) describes the format.
- Keep migrations reversible, and safe to apply while the previous release is still serving. CI applies them to production on every push to `main`.
- Never bake model weights into a worker image. Workers fetch weights at runtime, and a test fails the build if a Dockerfile downloads them.
- Add every new configuration key to [`.env.example`](.env.example), with a comment, in the same change.
- Add every new interface string to both language files under `apps/lora-studio/web/src/i18n/`.

## Testing a change

Run the app in test mode and drive the change end to end. Test mode replaces RunPod, the language models and Blob storage with local stubs, so it costs nothing. [RUNNING.md](apps/lora-studio/RUNNING.md) shows how to set it up.

Never point the e2e suite or a local frontend at a backend that is not in test mode. The screens submit real GPU jobs, and a backend outside test mode bills for them.

Tests follow user flows. Before you add a test, find the flow that covers your change in [`specs/test-flows.md`](specs/test-flows.md) and extend its test.

CI runs on every PR and repeats what you can run locally:

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm --filter lora-studio-web i18n:check
pnpm --filter lora-studio-web routes:check
```

`pnpm test` empties the database it runs against. Give it a scratch database, as [RUNNING.md § 6](apps/lora-studio/RUNNING.md#6-the-full-gate) shows.

For a change to the workers:

```bash
cd apps/lora-studio/workers
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest -q
.venv/bin/ruff check .
```

The Playwright journeys are not part of CI. Run them against your own test-mode stack before you change a screen:

```bash
pnpm --filter lora-studio-web test:e2e
```

## Shipping a change

A push to `main` deploys both apps through Vercel, and CI then applies any pending migrations. Rebase onto `main` before you merge, run the commands above on the rebased branch, and merge without a merge commit.

After a release that adds a migration, check the backend's `/health` route. If a query at boot names a new column, ship the migration in its own push first.

## Reporting problems

- A bug or an idea: open an issue.
- A security concern: follow [`SECURITY.md`](SECURITY.md) instead.
