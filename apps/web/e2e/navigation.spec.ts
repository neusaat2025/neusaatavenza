import { test, expect } from "@playwright/test";

async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill("admin@neusaat.com");
  await page.getByLabel(/password/i).fill("MGSalesRepAdmin@2026");
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
}

const ROUTES = [
  "/dashboard",
  "/visits",
  "/doctors",
  "/products",
  "/dcr",
  "/expenses",
  "/reports",
  "/leaderboard",
  "/insights",
  "/routes",
  "/samples",
  "/rcpa",
  "/territories",
];

test.describe("navigation smoke", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  for (const path of ROUTES) {
    test(`navigates to ${path}`, async ({ page }) => {
      const resp = await page.goto(path, { waitUntil: "domcontentloaded" });
      // Either 200 or client-side rendered; just assert no redirect to /login
      expect(page.url()).not.toMatch(/\/login/);
      // page must render some heading or main content
      await expect(page.locator("main, [role=main], h1, h2").first()).toBeVisible({ timeout: 10_000 });
      // suppress unused-var warning for resp
      void resp;
    });
  }
});
