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

  await test.step("Train — list a third test prompt, choose a checkpoint and train", async () => {
    // The two default test prompts are listed like any other; the creator adds one.
    await expect(page.getByRole("textbox", { name: /^Prompt \d$/ })).toHaveCount(2);
    await page.getByRole("button", { name: "Add a prompt" }).click();
    const saved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(`/workflows/${id}`));
    await page.getByRole("textbox", { name: "Prompt 3" }).fill("e2eshot in the snow");
    await saved;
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
    // The trainer's test is waiting: the three listed prompts, a row each, at three weights.
    await expect(page.getByRole("group", { name: /^Renders from / })).toHaveCount(3);
    await expect(page.getByText(/^Weight /)).toHaveCount(9);
    await expect(page.getByText("e2eshot in the snow")).toBeVisible();
    // The renders sit under the version that made them, and the only version ships.
    await expect(page.getByRole("region", { name: "Version 1" }).getByText("✓ Ships on Publish")).toBeVisible();
    // Training rendered its test at every checkpoint it saved; an earlier one can ship instead.
    const checkpoints = page.getByRole("radiogroup", { name: "Checkpoints" });
    await expect(checkpoints.getByRole("radio")).toHaveCount(5);
    await checkpoints.getByRole("radio", { name: /^Epoch 4/ }).click();
    await expect(page.getByText(/^Training test · Epoch 4 · /).first()).toBeVisible();
    await page.getByRole("button", { name: "Ship epoch 4" }).click();
    await expect(page.getByText("✓ Epoch 4 ships on Publish")).toBeVisible();
    // The creator says what they want in their own words; Render writes the prompt and
    // renders it at three weights.
    // Wait for the page to settle, as a person reading it would: the trainer's own
    // renders arrive first, and the stage restarts once if the fresh LoRA differs.
    await expect(page.getByRole("group", { name: /^Renders from / }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    // The image prompt is folded under the results until asked for.
    await page.getByRole("button", { name: "Render your own prompt" }).click();
    await page.getByRole("textbox", { name: "Image prompt" }).fill("standing in a park at dusk");
    await page.getByRole("button", { name: "Render", exact: true }).click();
    await completeOpenJobs(page.request, id, 1);
    const row = page.getByRole("group", { name: /^Renders from / }).first();
    await expect(row.getByText("standing in a park at dusk")).toBeVisible({ timeout: 60_000 });
    // A new render uses the checkpoint that ships.
    await expect(row.getByText(/^Your render · Epoch 4 · /)).toBeVisible();
    await page.getByRole("radiogroup", { name: "Recommended weight" }).getByRole("radio", { name: "0.8" }).click();
    await expect(page.getByRole("radio", { name: "0.8" })).toHaveAttribute("aria-checked", "true");
  });

  await test.step("Publish — pick the listing's images from a plain grid", async () => {
    await page.getByRole("button", { name: "Continue to publish" }).click();
    // Most renders are unrated, so Review asks before moving on.
    await page.getByRole("alertdialog").getByRole("button", { name: "Continue anyway" }).click();
    await expect(page).toHaveURL(`/w/${id}/publish`);
    await expect(page.getByRole("heading", { name: "Listing", exact: true })).toBeVisible();
    await expect(page.getByText(/^Version 1, epoch 4 · /)).toBeVisible();
    // The shipped checkpoint's nine test images and the three rendered on Review.
    await expect(page.getByRole("button", { name: /^Add image \d+ to the listing$/ })).toHaveCount(12);
    const saved = page.waitForResponse((response) => response.url().includes("/listed"));
    await page.getByRole("button", { name: "Add image 2 to the listing" }).click();
    await saved;
    await expect(page.getByText("1 image picked for the listing")).toBeVisible();
    // The pick is saved, not only shown: it survives a reload.
    await page.reload();
    await expect(page.getByText("1 image picked for the listing")).toBeVisible();
    await expect(page.getByRole("button", { name: "Take image 2 off the listing" })).toHaveAttribute("aria-pressed", "true");
  });
});
