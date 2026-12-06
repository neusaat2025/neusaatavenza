import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Isolated presentation fixtures: no credentials, backend or production writes.
const modules = [...readFileSync(join(__dirname, "../lib/nav.ts"), "utf8").matchAll(/module: "([^"]+)"/g)].map(m => m[1]);
const doctor = { id: "doctor-preview", name: "Dr. Ananya Kumar", specialty: "General Medicine", city: "Bengaluru", territory: "Bangalore East", tier: "A", isActive: true, phone: "", lastVisitAt: null };
const empty = { items: [], total: 0, totalPages: 1, page: 1 };

async function fixture(page: Page, theme?: string, limited = false) {
  await page.context().addCookies([{ name: "pr_sess", value: "preview", url: test.info().project.use.baseURL ?? "http://localhost:3100" }]);
  await page.addInitScript(({ theme, limited }) => {
    localStorage.setItem("pr_auth", JSON.stringify({ state: { user: { id: "preview", name: "Priya Sharma", email: "preview@example.test", role: limited ? "mr" : "admin", tenantId: "preview", tenantName: "Avenza Preview", permissions: [] }, accessToken: null }, version: 0 }));
    if (theme && !localStorage.getItem("pr_theme")) localStorage.setItem("pr_theme", theme);
    if (!localStorage.getItem("pr_density")) localStorage.setItem("pr_density", "compact");
  }, { theme, limited });
  const errors: string[] = [];
  const writes: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/v1/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split("/api/v1")[1];
    if (path === "/auth/refresh") { await route.fulfill({ json: { accessToken: "isolated-preview-token" } }); return; }
    if (request.method() !== "GET") { writes.push(`${request.method()} ${path}`); await route.fulfill({ status: 409, json: { message: "Writes disabled in visual fixtures" } }); return; }
    let body: unknown = empty;
    switch (path) {
      case "/rbac/effective": body = { role: limited ? "mr" : "admin", workspace: "standard", permissions: limited ? { dashboard: "read", doctors: "read" } : Object.fromEntries(modules.map(m => [m, "full"])) }; break;
      case "/users/branding": body = { branding: { title: "MG Avenza", subtitle: "Field intelligence suite", iconText: "MG", browserTitle: "Avenza design review" } }; break;
      case "/users/session-config": body = { sessionTimeoutMinutes: 0 }; break;
      case "/notifications": body = { unreadCount: 3, nextCursor: null, rows: [{ id: "alert-preview", type: "client_change", category: "approval", severity: "info", title: "Doctor approval required", body: "Dr. Ananya Kumar · submitted by R. Selvam", deepLink: "/client-approvals?request=request-preview", read: false, createdAt: "2026-09-19T03:00:00Z" }] }; break;
      case "/dashboard/stats": body = { todayVisits: 18, monthVisits: 246, activeReps: 12, pendingDCRs: 3, scope: "team", approvals: { dcrs: 3, expenses: 2, tourPlans: 1, total: 6 }, sparklines: { visits: [9, 12, 10, 15, 13, 16, 18], expenses: [], repActivity: [4, 6, 8, 10, 9, 11, 12], dcrActivity: [6, 5, 4, 4, 3, 2, 3] } }; break;
      case "/dashboard/activity": body = [{ id: "activity", who: "R. Selvam", what: "Completed a doctor visit", at: "2026-09-19T03:00:00Z" }]; break;
      case "/dashboard/upcoming": case "/ai/insights": body = []; break;
      case "/doctors": body = { ...empty, items: [doctor], total: 1 }; break;
      case "/doctors/celebrations": body = { within: 7, items: [] }; break;
      case "/territories/assignable": case "/territories": body = [{ id: "territory-preview", name: "Bangalore East", city: "Bengaluru" }]; break;
      case "/client-change-requests": body = { ...empty, total: 1, pendingCount: 2, resolutionCount: 0, items: [{ id: "request-preview", reference: "CR-2026-0042", clientType: "doctor", operation: "create", status: "pending", proposed: { name: doctor.name, territory: "Bangalore East" }, submitterName: "R. Selvam", approverName: "Priya Sharma", submittedAt: "2026-09-19T03:00:00Z", permittedActions: [], workflow: { phase: "approval", holder: { name: "Priya Sharma" } } }] }; break;
      case "/secondary-orders/summary": body = { totalOrders: 24, monthOrders: 8, totalMonthValue: 48250, pendingBooking: 3, statusBreakdown: {} }; break;
      case "/secondary-orders": body = { ...empty, total: 1, items: [{ id: "order-preview", customerType: "doctor", customer: { ...doctor }, chemist: { ...doctor }, stockist: { id: "stockist-preview", name: "Sunrise Distributors", city: "Bengaluru" }, repName: "R. Selvam", orderDate: "2026-09-19", createdAt: "2026-09-19T03:00:00Z", status: "draft", totalValue: 2450, items: [], customLines: [], allowedActions: [] }] }; break;
      case "/integrations/hrms": body = { integration: null }; break;
      case "/reports/catalogue": body = { categories: [], reports: [] }; break;
      case "/detailing/assets": body = { items: [] }; break;
      case "/rbac/matrix": body = {
        matrix: { super_admin: { dashboard: "full" }, admin: { dashboard: "full" }, manager: { dashboard: "read" }, mr: { dashboard: "read" } },
        modules: [{ id: "dashboard", label: "Dashboard", group: "Core", description: "Dashboard access" }],
        roles: ["super_admin", "admin", "manager", "mr"],
        accessLevels: ["none", "read", "write", "full"],
      }; break;
      case "/tracking/summary": body = { totalMrs: 0, online: 0, away: 0, offline: 0, withLocationToday: 0 }; break;
      case "/tracking/live": body = { reps: [] }; break;
      case "/territories/operational": body = { territories: [] }; break;
    }
    await route.fulfill({ json: body });
  });
  return { errors, writes };
}

