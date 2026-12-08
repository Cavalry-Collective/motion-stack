import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright drives the real app against a real backend in test-mode
 * (stacks/vercel-csr/frontend.md "Testing"). `E2E_BASE_URL` selects the target: the local
 * two-server stack by default, or a deployed preview.
 *
 * There is deliberately **no `webServer`**: the stack these specs need is a backend in
 * test-mode plus a docker Postgres, which Playwright cannot spin up on its own — so the
 * two servers are started by hand (or by a preview deployment). The runbook is
 * `apps/lora-studio/RUNNING.md`.
 *
 * **The backend it points at must be in test-mode, on its own database.** These specs
 * click the real buttons, and the real buttons submit RunPod jobs — against a production
 * backend they bill real GPU time and write into a live database. apps/lora-studio/RUNNING.md § 5 has the
 * isolated stack and the two checks that prove you're on it.
 *
 * The specs run on desktop *and* at phone width, per the pack's rule that a suite pinned
 * to one viewport ships mobile-layout regressions.
 */
export default defineConfig({
  testDir: "./e2e",
  // The two wizard paths are long, chatty flows against a single shared backend; running
  // them serially keeps the run readable and the Postgres row counts predictable.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  // Generous per-test budget: each spec walks a whole wizard, one screen at a time.
  timeout: 5 * 60 * 1000,
  expect: { timeout: 20 * 1000 },

  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },

  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
});
