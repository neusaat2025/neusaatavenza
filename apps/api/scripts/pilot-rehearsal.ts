/**
 * Pilot rehearsal: the operator's whole customer lifecycle, through the real
 * platform API, on a running install (the local demo, or the new server before
 * the pilot company is invited).
 *
 *   setup:    one company per plan, created from the console API; each first
 *             admin accepts the invite and sets a password. With
 *             REHEARSAL_DATABASE_URL, a manager, a rep (reporting to the
 *             manager) and an office employee are added to each as well.
 *   teardown: for each company: suspend, export (the ZIP is checked), delete.
 *
 *   API_URL=https://api.example.com PLATFORM_EMAIL=... PLATFORM_PASSWORD=... \
 *     npx tsx scripts/pilot-rehearsal.ts setup  <accounts.json>
 *   ... npx tsx scripts/pilot-rehearsal.ts teardown <accounts.json>
 *
 * accounts.json holds the passwords it set; keep it out of the repository and
 * delete it after teardown. The web walk-through (apps/web/e2e/pilot-walkthrough.spec.ts)
 * reads it.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";

const [mode, file] = process.argv.slice(2);
const API = (process.env.API_URL ?? "").replace(/\/$/, "");
if (!["setup", "teardown"].includes(mode ?? "") || !file || !API || !process.env.PLATFORM_EMAIL || !process.env.PLATFORM_PASSWORD) {
  console.error("Usage: API_URL=... PLATFORM_EMAIL=... PLATFORM_PASSWORD=... npx tsx scripts/pilot-rehearsal.ts setup|teardown <accounts.json>");
  process.exit(1);
}

export interface RehearsalAccount { role: "admin" | "manager" | "mr" | "employee"; email: string; password: string }
export interface RehearsalCompany { plan: string; id: string; slug: string; name: string; accounts: RehearsalAccount[] }

async function call<T>(method: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<{ status: number; data: T; raw: Response }> {
  const res = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: { ...(opts.body !== undefined ? { "content-type": "application/json" } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const type = res.headers.get("content-type") ?? "";
  const data = (type.includes("json") ? await res.json() : null) as T;
  return { status: res.status, data, raw: res };
}

function must(ok: boolean, what: string, detail?: unknown) {
  if (!ok) throw new Error(`${what}${detail ? `: ${JSON.stringify(detail).slice(0, 400)}` : ""}`);
}

async function platformToken() {
  const r = await call<{ accessToken: string }>("POST", "/platform/auth/login", { body: { email: process.env.PLATFORM_EMAIL, password: process.env.PLATFORM_PASSWORD } });
  must(r.status === 200, "platform sign-in", r.data);
  return r.data.accessToken;
}

const password = () => `Rh-${randomBytes(9).toString("base64url")}9`;

async function setup() {
  const pf = await platformToken();
  const stamp = Date.now().toString(36).slice(-5);
  const companies: RehearsalCompany[] = [];
  for (const plan of ["core", "pro", "workforce", "enterprise"]) {
    const name = `Rehearsal ${plan} ${stamp}`;
    const adminEmail = `rh-${plan}-${stamp}-admin@rehearsal.test`;
    const created = await call<{ tenant: { id: string; slug: string }; inviteLink: string }>("POST", "/platform/tenants", {
      token: pf,
      body: { name, planKey: plan, status: "active", minBillableUsers: 1, maxUsers: 20, freeWarehouseUsers: 1, maxWageWorkers: 5, ratePerUser: null, validUntil: null, admin: { name: `${plan} Admin`, email: adminEmail } },
    });
    must(created.status === 201, `create ${plan} company`, created.data);
    // The invite link the operator would send; the admin chooses a password with it.
    const token = new URL(created.data.inviteLink).searchParams.get("token");
    const adminPassword = password();
    const accepted = await call("POST", "/auth/reset-password", { body: { token, password: adminPassword } });
    must(accepted.status === 200, `${plan} admin accepts the invite`, accepted.data);
    companies.push({ plan, id: created.data.tenant.id, slug: created.data.tenant.slug, name, accounts: [{ role: "admin", email: adminEmail, password: adminPassword }] });
    console.log(`created ${name} (${created.data.tenant.slug})`);
  }

  if (process.env.REHEARSAL_DATABASE_URL) {
    process.env.DATABASE_URL = process.env.REHEARSAL_DATABASE_URL;
    const { prisma } = await import("../src/db.js");
    for (const c of companies) {
      const make = async (role: RehearsalAccount["role"], managerId: string | null) => {
        const email = `rh-${c.plan}-${c.slug.slice(-5)}-${role}@rehearsal.test`;
        const pw = password();
        const u = await prisma.user.create({ data: { tenantId: c.id, email, name: `${c.plan} ${role}`, role, managerId, passwordHash: await bcrypt.hash(pw, 10) } });
        c.accounts.push({ role, email, password: pw });
        return u.id;
      };
      const manager = await make("manager", null);
      await make("mr", manager);
      await make("employee", null);
    }
    await prisma.$disconnect();
  }
  writeFileSync(file!, JSON.stringify({ api: API, companies }, null, 2));
  console.log(`accounts written to ${file}`);
}

async function teardown() {
  const pf = await platformToken();
  const { companies } = JSON.parse(readFileSync(file!, "utf8")) as { companies: RehearsalCompany[] };
  const { readZip } = await import("../src/lib/zip-read.js");
  for (const c of companies) {
    const suspended = await call("POST", `/platform/tenants/${c.id}/suspend`, { token: pf, body: { reason: "Rehearsal finished" } });
    must(suspended.status === 200, `suspend ${c.name}`, suspended.data);
    const signIn = await call("POST", "/auth/login", { body: { email: c.accounts[0]!.email, password: c.accounts[0]!.password } });
    must(signIn.status !== 200, `${c.name} admin is refused once suspended`, signIn.status);

    const exported = await fetch(`${API}/api/v1/platform/tenants/${c.id}/export`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${pf}` }, body: JSON.stringify({ reason: "Rehearsal export" }),
    });
    must(exported.status === 200, `export ${c.name}`, exported.status);
    const files = readZip(Buffer.from(await exported.arrayBuffer()));
    const manifest = JSON.parse(files.get("manifest.json")!.toString()) as { tables: Array<{ table: string; rows: number }> };
    const users = manifest.tables.find((t) => t.table === "User")?.rows ?? 0;
    must(users === c.accounts.length, `${c.name} export holds its ${c.accounts.length} people`, users);

    const deleted = await call<{ leftovers: string[] }>("DELETE", `/platform/tenants/${c.id}`, { token: pf, body: { confirm: c.slug, reason: "Rehearsal finished" } });
    must(deleted.status === 200, `delete ${c.name}`, deleted.data);
    console.log(`${c.name}: suspended, exported (${files.size} files, ${users} people), deleted${deleted.data.leftovers.length ? `; leftovers ${deleted.data.leftovers.join(", ")}` : ""}`);
  }
}

await (mode === "setup" ? setup() : teardown());
process.exit(0);
