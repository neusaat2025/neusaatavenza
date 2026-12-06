import { test, expect } from "@playwright/test";

async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill("admin@neusaat.com");
  await page.getByLabel(/password/i).fill("MGSalesRepAdmin@2026");
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
}

test("add doctor flow reaches confirmation", async ({ page }) => {
  await login(page);
  await page.goto("/doctors/new");

  await expect(page.getByRole("heading", { name: /add a doctor/i })).toBeVisible();
  await page.getByPlaceholder(/doctor name/i).fill("Dr. Test SFA");
  await page.getByPlaceholder(/specialty/i).fill("General Medicine");
  await page.getByPlaceholder(/city/i).fill("Pune");
  await page.getByRole("button", { name: /save doctor/i }).click();

  await page.waitForURL(/\/doctors\?created=1/i, { timeout: 15_000 });
});