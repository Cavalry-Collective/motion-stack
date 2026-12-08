import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { TOTP } from "otpauth";

/**
 * Shared machinery for the flow specs. Everything here is either a UI gesture
 * every path repeats (sign in, create a workflow) or the out-of-band half of an
 * asynchronous step: playing the worker for a stub RunPod job.
 *
 * The specs drive the *real* screens; only job completion happens over HTTP, because in
 * production that call comes from RunPod, not from a person clicking. It mirrors
 * `completeJob()` in apps/lora-studio/api/tests/flows/*.flow.test.js exactly — ask the stub to play
 * the worker, then deliver RunPod's webhook — with the stub reached through its
 * test-mode-gated route (apps/lora-studio/api/src/modules/runpod/controller/routes.js) instead of
 * the container's cradle, which an out-of-process caller has no access to.
 */

/** The local stack's password. Override for a preview deployment. */
export const E2E_PASSWORD = process.env.E2E_PASSWORD ?? "lora-studio-dev";

/**
 * A 1x1 PNG — the smallest thing the upload routes accept as an image. The dataset is
 * never looked at by anything in test-mode; only its byte count and content type matter.
 */
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

export function pngFile(name: string) {
  return { name, mimeType: "image/png", buffer: PNG_BYTES };
}

export function pngFiles(count: number, prefix: string) {
  return Array.from({ length: count }, (_, index) => pngFile(`${prefix}_${String(index + 1).padStart(4, "0")}.png`));
}

/**
 * The key a test-mode backend enrols every authenticator with
 * (apps/lora-studio/api/src/modules/auth/repo/authenticator-secrets.js; add-ons/test-mode/README.md).
 */
export const TEST_MODE_AUTHENTICATOR_SECRET = "LORASTUDIOTESTMODESECRET";

const authenticator = new TOTP({ algorithm: "SHA1", digits: 6, period: 30, secret: TEST_MODE_AUTHENTICATOR_SECRET });
const STEP_MS = 30_000;

/** The code the test-mode authenticator shows now. */
export const authenticatorCode = () => authenticator.generate();

/**
 * Signs in through the real screens and waits for Home. The first sign-in on a fresh
 * database enrols the authenticator and ticks past the recovery codes; later ones enter
 * a code. A code works once, so a sign-in inside the same 30 seconds as the last one
 * waits for the next code, as a person would.
 */
export async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Password").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();

  const home = page.getByRole("heading", { name: "Your LoRAs", level: 1 });
  const enrol = page.getByRole("heading", { name: "Set up your authenticator" });
  const code = page.getByRole("heading", { name: "Enter your code" });
  await expect(home.or(enrol).or(code)).toBeVisible();

  if (await enrol.isVisible()) {
    await page.getByLabel("6-digit code from the app").fill(authenticatorCode());
    await page.getByRole("button", { name: "Confirm code" }).click();
    await page.getByLabel("I saved these codes").check();
    await page.getByRole("button", { name: "Continue to LoRA Studio" }).click();
  } else if (await code.isVisible()) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await page.getByLabel("6-digit code from your authenticator app").fill(authenticatorCode());
      await page.getByRole("button", { name: "Verify" }).click();
      const used = page.getByText("That code was already used. Wait for the next one.");
      await expect(home.or(used)).toBeVisible();
      if (await home.isVisible()) break;
      await page.waitForTimeout(STEP_MS - (Date.now() % STEP_MS) + 500);
    }
  }
  await expect(home).toBeVisible();
}

/**
 * Home → New LoRA → Subject, named and typed. The LoRA is created the moment the name
 * field is left, and the address takes its id; the spec reads it back for the job calls.
 */
export async function startLora(page: Page, { name, type }: { name: string; type: string }): Promise<string> {
  await page.getByRole("link", { name: "New LoRA" }).first().click();
  await expect(page).toHaveURL(/\/w\/new\/subject$/);
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByRole("textbox", { name: "Name", exact: true }).press("Tab");
  await expect(page).toHaveURL(/\/w\/[0-9a-f-]{36}\/subject$/);
  await page.getByRole("radio", { name: new RegExp(`^${type}`) }).check();
  return workflowIdFrom(page.url());
}

export function workflowIdFrom(url: string): string {
  const id = /\/w\/([0-9a-f-]{36})\//.exec(url)?.[1];
  if (!id) throw new Error(`no workflow id in ${url}`);
  return id;
}

type Job = {
  id: string;
  type: string;
  subjectId: string | null;
  status: string;
  runpodRequestId: string | null;
};

