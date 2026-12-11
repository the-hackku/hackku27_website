import { expect, test } from "@playwright/test";

test("home page loads with title and welcome heading", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle(/.+/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Welcome to HackKU",
  );
  await expect(
    page.getByRole("button", { name: "Learn More" }),
  ).toBeVisible();
});
