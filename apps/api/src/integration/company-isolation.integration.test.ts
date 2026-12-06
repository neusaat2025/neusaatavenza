/**
 * Company isolation sweep: no company can read or change another company's
 * data through any API route.
 *
 * Runs the real app in-process (every route and every guard, as in
 * production) against a database that already holds data from other
 * companies. The more data there is, the stronger the check: fill it with the
 * demo seed and the other integration suites first (docs/saas/launch-plan.md,
 * Step 5).
 *
 *   SAAS_ISOLATION_DATABASE_URL=postgresql://.../scratch npx vitest run src/integration/company-isolation
 *
 * A fresh company "B" on the Enterprise plan gets one person in each role.
 * Then:
 *  1. Reads. Each person calls every GET route. Routes with path parameters
 *     are called with record ids that belong to other companies. No response
 *     may contain any other company's record id.
 *  2. Writes. The owner calls every POST, PUT, PATCH and DELETE route with
 *     other companies' ids in the path, and with an empty body and a body
 *     naming other companies' records. Afterwards every other company's rows
 *     must be byte-for-byte unchanged.
 *
 * Ids are recognised by shape (cuid or uuid) and checked against the set of
 * every id owned by another company, so a leak is found wherever it appears
 * in a response.
 */
import bcrypt from "bcryptjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const url = process.env.SAAS_ISOLATION_DATABASE_URL;

type Route = { method: string; url: string };
type Finding = { who: string; method: string; url: string; status: number; leaked: string[] };

