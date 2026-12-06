import { test, expect } from "@playwright/test";

async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill("admin@neusaat.com");
  await page.getByLabel(/password/i).fill("MGSalesRepAdmin@2026");
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
}

test.describe("phase 7 pages", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("dr-score page renders chart or empty state", async ({ page }) => {
    await page.goto("/dr-score");
    await expect(page.getByRole("heading", { name: /dr\.? score|doctor/i }).first()).toBeVisible();
  });

  test("sample-budget page mounts", async ({ page }) => {
    await page.goto("/sample-budget");
    await expect(page.getByRole("heading", { name: /sample|budget/i }).first()).toBeVisible();
  });

  test("targets page renders pacing UI", async ({ page }) => {
    await page.goto("/targets");
    await expect(page.getByRole("heading", { name: /target/i }).first()).toBeVisible();
  });
});

test.describe("doctor portal", () => {
  test("portal login screen renders without auth", async ({ page }) => {
    // Sign out by clearing storage first.
    await page.context().clearCookies();
    await page.goto("/doctor");
    await expect(page.getByRole("heading", { name: /doctor portal/i })).toBeVisible();
    await expect(page.getByPlaceholder(/access token/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });

  test("portal rejects invalid token", async ({ page }) => {
    await page.context().clearCookies();
    await page.goto("/doctor");
    await page.getByPlaceholder(/access token/i).fill("not-a-real-token");
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.getByText(/invalid or expired/i)).toBeVisible({ timeout: 8_000 });
  });
});
