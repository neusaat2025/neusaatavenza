import { expect, test, type Page, type TestInfo } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill("admin@neusaat.com");
  await page.getByLabel(/password/i).fill("MGSalesRepAdmin@2026");
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  await expect(page.locator("#main-content")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "page should not overflow the viewport horizontally").toBeLessThanOrEqual(1);
  await testInfo.attach(name, {
    body: await page.screenshot({ fullPage: true, animations: "disabled" }),
    contentType: "image/png",
  });
}

const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "mobile", width: 390, height: 844 },
] as const;

for (const viewport of viewports) {
  for (const theme of ["light", "dark"] as const) {
    test(`dashboard visual smoke: ${viewport.name} ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      await page.addInitScript(
        ({ selectedTheme, density }) => {
          localStorage.setItem("pr_theme", selectedTheme);
          localStorage.setItem("pr_density", density);
        },
        { selectedTheme: theme, density: theme === "dark" ? "compact" : "comfortable" },
      );
      await login(page);
      await capture(page, testInfo, `dashboard-${viewport.name}-${theme}`);
    });
  }
}

test("representative route families remain visually stable", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem("pr_theme", "light");
    localStorage.setItem("pr_density", "comfortable");
  });
  await login(page);

  for (const route of ["visits", "doctors", "orders", "samples", "admin"]) {
    await page.goto(`/${route}`, { waitUntil: "domcontentloaded" });
    expect(page.url()).not.toMatch(/\/login/);
    await capture(page, testInfo, `route-${route}`);
  }
});