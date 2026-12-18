import { expect, test } from "@playwright/test";

test("home page tab title is HackKU27", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle("HackKU27");
});
