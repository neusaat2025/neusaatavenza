"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Boxes, ClipboardList, FileBarChart2, PackageCheck, RefreshCw, ShieldAlert, ShoppingCart, Truck, Warehouse } from "lucide-react";
import { api } from "@/lib/apiClient";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { usePermStore } from "@/stores/permStore";
import { useAuthStore } from "@/stores/authStore";

type Breakdown = Array<{ label: string; quantity: number; quantityUnit: string }>;
const breakdownText = (rows?: Breakdown) => rows ? rows.map(row => row.label).join(" · ") || "0 units" : "Unit breakdown unavailable";

type Pipeline = { key: string; label: string; count: number; href: string };
type WarehouseData = {
  generatedAt: string;
  cards: Pipeline[];
  recentMovements: Array<{ id: string; requestId: string; request: { reference: string }; state: string; quantity: number; createdAt: string }>;
  summary?: { usableBreakdown?: Breakdown; reservedBreakdown?: Breakdown; usableStock: number; reservedStock: number; lowStockProducts: number; expiringBatches: number; openExceptions: number; pendingFulfilment: number };
  attention?: Array<{ key: string; severity: "critical" | "warning" | "info"; title: string; detail: string; count: number; href: string; oldestAt: string | null }>;
  pipelines?: { stockRequests: Pipeline[]; orders: Pipeline[] };
  throughput?: Array<{ date: string; receiptCount?: number; allocationCount?: number; receiptBreakdown?: Breakdown; allocationBreakdown?: Breakdown; receipts: number; allocations: number; dispatches: number; deliveries: number }>;
  stockHealth?: { usableBreakdown?: Breakdown; reservedBreakdown?: Breakdown; heldBreakdown?: Breakdown; expiredBreakdown?: Breakdown; usable: number; reserved: number; held: number; expired: number };
  quickActions?: Array<{ key: string; label: string; description: string; href: string; icon: string }>;
  recentActivity?: Array<{ id: string; type: string; title: string; detail: string; occurredAt: string; href: string }>;
};

const iconFor = (key: string) => key === "receive" ? PackageCheck : key === "orders" ? ShoppingCart : key === "requests" ? ClipboardList : key === "reports" ? FileBarChart2 : Boxes;