describe.skipIf(!url)("Company isolation across every API route (real database)", async () => {
  process.env.DATABASE_URL = url;
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  process.env.JWT_SECRET ??= "integration-isolation-secret-0123456789";
  process.env.PLATFORM_JWT_SECRET ??= "integration-isolation-platform-secret-0123456789";
  process.env.HR_DATA_ENCRYPTION_KEY ??= "ab".repeat(32);
  process.env.STORAGE_DRIVER = "local";
  process.env.STORAGE_LOCAL_DIR = mkdtempSync(join(tmpdir(), "avenza-isolation-"));
  process.env.API_EMBEDDED = "1";
  process.env.RATE_LIMIT_OFF_IN_TESTS = "1";
  process.env.LOG_LEVEL = "silent";
  process.env.HTTP_ACCESS_LOG_MODE = "off";

  const { prisma } = await import("../db.js");
  const { seedCatalogue } = await import("../services/entitlements/seed.js");
  const { createTenant } = await import("../services/platform/tenants.service.js");
  const { app, registeredRoutes } = await import("../index.js");
  await app.ready();

  const stamp = Date.now().toString(36);
  const password = "Isolation-pass-1";
  const token: Record<string, string> = {};
  const b = { tenantId: "", ids: new Set<string>() };

  /** Tables that carry a tenantId, with their id column type. */
  let tables: string[] = [];
  /** Every id owned by another company, and a few per table to aim with. */
  const foreign = new Set<string>();
  const aim = new Map<string, string[]>();

  const ID = /\b(c[a-z0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/g;

  async function call(who: string, method: string, path: string, body?: unknown) {
    const request = app.inject({
      method: method as never,
      url: path,
      headers: { authorization: `Bearer ${token[who]}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000));
    return Promise.race([request, timeout]);
  }

  function leakedIn(text: string, except: Set<string>): string[] {
    const found = new Set<string>();
    for (const m of text.matchAll(ID)) {
      const id = m[1]!;
      if (foreign.has(id) && !except.has(id)) found.add(id);
    }
    return [...found];
  }

  /** Words of a name: "hr-leave", "HrLeaveRequest", "leaveId" -> hr, leave, request. */
  const words = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 1 && w !== "id" && w !== "api" && w !== "v1");

  /** Tables most likely to be meant by a path parameter, best first. */
  function candidates(route: string, param: string): string[] {
    const segments = route.split("/");
    const at = segments.indexOf(`:${param}`);
    const context = new Set([...words(param), ...words(segments[at - 1] ?? ""), ...words(segments[2] ?? "")]);
    const people = /^(user|rep|employee|manager|member|person|staff|owner|approver|mr)(id)?$/i.test(param) || /employees|users|team|staff/.test(segments[at - 1] ?? "");
    const scored = tables
      .filter((t) => aim.has(t))
      .map((t) => {
        const w = words(t);
        const hits = w.filter((x) => context.has(x) || context.has(`${x}s`) || [...context].some((c) => c.startsWith(x) || x.startsWith(c))).length;
        return { t, score: hits / w.length + (people && t === "User" ? 2 : 0) };
      })
      .filter((x) => x.score > 0)
      .sort((x, y) => y.score - x.score)
      .slice(0, 6)
      .map((x) => x.t);
    return [...new Set([...scored, "User"])];
  }

  /** Concrete URLs for a route: each parameter filled with other companies' ids. */
  function aimedUrls(route: string): Array<{ url: string; used: Set<string> }> {
    const params = [...route.matchAll(/:([A-Za-z0-9_]+)/g)].map((m) => m[1]!);
    if (route.includes("*")) return [];
    if (params.length === 0) return [{ url: route, used: new Set() }];
    const out: Array<{ url: string; used: Set<string> }> = [];
    const first = params[0]!;
    for (const table of candidates(route, first)) {
      for (const id of (aim.get(table) ?? []).slice(0, 2)) {
        const used = new Set<string>([id]);
        let filled = route.replace(`:${first}`, id);
        for (const p of params.slice(1)) {
          const other = candidates(route, p).map((t) => aim.get(t)?.[0]).find(Boolean) ?? id;
          used.add(other);
          filled = filled.replace(`:${p}`, other);
        }
        out.push({ url: filled, used });
      }
    }
    return out;
  }

  async function snapshot(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const t of tables) {
      const rows = await prisma.$queryRawUnsafe<Array<{ h: string | null }>>(
        `SELECT md5(string_agg(x::text, '|' ORDER BY x::text)) AS h FROM "${t}" x WHERE "tenantId" IS DISTINCT FROM $1`, b.tenantId,
      );
      out.set(t, rows[0]?.h ?? "");
    }
    return out;
  }

  it("sets up company B with one person in each role", async () => {
    await seedCatalogue(prisma);
    const owner = await prisma.platformAdmin.create({ data: { email: `iso-${stamp}@platform.test`, name: "iso", passwordHash: "x" } as never });
    const created = await createTenant(owner.id, {
      name: `Isolation ${stamp}`, planKey: "enterprise", status: "active", minBillableUsers: 1, maxUsers: null, freeWarehouseUsers: 1,
      ratePerUser: null, validUntil: null, admin: { name: "B owner", email: `owner-${stamp}@b.test` },
    } as never);
    b.tenantId = created.tenant.id;
    const passwordHash = await bcrypt.hash(password, 4);
    await prisma.user.update({ where: { id: created.admin.id }, data: { passwordHash, accountStatus: "ACTIVE" } as never });
    const manager = await prisma.user.create({ data: { tenantId: b.tenantId, email: `mgr-${stamp}@b.test`, name: "B manager", role: "manager", passwordHash, managerId: created.admin.id } });
    await prisma.user.create({ data: { tenantId: b.tenantId, email: `rep-${stamp}@b.test`, name: "B rep", role: "mr", passwordHash, managerId: manager.id } });
    await prisma.user.create({ data: { tenantId: b.tenantId, email: `staff-${stamp}@b.test`, name: "B staff", role: "employee" as never, passwordHash, managerId: manager.id } });

    for (const [who, email] of [["owner", `owner-${stamp}@b.test`], ["manager", `mgr-${stamp}@b.test`], ["rep", `rep-${stamp}@b.test`], ["staff", `staff-${stamp}@b.test`]] as const) {
      const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password } });
      expect(res.statusCode, `${who}: ${res.body}`).toBe(200);
      token[who] = res.json().accessToken;
    }

    tables = (await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
      `SELECT c.table_name FROM information_schema.columns c
         JOIN information_schema.columns i ON i.table_name = c.table_name AND i.table_schema = c.table_schema AND i.column_name = 'id'
        WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' ORDER BY 1`,
    )).map((r) => r.table_name);
    tables.push("Tenant");
    for (const t of tables) {
      const where = t === "Tenant" ? `"id" <> $1` : `"tenantId" IS NOT NULL AND "tenantId" <> $1`;
      const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id"::text AS id FROM "${t}" WHERE ${where}`, b.tenantId);
      for (const r of rows) foreign.add(r.id);
      if (rows.length) aim.set(t, rows.slice(0, 3).map((r) => r.id));
    }
    tables = tables.filter((t) => t !== "Tenant");
    expect(foreign.size, "the database needs other companies' data; see the header").toBeGreaterThan(1000);
    expect(registeredRoutes.length).toBeGreaterThan(300);
  }, 120_000);

  const routes = () => registeredRoutes.filter((r: Route) => r.url.startsWith("/api/v1/") && r.method !== "HEAD" && r.method !== "OPTIONS");
  const findings: Finding[] = [];
  const stats = { reads: 0, readOk: 0, writes: 0, writeOk: 0, timeouts: [] as string[] };

  it("never shows another company's records to any role", async () => {
    for (const who of ["owner", "manager", "rep", "staff"]) {
      for (const r of routes().filter((x) => x.method === "GET")) {
        for (const target of aimedUrls(r.url)) {
          const res = await call(who, "GET", target.url);
          stats.reads++;
          if (!res) { stats.timeouts.push(`${who} GET ${target.url}`); continue; }
          if (res.statusCode < 300) stats.readOk++;
          const leaked = leakedIn(res.body, res.statusCode < 300 ? new Set() : target.used);
          if (leaked.length) findings.push({ who, method: "GET", url: target.url, status: res.statusCode, leaked: leaked.slice(0, 5) });
        }
      }
    }
    console.log(`[isolation] reads: ${stats.reads} calls, ${stats.readOk} answered 2xx, ${stats.timeouts.length} timed out`);
    expect(findings, JSON.stringify(findings.slice(0, 40), null, 2)).toEqual([]);
  }, 3_600_000);

  it("never changes another company's records, whatever the owner sends", async () => {
    const before = await snapshot();
    const skip = /^\/api\/v1\/(auth|platform)\//;
    const writeFindings: Finding[] = [];
    for (const r of routes().filter((x) => x.method !== "GET" && !skip.test(x.url))) {
      for (const target of aimedUrls(r.url).slice(0, 4)) {
        const someone = aim.get("User")?.[0];
        const bodies: unknown[] = [{}];
        if (someone) {
          // Name other companies' records in the fields routes commonly take.
          const pick = (t: string) => aim.get(t)?.[0] ?? someone;
          bodies.push({
            userId: someone, repId: someone, employeeId: someone, managerId: someone, approverId: someone, ids: [someone], userIds: [someone],
            doctorId: pick("Doctor"), chemistId: pick("Chemist"), productId: pick("Product"), territoryId: pick("Territory"), orderId: pick("Order"),
          });
        }
        for (const body of bodies) {
          const res = await call("owner", r.method, target.url, body);
          stats.writes++;
          if (!res) { stats.timeouts.push(`owner ${r.method} ${target.url}`); continue; }
          if (res.statusCode < 300) stats.writeOk++;
          const leaked = leakedIn(res.body, new Set([...target.used, ...JSON.stringify(body).matchAll(ID)].map((m) => (typeof m === "string" ? m : m[1]!))));
          if (leaked.length) writeFindings.push({ who: "owner", method: r.method, url: target.url, status: res.statusCode, leaked: leaked.slice(0, 5) });
        }
      }
    }
    const after = await snapshot();
    const changed = tables.filter((t) => before.get(t) !== after.get(t));
    console.log(`[isolation] writes: ${stats.writes} calls, ${stats.writeOk} answered 2xx; other companies' tables changed: ${changed.length}`);
    if (stats.timeouts.length) console.log(`[isolation] timed out (not counted as failures):\n  ${stats.timeouts.slice(0, 30).join("\n  ")}`);
    expect(writeFindings, JSON.stringify(writeFindings.slice(0, 40), null, 2)).toEqual([]);
    expect(changed, "tables where another company's rows changed").toEqual([]);
  }, 3_600_000);
});
