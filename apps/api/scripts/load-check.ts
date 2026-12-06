/**
 * Load check: builds one large synthetic company in a SCRATCH database and
 * times the queries that grow with company size: the leave approver lookup
 * and the leave screens built on it, and the field and HR reports.
 *
 *   LOAD_CHECK_DATABASE_URL=postgresql://.../scratch npx tsx scripts/load-check.ts [reps=1250]
 *
 * It writes a new company each run and never deletes anything, so it refuses
 * a database whose name does not look disposable (scratch, load, test, s5).
 * Run it twice to see the effect of other companies' data (indexes must keep
 * each company's queries independent of the others).
 */
import bcrypt from "bcryptjs";

const url = process.env.LOAD_CHECK_DATABASE_URL;
if (!url || !/\/[^/?]*(scratch|load|test|_s5)[^/?]*(\?|$)/i.test(url)) {
  console.error("Set LOAD_CHECK_DATABASE_URL to a disposable database (its name must contain scratch, load, test or _s5).");
  process.exit(1);
}
process.env.DATABASE_URL = url;
process.env.REDIS_URL ??= "redis://127.0.0.1:1";
process.env.LOG_LEVEL ??= "silent";

const REPS = Number(process.argv[2] ?? 1250);
const VISITS_PER_REP = 80;
const LEAVES_PER_PERSON = 12;

const { prisma } = await import("../src/db.js");
const { approverLookup, myApprovals, listRequests, teamCalendar } = await import("../src/services/hr/leave.service.js");
const { registerAllReports } = await import("../src/reports/definitions/index.js");
const { getReport } = await import("../src/reports/registry.js");
const { runReport } = await import("../src/reports/runner.js");
const { hrReportCatalogue, runHrReport } = await import("../src/services/hr/hr-reports.service.js");
registerAllReports();

const stamp = Date.now().toString(36);
const id = (kind: string, i: number) => `load${stamp}${kind}${i}`;
const chunks = <T,>(rows: T[], n = 5000) => Array.from({ length: Math.ceil(rows.length / n) }, (_, i) => rows.slice(i * n, i * n + n));

async function timed<T>(label: string, fn: () => Promise<T>, size?: (r: T) => number) {
  const runs: number[] = [];
  let result!: T;
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    result = await fn();
    runs.push(performance.now() - t);
  }
  const best = Math.min(...runs);
  console.log(`${label.padEnd(58)} ${best.toFixed(0).padStart(6)} ms (cold ${runs[0]!.toFixed(0)})${size ? `  rows ${size(result)}` : ""}`);
  return { label, best, cold: runs[0]! };
}

// ------------------------------------------------------------------ build
const t0 = performance.now();
const plan = await prisma.plan.findUniqueOrThrow({ where: { key: "enterprise" } });
const tenant = await prisma.tenant.create({ data: { name: `Load ${stamp}`, slug: `load-${stamp}`, planId: plan.id, settings: { codePrefix: "LD" } } });
const tenantId = tenant.id;
const passwordHash = await bcrypt.hash("Load-pass-1", 4);

// admin → MD → 5 zones → 25 regions → 125 areas → REPS reps; plus office staff under the admin.
type U = { id: string; managerId: string | null; role: "admin" | "manager" | "mr" | "employee"; name: string };
const users: U[] = [{ id: id("adm", 0), managerId: null, role: "admin", name: "Admin" }, { id: id("md", 0), managerId: id("adm", 0), role: "manager", name: "MD" }];
const level = (kind: string, n: number, parents: string[]) => {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const uid = id(kind, i);
    users.push({ id: uid, managerId: parents[i % parents.length]!, role: "manager", name: `${kind} ${i}` });
    out.push(uid);
  }
  return out;
};
const zones = level("zm", 5, [id("md", 0)]);
const regions = level("rm", 25, zones);
const areas = level("am", 125, regions);
const reps: string[] = [];
for (let i = 0; i < REPS; i++) { const uid = id("mr", i); users.push({ id: uid, managerId: areas[i % areas.length]!, role: "mr", name: `Rep ${i}` }); reps.push(uid); }
for (let i = 0; i < Math.round(REPS / 10); i++) users.push({ id: id("emp", i), managerId: id("adm", 0), role: "employee", name: `Staff ${i}` });

