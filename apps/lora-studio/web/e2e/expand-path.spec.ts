import { expect, test } from "@playwright/test";

import { completeAllJobs, pngFile, primary, signIn, startLora } from "./helpers";

/**
 * Flow: expand path (specs/test-flows.md, flow 1), in the browser: one reference to a
 * reviewed dataset. Runs on desktop and at phone width (playwright.config.ts projects).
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
    await page.getByLabel("Add a reference").setInputFiles([pngFile("ref.png")]);
    // Continue stays pressable during an upload and names what is missing, so wait for it to land.
    await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(1);
    await page.getByRole("button", { name: "Continue to dataset" }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${id}/dataset`));
  });

  await test.step("Dataset — compose, write instructions, generate", async () => {
    const slider = page.getByRole("slider").first();
    await expect(slider).toBeVisible();
    await page.getByRole("button", { name: "Write instructions", exact: true }).click();
    await expect(page.getByRole("button", { name: "Regenerate all" })).toBeVisible({ timeout: 60_000 });
    await expect(primary(page)).toHaveText(/^Generate/);
    await primary(page).click();
  });

  await test.step("Dataset — finished images land in Review, one opens in the drawer", async () => {
    await completeAllJobs(page.request, id);
    await expect(page.getByRole("button", { name: "Continue to training" })).toBeEnabled({ timeout: 90_000 });

    // The next step stays in reach after scrolling to the last tile: pinned in the header
    // on a desktop, at the bottom on a phone.
    await page.getByRole("button", { name: /^Open / }).last().scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: "Continue to training" })).toBeInViewport();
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
});
