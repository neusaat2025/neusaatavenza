import Link from "next/link";
import { fmtDateTime, type AuditRow } from "@/lib/platform";

const LABEL: Record<string, string> = {
  tenant_created: "Organisation created",
  tenant_updated: "Organisation updated",
  tenant_suspend: "Suspended",
  tenant_reactivate: "Reactivated",
  tenant_extend: "Validity extended",
  feature_changed: "Feature changed",
  features_reset: "Features reset to plan",
  features_copied: "Features copied",
  plan_created: "Plan created",
  plan_updated: "Plan updated",
  plan_features_changed: "Plan features changed",
  admin_created: "Platform admin added",
  admin_updated: "Platform admin changed",
  invite_resent: "Invitation resent",
  feature_request: "Feature request",
  "support_session.start": "Opened as Neusaat Support",
  "support_session.request": "Change as Neusaat Support",
  "demo.reset": "Demo company rebuilt",
};

/** Short, human summary of what changed, built from the stored before/after. */
export function auditSummary(r: Pick<AuditRow, "action" | "after" | "entityId" | "reason">): string {
  const after = (r.after ?? {}) as Record<string, unknown>;
  if (r.action === "support_session.start") return `One hour, until ${typeof after.expiresAt === "string" ? fmtDateTime(after.expiresAt) : "?"}`;
  if (r.action === "support_session.request") return `${after.method ?? ""} ${after.path ?? ""} → ${after.status ?? ""}`;
  if (r.action === "feature_request") return String(after.message ?? "");
  if (r.action === "feature_changed") {
    const state = (after.state as string | undefined) ?? (after.follows ? "follows plan" : "");
    return `${r.entityId ?? ""} → ${state}${r.reason ? ` (${r.reason})` : ""}`;
  }
  if (r.action === "plan_features_changed") {
    const added = (after.added as string[] | undefined)?.length ?? 0;
    const removed = (after.removed as string[] | undefined)?.length ?? 0;
    return `${added} added, ${removed} removed`;
  }
  if (r.action === "tenant_created") return `${after.name ?? ""} on ${after.plan ?? ""}`;
  return r.reason ?? "";
}

export function AuditList({ rows, showTenant = true }: { rows: AuditRow[]; showTenant?: boolean }) {
  if (rows.length === 0) return <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Nothing yet.</p>;
  return (
    <div className="pr-panel overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
            <th className="px-4 py-3">When</th><th className="px-4 py-3">What</th>{showTenant && <th className="px-4 py-3">Organisation</th>}<th className="px-4 py-3">By</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b align-top last:border-0" style={{ borderColor: "var(--pr-border)" }}>
              <td className="whitespace-nowrap px-4 py-3">{fmtDateTime(r.createdAt)}</td>
              <td className="px-4 py-3"><div className="font-medium">{LABEL[r.action] ?? r.action}</div><div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{auditSummary(r)}</div></td>
              {showTenant && <td className="px-4 py-3">{r.tenantId ? <Link className="hover:underline" href={`/platform/tenants/${r.tenantId}`}>{r.tenantName ?? r.tenantId}</Link> : "—"}</td>}
              <td className="px-4 py-3">{r.admin?.name ?? (r.action === "feature_request" ? "Customer admin" : "—")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
