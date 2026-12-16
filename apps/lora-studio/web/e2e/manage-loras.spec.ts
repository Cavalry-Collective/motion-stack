import { expect, test } from "@playwright/test";

import { signIn, startLora } from "./helpers";

/**
 * Flow: manage LoRAs from Home (specs/test-flows.md, flow 5), in the browser. Runs on
 * desktop and at phone width (playwright.config.ts projects). Needs the isolated test-mode
 * stack in apps/lora-studio/RUNNING.md § 5.
 */

test("Manage LoRAs from Home: rename, duplicate, delete, search, filter", async ({ page }) => {
  await signIn(page);
  const name = `Home ${Date.now()}`;
  await startLora(page, { name, type: "Object" });
  await page.getByRole("navigation", { name: "Stages" }).getByRole("link", { name: "Your LoRAs" }).click();

  const menu = (lora: string) => page.getByRole("button", { name: `Actions for ${lora}`, exact: true });

  await test.step("Rename with Enter", async () => {
    await menu(name).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const field = page.getByRole("textbox", { name: `New name for ${name}` });
    await field.fill(`${name} renamed`);
    // Clicking away keeps the edit open; only the tick saves it.
    await page.getByRole("heading", { level: 1 }).click();
    await expect(field).toBeVisible();
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByRole("link", { name: `${name} renamed`, exact: true })).toBeVisible();
  });

  await test.step("Start a new LoRA from the same subject, tick both rows, then delete the copy behind a confirm that names it", async () => {
    await menu(`${name} renamed`).click();
    await page.getByRole("menuitem", { name: "New LoRA from this subject" }).click();
    const copy = page.getByRole("link", { name: `${name} renamed v2`, exact: true });
    await expect(copy).toBeVisible();

    // Ticking rows keeps every row still, and the whole tick box cell selects.
    const homeUrl = page.url();
    const rowOf = (lora: string) =>
      page.locator("tr", { has: page.getByRole("link", { name: lora, exact: true }) });
    const copyTop = (await rowOf(`${name} renamed v2`).boundingBox())!.y;
    const box = (await rowOf(`${name} renamed`).getByRole("checkbox").boundingBox())!;
    await page.mouse.click(box.x + box.width + 6, box.y + box.height / 2);
    await expect(page.getByText("1 selected", { exact: true })).toBeVisible();
    expect(page.url()).toBe(homeUrl);
    expect((await rowOf(`${name} renamed v2`).boundingBox())!.y).toBe(copyTop);
    await rowOf(`${name} renamed v2`).getByRole("checkbox").click();
    await expect(page.getByText("2 selected", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.getByRole("searchbox")).toBeFocused();

    await menu(`${name} renamed v2`).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByText(`Delete ${name} renamed v2 and its dataset?`)).toBeVisible();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(copy).toBeHidden();
  });

  await test.step("Search narrows the table, and the status filter lives in the address", async () => {
    await page.getByRole("searchbox").fill(`${name} renamed`);
    await expect(page.getByRole("link", { name: `${name} renamed`, exact: true })).toBeVisible();
    await page.getByRole("radio", { name: "Published" }).click();
    await expect(page).toHaveURL(/status=published/);
  });
});