const screens = [
  ["dashboard", /Good (morning|afternoon|evening), Priya/],
  ["doctors", "Doctors"],
  ["secondary-orders", "Secondary Orders"],
  ["client-approvals", "Client approvals"],
  ["settings/integrations", "Integrations"],
] as const;

for (const viewport of [{ name: "desktop", width: 1440, height: 1000 }, { name: "tablet", width: 768, height: 1024 }, { name: "phone", width: 390, height: 844 }]) {
  for (const theme of ["light", "dark"]) {
    test(`review screens: ${viewport.name} ${theme}`, async ({ page }, testInfo) => {
      test.setTimeout(180_000);
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      const state = await fixture(page, theme);
      for (const [path, title] of screens) {
        await page.goto(`/${path}`);
        await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible({ timeout: 20_000 });
        await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
        if (path === "doctors") await expect(page.getByText(doctor.name).first()).toBeVisible();
        if (path === "client-approvals") await expect(page.getByText("CR-2026-0042")).toBeVisible();
        if (path === "secondary-orders") await expect(page.getByText("Sunrise Distributors").first()).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        // Reveal below-the-fold sections before a full-page capture. They use
        // viewport-triggered entrance motion in normal use.
        for (const heading of await page.locator("#main-content h3").all()) await heading.scrollIntoViewIfNeeded();
        await page.evaluate(() => window.scrollTo(0, 0));
        if (path === "dashboard") {
          await expect(page.getByText("Completed a doctor visit")).toBeVisible();
          await expect.poll(() => page.getByText("Completed a doctor visit").evaluate(el => {
            let opacity = 1;
            for (let node: Element | null = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
            return opacity;
          })).toBe(1);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} horizontal overflow`).toBeLessThanOrEqual(1);
        const name = `${path.replaceAll("/", "-")}-${viewport.name}-${theme}.png`;
        await page.screenshot({ path: testInfo.outputPath(name), fullPage: true, animations: "disabled" });
      }
      expect(state.errors).toEqual([]);
      expect(state.writes).toEqual([]);
    });
  }
}

test("appearance, search, navigation and notifications remain accessible", async ({ page }) => {
  await fixture(page);
  await page.goto("/doctors");
  await expect(page.getByRole("heading", { name: "Doctors", exact: true })).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByLabel("Theme", { exact: true }).selectOption("dark");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: "Switch to comfortable density" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-density", "comfortable");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Appearance", exact: true })).toBeFocused();
  await expect(page.getByLabel("Theme", { exact: true })).toBeHidden();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Doctors", exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("html")).toHaveAttribute("data-density", "comfortable");
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
  await page.getByRole("button", { name: "Clients", exact: true }).focus();
  await expect(page.getByRole("menuitem", { name: "Doctors", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Doctors", exact: true }).click();
  await page.getByRole("button", { name: /Notifications, 3 unread/ }).click();
  await expect(page.getByText("Doctor approval required")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Doctor approval required")).toBeHidden();
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByRole("radio", { name: "Tabs", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Expand sidebar", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Clients", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Doctors", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Integrations", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("order entry stays usable on a phone without changing or saving data", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page, "light");
  await page.goto("/secondary-orders");
  await page.getByRole("button", { name: "Book order", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Book secondary order" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Search chemist", { exact: true })).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("order-entry-phone.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(state.errors).toEqual([]);
  expect(state.writes).toEqual([]);
});

test("mobile drawer keeps the same permission-filtered destinations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page, "light", true);
  await page.goto("/doctors");
  await expect(page.getByRole("heading", { name: "Doctors", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open menu", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Mobile navigation" });
  await expect(drawer.getByRole("link", { name: "Doctors", exact: true })).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Integrations", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
});

test("shared search fields keep icon, text and clear action separated", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await fixture(page, "dark");

  const fields = [
    ["/warehouse-reports", "Search warehouse reports"],
    ["/detailing", "Search detailing assets"],
    ["/rbac", "Search permissions"],
    ["/live", "Search reps"],
  ] as const;

  for (const [path, label] of fields) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => { document.documentElement.style.fontSize = "20px"; });
    const input = page.getByLabel(label, { exact: true });
    await expect(input).toBeVisible({ timeout: 20_000 });
    await input.fill("sample");
    const layout = await input.evaluate((element) => {
      const input = element as HTMLInputElement;
      const wrapper = input.closest("[data-search-field]");
      const icon = wrapper?.querySelector(".pr-search-field__icon");
      const clear = wrapper?.querySelector(".pr-search-field__clear");
      if (!(icon instanceof SVGElement)) return null;
      const inputRect = input.getBoundingClientRect();
      const iconRect = icon.getBoundingClientRect();
      const style = getComputedStyle(input);
      return {
        iconGap: inputRect.left + parseFloat(style.paddingInlineStart) - iconRect.right,
        clearGap: clear instanceof HTMLButtonElement
          ? clear.getBoundingClientRect().left - (inputRect.right - parseFloat(style.paddingInlineEnd))
          : null,
      };
    });
    expect(layout).not.toBeNull();
    expect(layout!.iconGap, `${path} leading icon gap`).toBeGreaterThanOrEqual(4);
    if (layout!.clearGap != null) expect(layout!.clearGap, `${path} trailing clear gap`).toBeGreaterThanOrEqual(0);
  }
});
