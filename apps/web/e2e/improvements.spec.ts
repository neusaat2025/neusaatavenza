import { test, expect } from "@playwright/test";

async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill("admin@neusaat.com");
  await page.getByLabel(/password/i).fill("MGSalesRepAdmin@2026");
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
}

test.describe("notice board", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("notices page renders for admins with a compose action", async ({ page }) => {
    await page.goto("/notices");
    await expect(page.getByRole("heading", { name: /company updates/i }).first()).toBeVisible();
    // Admins can post a notice.
    await expect(page.getByRole("button", { name: /new update/i })).toBeVisible();
  });

  test("notices link is present in navigation", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: /company updates|news/i }).first()).toBeVisible();
  });
});

test.describe("doctor celebrations (D3)", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("dashboard shows a celebrations panel", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: /celebration/i }).first()).toBeVisible();
  });

  test("new doctor form exposes birthday and anniversary fields", async ({ page }) => {
    await page.goto("/doctors/new");
    await expect(page.getByLabel(/birthday/i)).toBeVisible();
    await expect(page.getByLabel(/anniversary/i)).toBeVisible();
  });
});
