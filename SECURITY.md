# Security policy

## Reporting a vulnerability

Report it privately through the repository's **Security** tab (Report a vulnerability). Do not open a public issue for a security report.

Include the affected app and file, what an attacker gains, and a reproduction if you have one. Expect an acknowledgement within five working days.

## Why this matters here

Each LoRA Studio instance holds its owner's provider keys: RunPod, Gemini or Grok, Civitai and Tensor.Art. It also controls rented GPUs billed to the owner. A flaw can leak those keys, spend the owner's money, or expose their reference photos and datasets.

In scope:

- a way past the password and authenticator sign-in;
- a way to read stored provider keys, or files in Blob storage, without signing in;
- a way to submit, cancel or redirect GPU jobs without signing in, including through the RunPod webhook and progress callbacks;
- a worker that leaks a job's upload tokens, or writes outside the paths a job allows;
- a route that test mode adds becoming reachable outside test mode;
- a shell command or query that mishandles untrusted input such as a filename, caption or URL.

Out of scope: vulnerabilities in Vercel, Neon, RunPod, Hugging Face or the model providers themselves. Report those to the provider.

## How the app protects an instance

- **Sign-in.** One studio password plus an authenticator app, with one-time recovery codes. The session cookie is `httpOnly`.
- **Keys at rest.** Provider keys saved in Settings are encrypted with AES-256-GCM, under a key derived from `SESSION_SECRET`. Rotating that secret makes every stored key unreadable, so re-enter them after a rotation.
- **Workers.** Images carry code only. Each job brings the URLs and upload tokens it needs, so no job secret is stored in an image or on an endpoint.
- **Test mode.** It stubs every paid call, and its extra routes exist only while it is on. It fails closed: a missing or mismatched signal means production.
- **Error reports.** Sentry is off until it has a DSN. When on, it never receives cookies, request bodies or auth headers, and it redacts token values from messages. [RUNNING.md § 8](apps/lora-studio/RUNNING.md#8-error-monitoring) lists what each part sends.

## What runs on every change

`.github/workflows/ci.yml` runs on every pull request and every push to `main`:

| Check | What it enforces |
|---|---|
| Lint, typecheck, test, build | The frontend, the API and the workers |
| Migration round trip | Every migration applies, reverts and applies again |
| Seed idempotency | The sample seed can run twice |
| i18n and route checks | Every interface string exists in both languages, and every screen is registered |
| Accessibility scan | pa11y against the built frontend |

On a push to `main`, the `migrate` job applies pending migrations to production. It runs only after the checks pass, and it refuses an empty, local or pooled connection string.

Fix a finding rather than silencing it. A suppression carries a comment, next to the line, saying why it cannot be fixed.

## Supported versions

`main` only. There are no maintained release branches.
