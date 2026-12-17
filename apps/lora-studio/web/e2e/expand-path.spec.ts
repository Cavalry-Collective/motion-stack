import { expect, test } from "@playwright/test";

import { completeAllJobs, pngFile, primary, signIn, startLora } from "./helpers";

/**
 * Flow: expand path (specs/test-flows.md, flow 1), in the browser: one reference to a
 * reviewed dataset, with the shot prompts read before generating and one image removed
 * and brought back by keyboard. Runs on desktop and at phone width (playwright.config.ts projects).
 *
 * Needs the isolated test-mode stack in apps/lora-studio/RUNNING.md § 5: the real buttons submit RunPod
 * jobs, and only the stub keeps them free. Job completion is the one step played over
 * HTTP, since in production RunPod makes that call, not a person.
 */

test("Expand path: reference to a reviewed dataset", async ({ page }) => {
  test.slow();
  await signIn(page);
  const id = await startLora(page, { name: `Expand ${Date.now()}`, type: "Character" });

  await test.step("Subject — one reference, then continue", async () => {
    // Real views beat invented ones, so a character is asked for 3 to 5 photos and the views that help.
    await expect(page.getByText("3 to 5 photos help most: a front view, a profile and a back view.", { exact: false })).toBeVisible();
    // The tab names the LoRA and the stage.
    await expect(page).toHaveTitle(/^Expand \d+ · Subject · LoRA Studio$/);
    // Continue with no photo says what to do, visibly, under the photos.
    await page.getByRole("button", { name: "Continue to dataset" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Add at least one reference photo" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/w/${id}/subject`));
    await page.getByLabel("Add a reference").setInputFiles([pngFile("ref.png")]);
    await expect(page.getByRole("alert").filter({ hasText: "Add at least one reference photo" })).toHaveCount(0);
    // Continue stays pressable during an upload and names what is missing, so wait for it to land.
    await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(1);
    await page.getByRole("button", { name: "Continue to dataset" }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${id}/dataset`));
  });

  await test.step("Dataset — the fixed shot mix, edit shot prompts first, generate", async () => {
    // Standard effort: the researched 6/6/4 split, with no Focus control to move.
    await expect(page.getByText("6 close-up · 6 bust · 4 full body")).toBeVisible();
    await expect(page.getByRole("slider")).toHaveCount(0);
    // Continue to train is the header's action throughout, off until images exist.
    await expect(primary(page)).toHaveText("Continue to train");
    await expect(primary(page)).toBeDisabled();
    await expect(page.getByText("Generate the dataset first")).toBeVisible();

    await page.getByRole("button", { name: "Edit shot prompts first" }).click();
    await expect(page.getByRole("button", { name: "Rewrite shot prompts…" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Regenerate all" })).toHaveCount(0);
    await page.getByRole("button", { name: "Generate dataset" }).click();
  });

  await test.step("Dataset — finished images land in Review, one opens in the drawer", async () => {
    await completeAllJobs(page.request, id);
    await expect(page.getByRole("button", { name: "Continue to train" })).toBeEnabled({ timeout: 90_000 });

    // The next step stays in reach after scrolling to the last tile: pinned in the header
    // on a desktop, at the bottom on a phone.
    await page.getByRole("button", { name: /^Open / }).last().scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: "Continue to train" })).toBeInViewport();
    // The creator's photo trains with the set and sits in the bar, not among the tiles.
    await expect(page.getByRole("button", { name: /^Your photo/ })).toBeVisible();

    const tile = page.getByRole("button", { name: /^Open / }).first();
    await tile.click();
    // A side panel on a desktop, a modal sheet at phone width. The caption is read-only.
    const drawer = page
      .getByRole("region")
      .or(page.getByRole("dialog"))
      .filter({ hasText: "Rewritten automatically with the image" });
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  });

  await test.step("Dataset — a removed image comes back with Undo, and a short set is named", async () => {
    const tiles = page.getByRole("button", { name: /^Open / });
    const before = await tiles.count();
    const first = tiles.first();
    await first.hover();
    await page.getByRole("button", { name: /^Remove / }).first().click();
    await expect(tiles).toHaveCount(before - 1);
    // Focus moves to the tile that took the removed one's place, not to the top of the page.
    await expect(tiles.first()).toBeFocused();
    await expect(page.getByText(/^15 of 16 images\. Training works best with all 16\./)).toBeVisible();
    // The toast rises clear of the bottom action bar on a phone.
    const undo = page.getByRole("button", { name: "Undo" });
    const toastBox = (await undo.locator("xpath=ancestor::li[1]").boundingBox())!;
    const continueBox = (await page.getByRole("button", { name: "Continue to train" }).boundingBox())!;
    expect(toastBox.y + toastBox.height <= continueBox.y || continueBox.y + continueBox.height <= toastBox.y).toBe(true);
    // Undo is a key press away while the toast is open.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(tiles).toHaveCount(before);
    await expect(page.getByText(/Training works best/)).toHaveCount(0);
    await expect(undo).toHaveCount(0);
  });
});