export default function WarehousePage() {
  const can = usePermStore(s => s.can);
  const name = useAuthStore(s => s.user?.name ?? "Store team");
  const query = useQuery({ queryKey: ["warehouse-dashboard"], queryFn: () => api<WarehouseData>("/dashboard/warehouse"), enabled: can("warehouse"), refetchInterval: 60_000 });
  if (!can("warehouse")) return <EmptyState Icon={Warehouse} title="Warehouse access required" description="Your account is not part of the configured store workspace." />;
  const data = query.data;
  const summary = data?.summary;
  const greeting = new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 17 ? "Good afternoon" : "Good evening";
  return <main className="space-y-7">
    <PageHeader eyebrow="Warehouse · Operations" title={`${greeting}, ${name.split(" ")[0]}`} description="Priorities, stock health and fulfilment progress in one operational view." actions={<Button variant="secondary" onClick={() => void query.refetch()} disabled={query.isFetching}><RefreshCw size={15} className={query.isFetching ? "animate-spin" : ""} /> Refresh</Button>} />
    {query.isError && <div className="pr-alert pr-alert-warning" role="alert">Unable to refresh warehouse data. {data ? "Showing the last loaded view." : "Please retry."}</div>}
    {data && <p className="-mt-4 text-xs" style={{ color: "var(--pr-text-muted)" }}>Updated {new Date(data.generatedAt).toLocaleString("en-IN")}</p>}

    {!data && query.isLoading ? <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} />)}</div> : summary && <section aria-label="Warehouse summary" className="grid grid-cols-2 gap-4 xl:grid-cols-4">
      <Metric label="Usable stock" value={breakdownText(summary.usableBreakdown)} Icon={Boxes} tone="blue" detail={`${breakdownText(summary.reservedBreakdown)} reserved`} />
      <Metric label="Pending fulfilment" value={summary.pendingFulfilment} Icon={Truck} tone="violet" detail="Orders and stock requests" />
      <Metric label="Expiring in 30 days" value={summary.expiringBatches} Icon={AlertTriangle} tone="amber" detail={`${summary.lowStockProducts} low-stock products`} />
      <Metric label="Open exceptions" value={summary.openExceptions} Icon={ShieldAlert} tone="red" detail="Requires warehouse attention" />
    </section>}

    <section className="grid gap-5 xl:grid-cols-[1.2fr_.8fr]">
      <div className="pr-panel p-5"><div className="mb-4 flex items-center justify-between"><div><h2 className="text-lg font-semibold">Needs attention</h2><p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Highest-impact work appears first.</p></div>{(data?.attention?.length ?? 0) > 0 && <Badge tone="warning">{data!.attention!.length} queues</Badge>}</div>
        {!data && <SkeletonCard />}{data && !(data.attention?.length) ? <EmptyState Icon={PackageCheck} title="Warehouse is clear" description="There are no stock exceptions or overdue fulfilment queues." /> : <ul className="space-y-2">{data?.attention?.map(item => <li key={item.key}><Link href={item.href} className="flex items-center gap-3 rounded-xl border p-3 transition-colors hover:bg-[var(--pr-surface-tint)]" style={{ borderColor: "var(--pr-border)" }}><span className="h-9 w-1 shrink-0 rounded-full" style={{ background: item.severity === "critical" ? "var(--pr-danger-500)" : item.severity === "warning" ? "var(--pr-warning-500)" : "var(--pr-brand-500)" }} /><div className="min-w-0 flex-1"><p className="text-sm font-semibold">{item.title}</p><p className="truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>{item.detail}</p></div><ArrowRight size={16} style={{ color: "var(--pr-text-muted)" }} /></Link></li>)}</ul>}
      </div>
      <div className="pr-panel p-5"><h2 className="text-lg font-semibold">Quick actions</h2><p className="mb-4 text-xs" style={{ color: "var(--pr-text-muted)" }}>Common warehouse tasks.</p><div className="grid grid-cols-2 gap-3">{(data?.quickActions ?? []).map(action => { const Icon = iconFor(action.key); return <Link key={action.key} href={action.href} className="rounded-xl border p-4 transition-shadow hover:shadow-sm" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}><Icon size={20} style={{ color: "var(--pr-brand-600)" }} /><p className="mt-3 text-sm font-semibold">{action.label}</p><p className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>{action.description}</p></Link>; })}</div></div>
    </section>

    <section className="grid gap-5 xl:grid-cols-2"><PipelinePanel title="Stock-request pipeline" items={data?.pipelines?.stockRequests ?? []} /><PipelinePanel title="Primary-order pipeline" items={data?.pipelines?.orders ?? []} /></section>

    <section className="grid gap-5 xl:grid-cols-[1.25fr_.75fr]">
      <Throughput rows={data?.throughput ?? []} />
      <StockHealth health={data?.stockHealth} />
    </section>

    <section className="pr-panel overflow-hidden"><div className="border-b px-5 py-4" style={{ borderColor: "var(--pr-border)" }}><h2 className="text-lg font-semibold">Recent warehouse activity</h2><p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Receipts, reservations, dispatches and deliveries.</p></div>{!(data?.recentActivity?.length) ? <div className="p-6"><EmptyState Icon={ClipboardList} title="No movements yet" description="Warehouse activity will appear here as stock starts moving." /></div> : <div className="divide-y" style={{ borderColor: "var(--pr-border)" }}>{data.recentActivity.map(activity => <Link key={activity.id} href={activity.href} className="flex items-center gap-3 px-5 py-3 hover:bg-[var(--pr-surface-tint)]"><span className="rounded-lg p-2" style={{ background: "var(--pr-brand-subtle)", color: "var(--pr-brand-600)" }}>{activity.type === "shipment" ? <Truck size={16} /> : <Boxes size={16} />}</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium capitalize">{activity.title}</p><p className="truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>{activity.detail}</p></div><time className="hidden text-xs sm:block" style={{ color: "var(--pr-text-muted)" }}>{new Date(activity.occurredAt).toLocaleString("en-IN")}</time></Link>)}</div>}</section>
  </main>;
}

function Metric({ label, value, Icon, tone, detail }: { label: string; value: number | string; Icon: typeof Boxes; tone: string; detail: string }) { const colors: Record<string, string> = { blue: "var(--pr-brand-500)", violet: "#7c3aed", amber: "var(--pr-warning-500)", red: "var(--pr-danger-500)" }; return <article className="pr-panel p-4"><div className="flex items-start justify-between"><div><p className="text-xs font-medium" style={{ color: "var(--pr-text-muted)" }}>{label}</p><p className="mt-2 text-2xl font-semibold tabular-nums">{typeof value === "number" ? value.toLocaleString("en-IN") : value}</p></div><span className="rounded-xl p-2.5" style={{ color: colors[tone], background: `color-mix(in srgb, ${colors[tone]} 10%, transparent)` }}><Icon size={20} /></span></div><p className="mt-3 text-xs" style={{ color: "var(--pr-text-muted)" }}>{detail}</p></article>; }

function PipelinePanel({ title, items }: { title: string; items: Pipeline[] }) { const total = items.reduce((sum, item) => sum + item.count, 0); return <section className="pr-panel p-5"><div className="mb-4 flex items-center justify-between"><h2 className="text-base font-semibold">{title}</h2><span className="text-sm font-semibold tabular-nums">{total}</span></div><div className="space-y-2">{items.length ? items.map(item => <Link key={item.key} href={item.href} className="flex items-center justify-between rounded-lg px-3 py-2 hover:bg-[var(--pr-surface-tint)]"><span className="text-sm capitalize">{item.label}</span><Badge tone={item.count ? "info" : "neutral"}>{item.count}</Badge></Link>) : <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>No work in this pipeline.</p>}</div></section>; }

function Throughput({ rows }: { rows: NonNullable<WarehouseData["throughput"]> }) { const shown = rows.slice(-7); const max = Math.max(1, ...shown.flatMap(row => [row.receiptCount ?? 0, row.allocationCount ?? 0, row.dispatches, row.deliveries])); return <section className="pr-panel p-5"><div className="mb-5"><h2 className="text-base font-semibold">Seven-day movement</h2><p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Receipt entries, batch allocations and shipments. Hover for quantities by unit.</p></div><div className="flex h-44 items-end gap-3">{shown.map(row => <div key={row.date} className="flex min-w-0 flex-1 flex-col items-center gap-2"><div className="flex h-32 items-end gap-1"><Bar value={row.receiptCount ?? 0} max={max} color="var(--pr-success-500)" title={`${row.receiptCount ?? 0} receipts: ${breakdownText(row.receiptBreakdown)}`} /><Bar value={row.allocationCount ?? 0} max={max} color="var(--pr-brand-500)" title={`${row.allocationCount ?? 0} allocations: ${breakdownText(row.allocationBreakdown)}`} /><Bar value={row.dispatches} max={max} color="var(--pr-warning-500)" title={`${row.dispatches} dispatched`} /></div><span className="text-[10px]" style={{ color: "var(--pr-text-muted)" }}>{new Date(`${row.date}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}</span></div>)}</div><div className="mt-3 flex flex-wrap gap-4 text-xs" style={{ color: "var(--pr-text-muted)" }}><Legend color="var(--pr-success-500)" label="Received" /><Legend color="var(--pr-brand-500)" label="Allocated" /><Legend color="var(--pr-warning-500)" label="Dispatched" /></div></section>; }
function Bar({ value, max, color, title }: { value: number; max: number; color: string; title: string }) { return <span title={title} className="w-2 rounded-t" style={{ height: `${Math.max(value ? 5 : 1, value / max * 100)}%`, background: color, opacity: value ? .9 : .15 }} />; }
function Legend({ color, label }: { color: string; label: string }) { return <span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: color }} />{label}</span>; }
function StockHealth({ health }: { health?: WarehouseData["stockHealth"] }) { const rows = [{ label: "Usable", value: breakdownText(health?.usableBreakdown), color: "var(--pr-success-500)" }, { label: "Reserved", value: breakdownText(health?.reservedBreakdown), color: "var(--pr-brand-500)" }, { label: "Quarantined / recalled", value: breakdownText(health?.heldBreakdown), color: "var(--pr-warning-500)" }, { label: "Expired", value: breakdownText(health?.expiredBreakdown), color: "var(--pr-danger-500)" }]; return <section className="pr-panel p-5"><h2 className="text-base font-semibold">Stock health</h2><p className="mb-5 text-xs" style={{ color: "var(--pr-text-muted)" }}>Current batch-controlled quantities.</p><div className="space-y-3">{rows.map(row => <div key={row.label} className="flex items-center justify-between text-sm"><span className="flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-full" style={{ background: row.color }} />{row.label}</span><strong className="tabular-nums">{row.value}</strong></div>)}</div></section>; }
