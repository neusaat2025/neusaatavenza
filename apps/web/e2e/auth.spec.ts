import { test, expect } from "@playwright/test";

test.describe("auth", () => {
  test("redirects unauthenticated users to /login with next param", async ({ page }) => {
    await page.goto("/dashboard");
    await page.waitForURL(/\/login(\?.*)?$/);
    expect(page.url()).toMatch(/next=/);
  });

  test("login form renders required fields", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByLabel(/email/i)).toBeVisible();
    await expect(page.getByLabel(/password/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in|log in/i })).toBeVisible();
  });

  test("login with valid creds reaches dashboard", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel(/email/i).fill("admin@neusaat.com");
    await page.getByLabel(/password/i).fill("MGSalesRepAdmin@2026");
    await page.getByRole("button", { name: /sign in|log in/i }).click();
    await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});
