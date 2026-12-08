import { expect, test } from "@playwright/test";

import { completeJob, completeOpenJobs, pngFiles, primary, signIn, startLora, waitForOpenJobs } from "./helpers";

/**
 * Flow: upload path (specs/test-flows.md, flow 2), in the browser: ten images captioned on
 * request, one checkpoint trained, four renders, on to Publish. Runs on desktop and at
 * phone width (playwright.config.ts projects).
 *
 * Needs the isolated test-mode stack in apps/lora-studio/RUNNING.md § 5: the real buttons submit RunPod
 * jobs, and only the stub keeps them free. Job completion is the one step played over
 * HTTP, since in production RunPod makes that call, not a person.
 */

test("Upload path: images to a trained, tested LoRA", async ({ page }) => {
  test.slow();
  await signIn(page);
  const id = await startLora(page, { name: `Upload ${Date.now()}`, type: "Clothing" });

  await test.step("Subject — choose the dataset source and upload ten images", async () => {
    await page.getByRole("radio", { name: "I have a dataset" }).click();
    await page.getByLabel("Browse files").setInputFiles(pngFiles(10, "shoot"));
    // Continue stays pressable during an upload and names what is missing, so wait for it to land.
    await expect(page.getByRole("navigation", { name: "Stages" })).toContainText("10 images");
    await page.getByRole("button", { name: "Continue to dataset" }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${id}/dataset`));
  });

  await test.step("Dataset — captions write themselves, then on to Train", async () => {
    // Gemini's fixture in test mode.
    await expect(page.getByRole("button", { name: "Continue to training" })).toBeEnabled({ timeout: 60_000 });
    await page.getByRole("button", { name: "Continue to training" }).click();
    await expect(page).toHaveURL(`/w/${id}/train`);
    await expect(page.getByRole("heading", { name: "Train", level: 1 })).toBeVisible();
  });

  await test.step("Train — choose a checkpoint and train", async () => {
    const sdxl = page.getByRole("radio", { name: "SDXL 1.0 base" });
    await sdxl.click();
    await expect(sdxl).toBeChecked();
    await expect(primary(page)).toHaveText(/^Train for SDXL 1.0 base/);
    await primary(page).click();
    const [run] = await waitForOpenJobs(page.request, id, 1);
    await completeJob(page.request, run);
    await expect(page.getByText("Trained").filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
  });

  await test.step("Review — its own stage, where one render or several show their prompt, seed and weight", async () => {
    await page.getByRole("button", { name: "Continue to review" }).click();
    await expect(page).toHaveURL(`/w/${id}/test`);
    await expect(page.getByRole("heading", { name: "Review", level: 1 })).toBeVisible();
    // The page leads with the prompt and Render; the render count sits behind Advanced.
    await page.getByRole("button", { name: "Advanced" }).click();
    await page.getByRole("combobox", { name: "Renders" }).selectOption("1");
    await page.getByRole("button", { name: /^Render 1/ }).click();
    await completeOpenJobs(page.request, id, 1);
    await expect(page.getByText(/^seed \S+ · 0\.80$/).first()).toBeVisible({ timeout: 60_000 });
  });

  await test.step("Publish — continue to the listing", async () => {
    await page.getByRole("button", { name: "Continue to publish" }).click();
    await expect(page).toHaveURL(`/w/${id}/publish`);
    await expect(page.getByRole("heading", { name: "Listing" })).toBeVisible();
  });
});