for (const part of chunks(users)) {
  await prisma.user.createMany({ data: part.map((u) => ({ id: u.id, tenantId, email: `${u.id}@load.test`, name: u.name, role: u.role, managerId: u.managerId, passwordHash })) });
}

const doctors = Array.from({ length: REPS * 16 }, (_, i) => ({ id: id("dr", i), tenantId, name: `Dr ${i}` }));
for (const part of chunks(doctors)) await prisma.doctor.createMany({ data: part });

const now = new Date();
const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const visits = [];
for (let r = 0; r < reps.length; r++) {
  for (let v = 0; v < VISITS_PER_REP; v++) {
    const at = new Date(monthStart.getTime() + ((v % 25) * 24 + 9 + (v % 8)) * 3600_000);
    visits.push({ id: id(`v${r}x`, v), tenantId, repId: reps[r]!, doctorId: doctors[(r * 16 + (v % 16))]!.id, scheduledAt: at, status: "completed" as never, completedAt: new Date(at.getTime() + 900_000) });
  }
}
for (const part of chunks(visits)) await prisma.visit.createMany({ data: part as never });

const leaves = [];
const people = users.filter((u) => u.role !== "admin");
for (let p = 0; p < people.length; p++) {
  for (let l = 0; l < LEAVES_PER_PERSON; l++) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), l, 3 + (p % 20)));
    leaves.push({
      id: id(`l${p}x`, l), tenantId, userId: people[p]!.id, leaveType: "CL" as never, startDate: start, endDate: start, days: 1, reason: "Load check",
      status: (l === LEAVES_PER_PERSON - 1 && p % 4 === 0 ? "pending" : "approved") as never, updatedAt: now,
    });
  }
}
for (const part of chunks(leaves)) await prisma.hrLeaveRequest.createMany({ data: part });
console.log(`Built ${users.length} people, ${doctors.length} doctors, ${visits.length} visits, ${leaves.length} leave requests in ${((performance.now() - t0) / 1000).toFixed(1)} s\n`);

// ------------------------------------------------------------------ measure
const admin = { sub: id("adm", 0), tenantId, role: "admin" as const };
const md = { sub: id("md", 0), tenantId, role: "manager" as const };
const area = { sub: areas[0]!, tenantId, role: "manager" as const };
const results = [];

results.push(await timed("leave: approverLookup (whole company)", () => approverLookup(prisma, tenantId), () => users.length));
results.push(await timed("leave: my approvals (area manager)", () => myApprovals(area as never), (r) => r.length));
results.push(await timed("leave: my approvals (MD)", () => myApprovals(md as never), (r) => r.length));
results.push(await timed("leave: all requests, waiting, page 1 (admin)", () => listRequests(tenantId, { page: 1, pageSize: 50, status: "pending" } as never), (r) => r.items.length));
results.push(await timed("leave: all requests, page 1 (admin)", () => listRequests(tenantId, { page: 1, pageSize: 50 } as never), (r) => r.items.length));
const year = now.getUTCFullYear();
results.push(await timed("leave: team calendar, whole tree, one year (MD)", () => teamCalendar(md as never, { from: `${year}-01-01`, to: `${year}-12-31` } as never), (r) => r.length));

const from = monthStart;
const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
for (const reportId of ["visit_register", "coverage_analysis", "field_working_days", "rep_performance", "call_frequency_compliance", "missed_call_report"]) {
  const def = getReport(reportId);
  if (!def) { console.log(`(no report ${reportId})`); continue; }
  for (const [who, actor] of [["admin", admin], ["MD", md]] as const) {
    try {
      results.push(await timed(`report ${reportId} (${who})`, () => runReport(actor as never, def, { from, to } as never), (r) => r.length));
    } catch (err) {
      console.log(`report ${reportId} (${who}) failed: ${(err as Error).message}`);
    }
  }
}
for (const r of await hrReportCatalogue(admin as never, "write")) {
  try {
    results.push(await timed(`hr report ${r.id} (admin)`, () => runHrReport(admin as never, "write", r.id, {} as never), (x) => (x as { rows?: unknown[] }).rows?.length ?? 0));
  } catch (err) {
    console.log(`hr report ${r.id} failed: ${(err as Error).message}`);
  }
}

const slow = results.filter((r) => r.best > 2000);
console.log(`\n${results.length} checks; ${slow.length} slower than 2 s${slow.length ? `: ${slow.map((s) => s.label).join(", ")}` : ""}`);
await prisma.$disconnect();
process.exit(0);
