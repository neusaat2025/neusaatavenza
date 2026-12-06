import { test, expect } from "@playwright/test";

test.setTimeout(90_000); // Allow the first local Next.js compilation.

// Test data only: all API traffic is fulfilled in-browser, never real accounts.
const period = { type: "monthly", key: "2026-09", label: "Sep 2026", start: "2026-09-01", end: "2026-10-01" };
const board = {
  period, editable: true, elapsed: .5, total: { target: 1000, achieved: 400, reps: 4 },
  territories: [
    { territoryId: "east", territoryName: "Bangalore East", target: 600, achieved: 250, managers: [
      { managerId: "m1", managerName: "Priya Sharma", target: 300, achieved: 100, reps: [
        { repId: "r1", repName: "Ravi Kumar", target: 100, achieved: 40, orders: 2 },
        { repId: "r2", repName: "Sudi PK", target: 200, achieved: 60, orders: 1 },
      ] },
      { managerId: "m2", managerName: "Anita Rao", target: 300, achieved: 150, reps: [
        { repId: "r3", repName: "Sha K", target: 300, achieved: 150, orders: 3 },
      ] },
    ] },
    { territoryId: "west", territoryName: "Bangalore West", target: 400, achieved: 150, managers: [
      { managerId: null, managerName: "No reporting manager", target: 400, achieved: 150, reps: [
        { repId: "r4", repName: "MR User", target: 400, achieved: 150, orders: 0 },
      ] },
    ] },
  ],
};

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "pr_sess", value: "1", url: baseURL! }]);
  await page.addInitScript(() => {
    localStorage.setItem("pr_auth", JSON.stringify({ state: { user: {
      id: "test-admin", name: "Test Admin", email: "admin@example.test", role: "admin", tenantId: "test-tenant", tenantName: "Demo", permissions: [],
    }, accessToken: null }, version: 0 }));
  });
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let json: unknown = {};
    if (path.endsWith("/rbac/effective")) json = { permissions: { dashboard: "read", targets: "full" } };
    else if (path.endsWith("/sales-targets/board")) json = board;
    else if (path.endsWith("/sales-targets/periods")) json = { periodType: "monthly", periods: [period] };
    else if (path.endsWith("/auth/refresh")) json = { accessToken: "test-only-token" };
    else if (path.endsWith("/notifications/count")) json = { count: 0 };
    await route.fulfill({ json });
  });
});

test("tree indentation, editing, keyboard navigation and collapse remain aligned", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto("/sales-targets");
  const table = page.getByRole("table", { name: "Sales targets by territory, manager and rep" });
  await expect(table).toBeVisible();
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  const positions = await table.locator("[data-tree-node]").evaluateAll(nodes => nodes.slice(0, 3).map(node => node.querySelector('svg:last-of-type')!.getBoundingClientRect().x));
  expect(positions[1]! - positions[0]!).toBe(32);
  expect(positions[2]! - positions[1]!).toBe(32);
  const ravi = page.getByLabel("Target for Ravi Kumar");
  await ravi.fill("500");
  await expect(table.locator('tr[data-node-kind="manager"]').first()).toContainText("₹700");
  await expect(table.locator('tr[data-node-kind="territory"]').first()).toContainText("₹1,000");
  await ravi.press("Enter");
  await expect(page.getByLabel("Target for Sudi PK")).toBeFocused();
  await page.getByLabel("Target for Sudi PK").evaluate(el => {
    const data = new DataTransfer(); data.setData("text", "250\n350");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(page.getByLabel("Target for Sudi PK")).toHaveValue("250");
  await expect(page.getByLabel("Target for Sha K")).toHaveValue("350");
  const manager = page.getByRole("button", { name: "Manager: Priya Sharma, 2 reps" });
  await manager.click();
  await expect(manager).toHaveAttribute("aria-expanded", "false");
  await expect(ravi).toHaveCount(0);
  await expect(page.getByLabel("Target for Sha K")).toBeVisible();
  await manager.press("Enter");
  await expect(ravi).toHaveValue("500");
  const territory = page.getByRole("button", { name: "Territory: Bangalore East, 3 reps" });
  await territory.click();
  await expect(manager).toHaveCount(0);
  await expect(page.getByLabel("Target for MR User")).toBeVisible();
  await territory.click();
  await table.screenshot({ path: testInfo.outputPath("sales-target-tree.png") });
});

test("narrow dark layout keeps branches and numbers in a scrollable table", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/sales-targets");
  const table = page.getByRole("table", { name: "Sales targets by territory, manager and rep" });
  await expect(table).toBeVisible();
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  const dimensions = await table.evaluate(el => ({ table: el.scrollWidth, viewport: el.parentElement!.clientWidth, document: document.documentElement.scrollWidth, screen: innerWidth }));
  expect(dimensions.table).toBeGreaterThan(dimensions.viewport);
  expect(dimensions.document).toBeLessThanOrEqual(dimensions.screen);
  await table.locator("..").screenshot({ path: testInfo.outputPath("sales-target-tree-dark.png") });
});

