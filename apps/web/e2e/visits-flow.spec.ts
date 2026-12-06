import { test, expect } from "@playwright/test";

async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill("admin@neusaat.com");
  await page.getByLabel(/password/i).fill("MGSalesRepAdmin@2026");
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 15_000 });
}

test("plan visit flow reaches confirmation", async ({ page }) => {
  await login(page);
  await page.goto("/visits/new");

  await expect(page.getByRole("heading", { name: /plan a visit/i })).toBeVisible();
  const doctorSelect = page.locator("select");
  await expect(doctorSelect).toBeVisible();

  const doctorOptions = await doctorSelect.locator("option").evaluateAll((options) =>
    options.map((option) => ({ value: option.getAttribute("value") ?? "", disabled: option.hasAttribute("disabled") })),
  );
  const firstDoctor = doctorOptions.find((option) => option.value && !option.disabled);
  expect(firstDoctor).toBeTruthy();
  await doctorSelect.selectOption(firstDoctor!.value);

  await page.getByLabel(/^notes$/i).fill("Follow-up on sample availability and next clinic date.");
  await page.getByRole("button", { name: /save visit/i }).click();

  await page.waitForURL(/\/visits\/[^/?]+\?review=dcr&created=1/i, { timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("dialog", { name: /dcr details/i })).toBeVisible();
});