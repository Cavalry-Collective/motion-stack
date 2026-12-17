import { expect, test } from "@playwright/test";

import { completeJob, completeOpenJobs, pngFiles, primary, signIn, startLora, waitForOpenJobs } from "./helpers";

/**
 * Flow: upload path (specs/test-flows.md, flow 2), in the browser: ten images captioned on
 * request, one checkpoint trained and reviewed on Train, a free fix for a thumbs-down, an
 * own render, on to Publish. Runs on desktop and at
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
    // A file that is not an image is refused before it is sent, in the reference photos' words.
    await page.getByLabel("Browse files").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
    await expect(page.getByRole("alert")).toHaveText(
      "notes.txt was not added: TXT files are not accepted. Choose a PNG, JPEG or WebP image.",
    );
    await page.getByLabel("Browse files").setInputFiles(pngFiles(10, "shoot"));
    // Continue stays pressable during an upload and names what is missing, so wait for it to land.
    await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(10);
    await page.getByRole("button", { name: "Continue to dataset" }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${id}/dataset`));
  });

  await test.step("Dataset — captions write themselves, then on to Train", async () => {
    // Gemini's fixture in test mode.
    await expect(page.getByRole("button", { name: "Continue to train" })).toBeEnabled({ timeout: 60_000 });
    await page.getByRole("button", { name: "Continue to train" }).click();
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

  await test.step("Train — rate the results, take the free fix for a thumbs-down, render an own prompt", async () => {
    // The trainer's test is waiting under Train: the three listed prompts, a row each, at three weights.
    await expect(page.getByRole("heading", { name: "How does it look?" })).toBeVisible();
    await expect(page.getByText("Version 1 · picked: epoch 10 at weight 0.8")).toBeVisible({ timeout: 60_000 });
    const matrix = page.getByRole("table", { name: "Test renders at epoch 10" });
    await expect(matrix.getByRole("rowheader")).toHaveCount(3);
    await expect(matrix.getByRole("rowheader", { name: "e2eshot in the snow" })).toBeVisible();
    await expect(matrix.getByRole("img")).toHaveCount(9);
    // Training rendered its test at every checkpoint it saved.
    await expect(page.getByRole("radio", { name: /^E\d+/ })).toHaveCount(5);
    await expect(page.getByRole("link", { name: "Download E10 (.safetensors)" })).toBeVisible();
    // A thumbs-down asks what is wrong, and an earlier checkpoint is the free fix for overfitting.
    await matrix.getByRole("button", { name: "Thumbs down: e2eshot in the snow, weight 0.8" }).click();
    const wrong = page.getByRole("region", { name: "What's wrong?" });
    await expect(wrong.getByRole("radio", { name: "Weak likeness (underfit)" })).toBeFocused();
    await wrong.getByRole("radio", { name: "Rigid, ignores the prompt (overfit)" }).click();
    await wrong.getByRole("button", { name: "Find a fix" }).click();
    // The offer opens under the row, in view, with focus on its action.
    const use = matrix.getByRole("button", { name: "Use epoch 8 at 0.8" });
    await expect(use).toBeFocused();
    await expect(use).toBeInViewport();
    await use.click();
    await expect(page.getByText("Version 1 · picked: epoch 8 at weight 0.8")).toBeVisible();
    await expect(page.getByText("Version 1 · picked: epoch 8 at weight 0.8")).toBeFocused();
    await expect(page.getByRole("table", { name: "Test renders at epoch 8" })).toBeVisible();
    // The checkpoint on view is kept in the address, so a refresh opens it again.
    await page.getByRole("radio", { name: /^E6/ }).click();
    await expect(page).toHaveURL(/[?&]epoch=6/);
    await page.reload();
    await expect(page.getByRole("table", { name: "Test renders at epoch 6" })).toBeVisible();
    // The creator says what they want in their own words; Render writes the prompt and
    // renders it at three weights with the picked checkpoint.
    await page.waitForLoadState("networkidle");
    await page.getByRole("textbox", { name: "Your scene" }).fill("standing in a park at dusk");
    await page.getByRole("button", { name: "Render", exact: true }).click();
    await completeOpenJobs(page.request, id, 1);
    await expect(page.getByText("standing in a park at dusk", { exact: true }).last()).toBeVisible({ timeout: 60_000 });
  });

  await test.step("Publish — pick the listing's images from a plain grid", async () => {
    await page.getByRole("button", { name: "Continue to publish" }).click();
    // Most of the picked checkpoint's renders are unrated, so Continue asks before moving on.
    await expect(page.getByText(/^9 of 9 renders are unrated\. Publish E8 at weight 0\.8 anyway\?$/)).toBeVisible();
    await page.getByRole("menuitem", { name: "Publish anyway" }).click();
    await expect(page).toHaveURL(`/w/${id}/publish`);
    await expect(page.getByRole("heading", { name: "Listing", exact: true })).toBeVisible();
    await expect(page.getByText(/^Version 1, epoch 8 · /)).toBeVisible();
    // The shipped checkpoint's nine test images and the three rendered on Train.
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