test("read-only targets keep the same collapsible hierarchy without editable amounts", async ({ page }) => {
  await page.route("**/sales-targets/board**", route => route.fulfill({ json: { ...board, editable: false } }));
  await page.goto("/sales-targets");
  await expect(page.getByLabel("Target for Ravi Kumar")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Bulk upload", exact: true })).toHaveCount(0);
  const manager = page.getByRole("button", { name: "Manager: Priya Sharma, 2 reps" });
  await manager.click();
  await expect(page.getByLabel("Target for Ravi Kumar")).toHaveCount(0);
  await manager.click();
  await expect(page.getByLabel("Target for Ravi Kumar")).toBeDisabled();
});

test("bulk upload downloads the selected template and shows atomic row failures", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1366, height: 1000 });
  await page.route("**/sales-targets/template?**", route => route.fulfill({ contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body: "test-download" }));
  await page.route("**/sales-targets/bulk-upload?**", route => route.fulfill({ status: 422, json: {
    error: "Nothing imported. Fix the listed errors.",
    summary: { totalRows: 4, imported: 0, failed: 1, notImported: 3, errors: [{ row: 7, column: "Target (INR)", repName: "Sudi PK", reason: "Enter a number, not text or a formula." }] },
  } }));
  await page.goto("/sales-targets");
  await page.getByRole("button", { name: "Edit this period in Excel", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Bulk upload Sales Targets" });
  await expect(dialog).toContainText("Sep 2026");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download Excel template" }).click();
  expect((await download).suggestedFilename()).toBe("sales-targets-2026-09.xlsx");
  await dialog.getByLabel("Completed template").setInputFiles({ name: "sales-targets-2026-09.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("test-upload") });
  await dialog.getByRole("button", { name: "Validate & import all rows" }).click();
  await expect(dialog.getByRole("heading", { name: "Nothing imported" })).toBeVisible();
  const errors = dialog.getByRole("table", { name: "Upload validation errors" });
  await expect(errors).toContainText("Sudi PK");
  await expect(errors).toContainText("Enter a number");
  await expect(dialog).toContainText("Rows without individual errors were also withheld");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await dialog.screenshot({ path: testInfo.outputPath("sales-target-upload-errors.png") });
});

test("bulk import success refreshes targets; dirty grid changes disable bulk upload", async ({ page }) => {
  let boardReads = 0;
  await page.route("**/sales-targets/board**", route => { boardReads++; return route.fulfill({ json: board }); });
  await page.route("**/sales-targets/bulk-upload?**", route => route.fulfill({ json: { summary: { totalRows: 4, imported: 4, failed: 0, notImported: 0, errors: [] } } }));
  await page.goto("/sales-targets");
  const bulk = page.getByRole("button", { name: "Bulk upload", exact: true });
  await page.getByLabel("Target for Ravi Kumar").fill("999");
  await expect(bulk).toBeDisabled();
  await page.getByLabel("Target for Ravi Kumar").fill("100");
  await bulk.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Completed template").setInputFiles({ name: "targets.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from("test-upload") });
  const before = boardReads;
  await dialog.getByRole("button", { name: "Validate & import all rows" }).click();
  await expect(dialog.getByRole("heading", { name: "Import completed" })).toBeVisible();
  await expect.poll(() => boardReads).toBeGreaterThan(before);
  await expect(dialog.getByRole("button", { name: "Validate & import all rows" })).toBeDisabled();
});

test("bulk upload on a narrow dark screen rejects non-Excel files locally", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let uploads = 0;
  await page.route("**/sales-targets/bulk-upload?**", route => { uploads++; return route.fulfill({ json: {} }); });
  await page.goto("/sales-targets");
  await page.getByRole("button", { name: "Bulk upload", exact: true }).click();
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Completed template").setInputFiles({ name: "doctors.csv", mimeType: "text/csv", buffer: Buffer.from("test") });
  await dialog.getByRole("button", { name: "Validate & import all rows" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Sales Targets .xlsx template");
  expect(uploads).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.screenshot({ path: testInfo.outputPath("sales-target-upload-mobile-dark.png") });
});
