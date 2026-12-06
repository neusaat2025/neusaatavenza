/**
 * Pilot walk-through: every page in the menu, opened by each role of each
 * rehearsal company (apps/api/scripts/pilot-rehearsal.ts setup), on a running
 * install. Skipped unless PILOT_ACCOUNTS points at the accounts file.
 *
 *   PILOT_ACCOUNTS=.../accounts.json PILOT_REPORT=.../walkthrough.json \
 *   PLAYWRIGHT_BASE_URL=http://localhost:3300 PLAYWRIGHT_NO_SERVER=1 \
 *     npx playwright test e2e/pilot-walkthrough.spec.ts --workers=1
 *
 * A page fails when it crashes (error screen or an uncaught error), when the
 * API answers 5xx, or when it sends the person back to sign in. Pages outside
 * the plan or the role must refuse calmly; they are listed, not failed.
 */
import { expect, test, type Page } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

interface Account { role: string; email: string; password: string }
interface Company { plan: string; name: string; accounts: Account[] }

const accountsFile = process.env.PILOT_ACCOUNTS;
const companies: Company[] = accountsFile && existsSync(accountsFile) ? JSON.parse(readFileSync(accountsFile, "utf8")).companies : [];
// Admin on every plan; the other roles on the smallest and the largest plan.
const ROLES_FOR: Record<string, string[]> = { core: ["admin", "manager", "mr", "employee"], pro: ["admin"], workforce: ["admin"], enterprise: ["admin", "manager", "mr", "employee"] };

const navSource = readFileSync(resolve(__dirname, "../lib/nav.ts"), "utf8");
// PILOT_PATHS (comma separated) and PILOT_ONLY ("core·admin,enterprise·mr") narrow a re-check.
const ROUTES = process.env.PILOT_PATHS
  ? process.env.PILOT_PATHS.split(",").map((p) => p.trim()).filter(Boolean)
  : [...new Set([...navSource.matchAll(/href: "(\/[^"]*)"/g)].map((m) => m[1]!))].sort();
const ONLY = process.env.PILOT_ONLY?.split(",").map((s) => s.trim());

interface PageResult { path: string; finalPath: string; heading: string; crashed: boolean; pageErrors: string[]; serverErrors: string[]; refused: number; ms: number }
// Merged with what is already in the file: Playwright restarts its worker after a
// failed test, which would otherwise lose the earlier results.
const report: Record<string, PageResult[]> = process.env.PILOT_REPORT && existsSync(process.env.PILOT_REPORT) ? JSON.parse(readFileSync(process.env.PILOT_REPORT, "utf8")) : {};

// Sign-in allows 5 attempts a minute from one address; pace them.
let lastLogin = 0;
async function signIn(page: Page, a: Account) {
  const wait = lastLogin + 13_000 - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  lastLogin = Date.now();
  await page.goto("/login");
  await page.locator("#login-email").fill(a.email);
  await page.locator("#login-password").fill(a.password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
}

test.describe("pilot walk-through", () => {
  test.skip(companies.length === 0, "set PILOT_ACCOUNTS (scripts/pilot-rehearsal.ts setup)");

  for (const c of companies) {
    for (const a of c.accounts.filter((x) => (ROLES_FOR[c.plan] ?? []).includes(x.role) && (!ONLY || ONLY.includes(`${c.plan}·${x.role}`)))) {
      test(`${c.plan} · ${a.role}`, async ({ page }) => {
        test.setTimeout(45 * 60_000);
        await signIn(page, a);
        const results: PageResult[] = [];
        for (const path of ROUTES) {
          const pageErrors: string[] = [];
          const serverErrors: string[] = [];
          let refused = 0;
          const onError = (e: Error) => pageErrors.push(e.message.slice(0, 200));
          const onResponse = (r: import("@playwright/test").Response) => {
            if (!r.url().includes("/api/v1/")) return;
            if (r.status() >= 500) serverErrors.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
            if (r.status() === 403) refused++;
          };
          page.on("pageerror", onError);
          page.on("response", onResponse);
          const t = Date.now();
          await page.goto(path, { waitUntil: "domcontentloaded", timeout: 120_000 }).catch((e) => pageErrors.push(`navigation: ${(e as Error).message.slice(0, 120)}`));
          await page.locator("main, h1").first().waitFor({ timeout: 60_000 }).catch(() => {});
          await page.waitForTimeout(1500);
          const crashed = await page.getByText("Something went wrong").first().isVisible().catch(() => false);
          const heading = (await page.locator("h1").first().textContent({ timeout: 1000 }).catch(() => "")) ?? "";
          results.push({ path, finalPath: new URL(page.url()).pathname, heading: heading.trim().slice(0, 80), crashed, pageErrors, serverErrors, refused, ms: Date.now() - t });
          page.off("pageerror", onError);
          page.off("response", onResponse);
        }
        report[`${c.plan} · ${a.role}`] = results;
        if (process.env.PILOT_REPORT) writeFileSync(process.env.PILOT_REPORT, JSON.stringify(report, null, 2));

        const failures = results.filter((r) => r.crashed || r.pageErrors.length || r.serverErrors.length || r.finalPath.startsWith("/login"));
        expect(failures, JSON.stringify(failures, null, 2).slice(0, 4000)).toEqual([]);
      });
    }
  }
});
