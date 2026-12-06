import { test, expect } from "@playwright/test";

async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill("admin@neusaat.com");
  await page.getByLabel(/password/i).fill("MGSalesRepAdmin@2026");
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
}

test.describe("data pages", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("reports page renders filter bar and grid/empty state", async ({ page }) => {
    await page.goto("/reports");
    await expect(page.getByRole("heading", { name: /reports/i })).toBeVisible();
    // either a generate button (manager+) or filter controls
    const hasControls = await page.locator('select, button:has-text("Generate")').count();
    expect(hasControls).toBeGreaterThan(0);
  });

  test("leaderboard page renders period tabs", async ({ page }) => {
    await page.goto("/leaderboard");
    await expect(page.getByRole("heading", { name: /leaderboard/i })).toBeVisible();
    await expect(page.getByText(/week|month|quarter/i).first()).toBeVisible();
  });

  test("insights page renders timeline or empty state", async ({ page }) => {
    await page.goto("/insights");
    await expect(page.getByRole("heading", { name: /insights/i })).toBeVisible();
  });

  test("routes page mounts (map may lazy-load)", async ({ page }) => {
    await page.goto("/routes");
    await expect(page.getByRole("heading", { name: /route|routes/i }).first()).toBeVisible();
  });

  test("samples page shows tabs", async ({ page }) => {
    await page.goto("/samples");
    await expect(page.getByText(/inventory|distribution|rcpa/i).first()).toBeVisible();
  });

  test("territories page renders cards or empty state", async ({ page }) => {
    await page.goto("/territories");
    await expect(page.getByRole("heading", { name: /territories/i })).toBeVisible();
  });
});
