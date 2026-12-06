import { test, expect } from "@playwright/test";

test.setTimeout(60_000);

async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill(process.env.E2E_EMAIL ?? "admin@apex.com");
  await page.getByLabel(/password/i).fill(process.env.E2E_PASSWORD ?? "Demo@1234");
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
}

test.describe("dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("renders KPIs and quick actions", async ({ page }) => {
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // KPI tiles exist (at minimum: visits today, monthly visits, active reps, pending DCRs)
    const kpiCount = await page.locator('[data-kpi], .pr-kpi, [aria-label*="visit" i]').count();
    expect(kpiCount).toBeGreaterThan(0);
  });

  test("activity feed loads or shows empty state", async ({ page }) => {
    // Either an activity list or an empty-state heading should be visible
    const activityOrEmpty = page.locator('text=/activity|recent|nothing yet|no activity/i').first();
    await expect(activityOrEmpty).toBeVisible({ timeout: 10_000 });
  });
});
