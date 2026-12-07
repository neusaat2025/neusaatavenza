"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs } from "@/components/ui/Tabs";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { TenantPlanTab } from "@/components/platform/TenantPlanTab";
import { TenantFeaturesTab } from "@/components/platform/TenantFeaturesTab";
import { TenantActionsTab } from "@/components/platform/TenantActionsTab";
import { AuditList } from "@/components/platform/AuditList";
import { OpenAsSupportButton } from "@/components/platform/OpenAsSupportButton";
import { STATUS_TONE, fmtDate, platformApi, rupees, type TenantDetail } from "@/lib/platform";
import { daysLeftText } from "@/lib/renewal";

/** Renewal reminder stages (API services/platform/renewal.ts). */
const STAGE_LABEL: Record<string, string> = {
  "30": "30 days before", "14": "14 days before", "7": "7 days before", "3": "3 days before", "1": "1 day before",
  "0": "On the last day", expired: "After it ended", expired_week: "A week after it ended",
};

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "plan", label: "Plan and seats" },
  { id: "features", label: "Features" },
  { id: "actions", label: "Actions" },
];

export default function TenantDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [tab, setTab] = useState("overview");
  const q = useQuery({ queryKey: ["platform", "tenant", id], queryFn: () => platformApi<TenantDetail>(`/tenants/${id}`) });

  if (q.isError) {
    return (
      <div className="space-y-4">
        <Link href="/platform/tenants" className="inline-flex items-center gap-1 text-sm hover:underline"><ArrowLeft size={14} aria-hidden /> Organisations</Link>
        <div role="alert" className="pr-alert pr-alert-danger text-sm">Could not load this organisation. <button className="underline" onClick={() => q.refetch()}>Retry</button></div>
      </div>
    );
  }
  if (!q.data) return <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>;

  const d = q.data;
  const t = d.tenant;
  return (
    <div className="space-y-6">
      <Link href="/platform/tenants" className="inline-flex items-center gap-1 text-sm hover:underline"><ArrowLeft size={14} aria-hidden /> Organisations</Link>
      <PageHeader
        eyebrow={t.slug}
        title={t.name}
        description={`${t.plan?.name ?? "No plan (unrestricted)"} · created ${fmtDate(t.createdAt)}`}
        actions={<span className="inline-flex items-center gap-3"><OpenAsSupportButton tenantId={t.id} /><Badge tone={STATUS_TONE[t.status]} withIcon>{t.status}</Badge></span>}
      />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Organisation sections" />

      <div role="tabpanel" aria-label={TABS.find((x) => x.id === tab)?.label}>
        {tab === "overview" && <Overview d={d} />}
        {tab === "plan" && <TenantPlanTab key={t.entitlementRevision} detail={d} />}
        {tab === "features" && <TenantFeaturesTab tenantId={t.id} tenantName={t.name} />}
        {tab === "actions" && <TenantActionsTab detail={d} />}
      </div>
    </div>
  );
}

function Overview({ d }: { d: TenantDetail }) {
  const { tenant: t, usage, estimate } = d;
  const tiles = [
    { label: "Active users", value: `${usage.activeUsers}${t.maxUsers !== null ? ` of ${t.maxUsers}` : ""}` },
    { label: "Doctors", value: String(usage.doctors) },
    { label: "Visits, last 30 days", value: String(usage.visits30d) },
    { label: "Orders, last 30 days", value: String(usage.orders30d) },
  ];
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map((x) => (
          <Card key={x.label} className="p-4">
            <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{x.label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{x.value}</div>
          </Card>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="space-y-2 p-5">
          <h3 className="text-sm font-semibold">Subscription</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt style={{ color: "var(--pr-text-secondary)" }}>Plan</dt><dd>{t.plan?.name ?? "None (all features on)"}</dd>
            <dt style={{ color: "var(--pr-text-secondary)" }}>Paid until</dt>
            <dd>
              {fmtDate(t.validUntil)}
              {t.daysLeft !== null && t.status !== "suspended" && <span className="ml-2 text-xs" style={{ color: t.daysLeft < 0 ? "var(--pr-danger)" : t.daysLeft <= 7 ? "var(--pr-warning-500)" : "var(--pr-text-secondary)" }}>{daysLeftText(t.daysLeft)}</span>}
            </dd>
            <dt style={{ color: "var(--pr-text-secondary)" }}>Renewal reminders</dt>
            <dd>
              {d.renewalNotices.length === 0 ? "None sent yet" : (
                <ul className="space-y-0.5">
                  {d.renewalNotices.slice(0, 4).map((n) => (
                    <li key={`${n.validUntil}-${n.stage}`}>
                      {STAGE_LABEL[n.stage] ?? n.stage}, sent {fmtDate(n.createdAt)}
                      <span style={{ color: "var(--pr-text-secondary)" }}> · {n.emailed} email{n.emailed === 1 ? "" : "s"}, {n.notified} in the app</span>
                    </li>
                  ))}
                </ul>
              )}
            </dd>
            <dt style={{ color: "var(--pr-text-secondary)" }}>Minimum billable</dt><dd>{t.minBillableUsers}</dd>
            <dt style={{ color: "var(--pr-text-secondary)" }}>Maximum users</dt><dd>{t.maxUsers ?? "No limit"}</dd>
            <dt style={{ color: "var(--pr-text-secondary)" }}>Wage workers</dt><dd>{usage.wageWorkers} of {t.maxWageWorkers} allowed (not billed as users)</dd>
            <dt style={{ color: "var(--pr-text-secondary)" }}>Rate per user</dt><dd>{rupees(estimate.rate)}{t.ratePerUser === null ? " (plan price)" : ""}</dd>
            <dt style={{ color: "var(--pr-text-secondary)" }}>This month</dt><dd className="font-medium">{rupees(estimate.total)} incl. GST ({estimate.billableUsers} billable)</dd>
            <dt style={{ color: "var(--pr-text-secondary)" }}>Billing contact</dt><dd>{t.billingContact ?? "—"}</dd>
            <dt style={{ color: "var(--pr-text-secondary)" }}>GSTIN</dt><dd>{t.gstin ?? "—"}</dd>
          </dl>
        </Card>
        <Card className="space-y-2 p-5">
          <h3 className="text-sm font-semibold">Admins</h3>
          <ul className="space-y-2 text-sm">
            {d.admins.map((a) => (
              <li key={a.id} className="flex justify-between gap-3"><span>{a.name}<span className="block text-xs" style={{ color: "var(--pr-text-secondary)" }}>{a.email}</span></span><Badge>{a.role.replace("_", " ")}</Badge></li>
            ))}
            {d.admins.length === 0 && <li style={{ color: "var(--pr-text-secondary)" }}>No active admins.</li>}
          </ul>
        </Card>
      </div>

      <section aria-label="Recent changes" className="space-y-3">
        <h3 className="text-sm font-semibold">Recent changes</h3>
        <AuditList rows={d.recentAudit} showTenant={false} />
      </section>
    </div>
  );
}
