/**
 * Move recent field days onto travel policy v2 and recompute their distance.
 *
 * v1 dropped real distance after every pause (see `TRAVEL_POLICY_V1`). New days
 * are stamped v2 automatically; this brings recent days across too — but never
 * a day payroll has already included, paid or settled outside payroll. Those
 * keep the figure that was paid.
 *
 *   npm run data:recompute-travel                 # dry run, last 14 days
 *   npm run data:recompute-travel -- --days=7
 *   npm run data:recompute-travel -- --tenant=<tenantId>
 *   npm run data:recompute-travel -- --apply      # write
 *
 * Dry run changes nothing and makes no routing calls; its "after" figure uses
 * straight lines across gaps, so the applied (road) figure can only be higher.
 * After --apply, the next workday refresh sends payroll a new revision for each
 * changed day, through the normal outbox.
 */
import { prisma } from "../src/db.js";
import { bridgeGaps, recalculateTravel } from "../src/services/payroll/field-evidence.js";
import {
  snapshottedTravelPolicy, TRAVEL_POLICY_V2, verifyTravel, type TravelGap,
} from "../src/services/payroll/verified-travel.js";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const days = Number(args.find((a) => a.startsWith("--days="))?.split("=")[1] ?? 14);
const tenantFilter = args.find((a) => a.startsWith("--tenant="))?.split("=")[1];
/** Payroll states after which a day's figure must not change. */
const SETTLED = new Set(["included", "paid", "external_settled"]);

async function settledWorkdays(tenantId: string, repId: string, workDate: Date) {
  const rep = await prisma.user.findFirst({ where: { id: repId, tenantId }, select: { hrmsEmployeeId: true } });
  if (!rep?.hrmsEmployeeId) return false;
  const rows = await prisma.payrollOutbox.findMany({
    // scope-ok: tenantId is the session's own tenant, checked by the caller.
    where: { tenantId, sourceType: "workday", sourceId: `${rep.hrmsEmployeeId}:${workDate.toISOString().slice(0, 10)}` },
    select: { financialState: true },
  });
  return rows.some((row) => SETTLED.has(String((row.financialState as { state?: string } | null)?.state ?? "")));
}

async function main() {
  if (!Number.isFinite(days) || days < 1 || days > 60) throw new Error("--days must be between 1 and 60");
  const since = new Date(Date.now() - days * 86_400_000);
  const sessions = await prisma.fieldDaySession.findMany({
    // scope-ok: an operator script across tenants; --tenant narrows it.
    where: { workDate: { gte: since }, ...(tenantFilter ? { tenantId: tenantFilter } : {}) },
    include: { segments: true },
    orderBy: { workDate: "asc" },
  });
  console.log(`${apply ? "APPLY" : "DRY RUN"} · ${sessions.length} field days since ${since.toISOString().slice(0, 10)}`);
  let changed = 0;
  for (const session of sessions) {
    // Archived (simplified) days have no raw points left to recompute.
    if (session.simplifiedTrack !== null) continue;
    const label = `${session.workDate.toISOString().slice(0, 10)} ${session.mrId} ${session.id}`;
    if (snapshottedTravelPolicy(session.trackingPolicy).version >= 2) { console.log(`  skip (already v2)   ${label}`); continue; }
    if (await settledWorkdays(session.tenantId, session.mrId, session.workDate)) {
      console.log(`  skip (paid/settled) ${label}`);
      continue;
    }
    const points = await prisma.fieldDayTrackingPoint.findMany({ where: { sessionId: session.id }, orderBy: { sequence: "asc" } });
    const after = verifyTravel(points, session.segments, TRAVEL_POLICY_V2);
    const gaps = ("gaps" in after ? after.gaps : []) as TravelGap[];
    const before = session.distanceKm ?? 0;
    console.log(`  ${before.toFixed(2)} km → ${(after.verifiedMetres / 1000).toFixed(2)} km`
      + ` (${gaps.length} gap${gaps.length === 1 ? "" : "s"})   ${label}`);
    if (!apply) continue;
    const policy = (session.trackingPolicy && typeof session.trackingPolicy === "object" ? session.trackingPolicy : {}) as Record<string, unknown>;
    await prisma.fieldDaySession.update({ where: { id: session.id }, data: { trackingPolicy: { ...policy, travel: TRAVEL_POLICY_V2 } } });
    await bridgeGaps(session.tenantId, session.id, gaps.filter((gap) => gap.creditedMetres > 0));
    const result = await recalculateTravel(session.tenantId, session.id);
    console.log(`      applied: ${((result?.verifiedMetres ?? 0) / 1000).toFixed(2)} km with road distance`);
    changed++;
  }
  console.log(apply ? `Updated ${changed} day(s).` : "Dry run only — rerun with --apply to write.");
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
