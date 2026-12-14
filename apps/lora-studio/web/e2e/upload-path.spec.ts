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
    await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(10);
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
    // The finished run starts its own test render at three weights.
    await completeOpenJobs(page.request, id, 1);
  });

  await test.step("Review — its own stage, where one render or several show their prompt, seed and weight", async () => {
    await page.getByRole("button", { name: "Continue to review" }).click();
    await expect(page).toHaveURL(`/w/${id}/test`);
    await expect(page.getByRole("heading", { name: "Review", level: 1 })).toBeVisible();
    // The post-training test is waiting: one row of three weights.
    await expect(page.getByRole("group", { name: /^Renders from / })).toHaveCount(1);
    await expect(page.getByRole("button", { name: /to the listing$/ })).toHaveCount(3);
    // The creator says what they want in their own words; Render writes the prompt and
    // renders it at three weights.
    // Wait for the page to settle, as a person reading it would: the trainer's own
    // renders arrive first, and the stage restarts once if the fresh LoRA differs.
    await expect(page.getByRole("group", { name: /^Renders from / }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.getByRole("textbox", { name: "Image prompt" }).fill("standing in a park at dusk");
    await page.getByRole("button", { name: "Render", exact: true }).click();
    await completeOpenJobs(page.request, id, 1);
    const row = page.getByRole("group", { name: /^Renders from / }).first();
    await expect(row.getByText("standing in a park at dusk")).toBeVisible({ timeout: 60_000 });
    // Tapping a render puts it on the listing, and the verdict follows.
    const saved = page.waitForResponse((response) => response.url().includes("/listed"));
    // On a mouse, hovering shows the thumbs over the middle; the corner badge picks the render.
    await row.getByRole("button", { name: "Add the render at weight 0.8 to the listing" }).click({ position: { x: 8, y: 8 } });
    await saved;
    await expect(page.getByText("1 picked for the listing")).toBeVisible();
    await expect(page.getByText("Couldn't update the listing picks.")).toHaveCount(0);
    // The pick is saved, not only shown: it survives a reload.
    await page.reload();
    await expect(page.getByText("1 picked for the listing")).toBeVisible();
    await expect(page.getByText("1 image goes on the listing.")).toBeVisible();
    await page.getByRole("radiogroup", { name: "Recommended weight" }).getByRole("radio", { name: "0.8" }).click();
    await expect(page.getByRole("radio", { name: "0.8" })).toHaveAttribute("aria-checked", "true");
  });

  await test.step("Publish — continue to the listing", async () => {
    await page.getByRole("button", { name: "Continue to publish" }).click();
    await expect(page).toHaveURL(`/w/${id}/publish`);
    await expect(page.getByRole("heading", { name: "Listing" })).toBeVisible();
  });
});