/**
 * The jobs list does not return the per-job callback secrets (they are the only
 * authentication on the callback routes — apps/lora-studio/api/src/modules/jobs/service/list-jobs.js),
 * so playing RunPod and the worker means asking the test-mode-gated route for them
 * (apps/lora-studio/api/src/modules/runpod/controller/routes.js).
 */
async function callbackSecrets(
  request: APIRequestContext,
  jobId: string,
): Promise<{ webhookSecret: string; progressSecret: string }> {
  const response = await request.get(`/api/test/jobs/${jobId}/callback-secrets`);
  expect(response.ok(), `GET callback secrets for ${jobId} → ${response.status()}`).toBeTruthy();
  return response.json();
}

/** Every job on a workflow, newest first (the API's own order). */
export async function listJobs(request: APIRequestContext, workflowId: string): Promise<Job[]> {
  const response = await request.get(`/api/workflows/${workflowId}/jobs?recordsPerPage=200`);
  expect(response.ok(), `GET jobs → ${response.status()}`).toBeTruthy();
  return (await response.json()).data as Job[];
}

const TERMINAL = ["succeeded", "failed", "terminated"];

/** The jobs still in flight, oldest first, so completing them reads chronologically. */
export async function openJobs(request: APIRequestContext, workflowId: string): Promise<Job[]> {
  const jobs = await listJobs(request, workflowId);
  return jobs.filter((job) => !TERMINAL.includes(job.status) && job.runpodRequestId).reverse();
}

/**
 * Waits until a workflow has `count` jobs in flight — the queueing half of a step is a
 * fetch the screen fires, so the spec can reach the API before the rows exist.
 */
export async function waitForOpenJobs(
  request: APIRequestContext,
  workflowId: string,
  count: number,
): Promise<Job[]> {
  let jobs: Job[] = [];
  await expect
    .poll(
      async () => {
        jobs = await openJobs(request, workflowId);
        return jobs.length;
      },
      { message: `waiting for ${count} open job(s) on ${workflowId}`, timeout: 60_000 },
    )
    .toBeGreaterThanOrEqual(count);
  return jobs;
}

/** Plays the worker for one job, then delivers RunPod's webhook — as the backend e2e does. */
export async function completeJob(request: APIRequestContext, job: Job): Promise<void> {
  const played = await request.post(`/api/test/jobs/${job.id}/worker-output`, { data: {} });
  expect(played.ok(), `worker-output for ${job.id} → ${played.status()}`).toBeTruthy();

  const { webhookSecret } = await callbackSecrets(request, job.id);
  const delivered = await request.post(
    `/api/webhooks/runpod?job=${job.id}&secret=${encodeURIComponent(webhookSecret)}`,
    { data: await played.json() },
  );
  expect(delivered.ok(), `webhook for ${job.id} → ${delivered.status()}`).toBeTruthy();
}

/** What a worker posts mid-run (apps/lora-studio/workers/common/lorastudio_common/progress.py). */
export async function reportProgress(
  request: APIRequestContext,
  job: Job,
  { step, total, epoch }: { step: number; total: number; epoch: number },
): Promise<void> {
  const { progressSecret } = await callbackSecrets(request, job.id);
  const response = await request.post(`/api/jobs/${job.id}/progress`, {
    headers: { "x-job-secret": progressSecret },
    data: { job_id: job.id, phase: "train", step, total, metrics: { epoch, total_epochs: total } },
  });
  expect(response.ok(), `progress for ${job.id} → ${response.status()}`).toBeTruthy();
}

/** Completes every job currently in flight on the workflow. */
export async function completeOpenJobs(
  request: APIRequestContext,
  workflowId: string,
  expected: number,
): Promise<void> {
  const jobs = await waitForOpenJobs(request, workflowId, expected);
  for (const job of jobs) await completeJob(request, job);
}

/**
 * Completes jobs until none are left in flight. Generation submits its batch in waves,
 * so the next wave's job only exists once the one before it has landed.
 */
export async function completeAllJobs(request: APIRequestContext, workflowId: string): Promise<void> {
  await waitForOpenJobs(request, workflowId, 1);
  for (let quietChecks = 0; quietChecks < 3; ) {
    const jobs = await openJobs(request, workflowId);
    if (jobs.length === 0) {
      quietChecks += 1;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      continue;
    }
    quietChecks = 0;
    for (const job of jobs) await completeJob(request, job);
  }
}

/** The stage's one primary action, whatever it currently says. */
export const primary = (page: Page) => page.locator("button.bg-primary").first();
