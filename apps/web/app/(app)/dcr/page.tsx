"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Clock, X, CheckCircle2, XCircle, ChevronLeft, ChevronRight } from "lucide-react";
import {
  fetchDcrs,
  fetchDoctors,
  fetchTeam,
  bulkApproveDcrs,
  bulkRejectDcrs,
  type Dcr,
} from "@/lib/api";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { Select } from "@/components/ui/Select";
import { SkeletonTable } from "@/components/ui/SkeletonTable";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/components/ui/Toast";
import { DCRDrawer } from "@/components/dcr/DCRDrawer";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

function errMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

const STATUS_FILTERS = ["all", "draft", "submitted", "approved", "rejected"] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

type StatusStyle = { tone: "success" | "info" | "danger" | "warning"; label: string };

const statusMap: Record<Dcr["status"], StatusStyle> = {
  draft: { tone: "warning", label: "Ready to submit" },
  submitted: { tone: "info", label: "Awaiting manager review" },
  approved: { tone: "success", label: "Approved" },
  rejected: { tone: "danger", label: "Returned for correction" },
  // Set by the fraud engine. Its absence here is what crashed this page: the
  // row renderer indexed the map and read `.tone` off `undefined`, so a single
  // held report took down the whole screen.
  hold: { tone: "warning", label: "Ready to submit · integrity review" },
};

/**
 * Never index the map blindly.
 *
 * A status the client has not been taught about is a label problem, not a
 * reason to fail the page — and this enum has gained a value before.
 */
function statusStyle(status: string): StatusStyle {
  return statusMap[status as Dcr["status"]] ?? { tone: "warning", label: status };
}

const fmtDate = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

const PAGE_SIZE = 20;

export default function DcrPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const role = useAuthStore((s) => s.user?.role);
  const { toast } = useToast();
  const can = usePermStore((s) => s.can);
  const canApprove = can("dcr", "write");
  const canDecide = role === "manager" && canApprove;
  const defaultScope = role === "mr" ? "mine" : role === "manager" ? "assigned" : "unassigned";
  const [listScope, setListScope] = useState<"mine" | "assigned" | "team" | "unassigned">(defaultScope);

  const requestedStatus = searchParams.get("status");
  const requestedScope = searchParams.get("scope");
  const initialStatus: StatusFilter = STATUS_FILTERS.includes(requestedStatus as StatusFilter)
    ? requestedStatus as StatusFilter
    : "all";
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(initialStatus);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [mrId, setMrId] = useState<string | null>(null);
  const [doctorId, setDoctorId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const closeDrawer = useCallback(() => {
    setOpenId(null);
    const next = new URLSearchParams(searchParams.toString());
    next.delete("report");
    const query = next.toString();
    router.replace(query ? `/dcr?${query}` : "/dcr", { scroll: false });
  }, [router, searchParams]);
  const qc = useQueryClient();

  // Dashboard approval links deliberately open the submitted queue. Keep the
  // state in sync when client-side navigation changes that route while this
  // page is already mounted, without interfering with manual filter changes.
  useEffect(() => {
    if (!requestedStatus || !STATUS_FILTERS.includes(requestedStatus as StatusFilter)) return;
    setStatusFilter(requestedStatus as StatusFilter);
    setPage(1);
    setSelected(new Set());
  }, [requestedStatus]);

  useEffect(() => {
    setListScope(["mine", "assigned", "team", "unassigned"].includes(requestedScope ?? "") ? requestedScope as typeof listScope : role === "mr" ? "mine" : role === "manager" ? "assigned" : "unassigned");
  }, [role, requestedScope]);

  useEffect(() => {
    const report = searchParams.get("report");
    if (report) {
      void qc.invalidateQueries({ queryKey: ["dcr", report], exact: true });
      void qc.invalidateQueries({ queryKey: ["dcr"] });
      setOpenId(report);
    }
  }, [searchParams, qc]);

  const { data, isLoading } = useQuery({
    queryKey: ["dcr", listScope, statusFilter, from, to, mrId, doctorId, page],
    queryFn: () =>
      fetchDcrs({
        status: statusFilter === "all" ? undefined : statusFilter,
        from: from || undefined,
        to: to || undefined,
        mrId: mrId || undefined,
        doctorId: doctorId || undefined,
        page,
        limit: PAGE_SIZE,
        scope: listScope,
      }),
  });

  const { data: teamData } = useQuery({
    queryKey: ["team"],
    queryFn: fetchTeam,
    staleTime: 60_000,
    enabled: canApprove,
  });

  const { data: doctorsData } = useQuery({
    queryKey: ["doctors"],
    queryFn: fetchDoctors,
    staleTime: 60_000,
  });

  const repOptions = useMemo(() => [
    { value: "", label: "All reps" },
    ...(teamData ?? []).map((m) => ({ value: m.id, label: m.name })),
  ], [teamData]);

  const doctorOptions = useMemo(() => [
    { value: "", label: "All doctors" },
    ...(doctorsData ?? []).map((d) => ({ value: d.id, label: `${d.name} · ${d.specialty}` })),
  ], [doctorsData]);

  const { data: pendingData } = useQuery({
    queryKey: ["dcr-pending-count"],
    queryFn: () => fetchDcrs({ status: "submitted", scope: listScope, limit: 1 }),
    staleTime: 30_000,
  });

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;
  const pendingCount = pendingData?.total ?? 0;

  function applyFilter<T>(setter: (v: T) => void) {
    return (v: T) => {
      setter(v);
      setPage(1);
      setSelected(new Set());
    };
  }

  const bulkApprove = useMutation({
    mutationFn: () => bulkApproveDcrs(Array.from(selected)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dcr"] });
      toast({ tone: "success", title: "Reports approved" });
      setSelected(new Set());
    },
    onError: (err) => toast({ tone: "danger", title: "Couldn't approve reports", description: errMessage(err, "Please try again.") }),
  });

  const bulkReject = useMutation({
    mutationFn: () => bulkRejectDcrs(Array.from(selected)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dcr"] });
      toast({ tone: "success", title: "Reports rejected" });
      setSelected(new Set());
    },
    onError: (err) => toast({ tone: "danger", title: "Couldn't reject reports", description: errMessage(err, "Please try again.") }),
  });

  function toggleItem(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  const selectableItems = items.filter((i) => i.allowedActions.includes("approve"));
  const allSelected = selectableItems.length > 0 && selectableItems.every((i) => selected.has(i.id));

  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(selectableItems.map((i) => i.id)));
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Manager review · DCR queue"
        title="Daily Call Reports"
        description="Review submitted field reports, verify visit outcomes, and track the approval flow."
      >
        <div className="mt-4 flex flex-wrap gap-3">
          <div
            className="flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium"
            style={{
              background: "var(--pr-surface-raised)",
              color: pendingCount > 0 ? "var(--pr-warning)" : "var(--pr-text-secondary)",
            }}
          >
            <Clock size={14} />
            {pendingCount} pending review
          </div>
          <div
            className="flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium"
            style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}
          >
            <ClipboardList size={14} />
            {total} reports
          </div>
        </div>
      </PageHeader>

      {role === "manager" && (
        <div className="flex gap-2" role="tablist" aria-label="DCR views">
          <Button variant={listScope === "assigned" ? "primary" : "secondary"} onClick={() => { setListScope("assigned"); setPage(1); setSelected(new Set()); }}>Needs my review</Button>
          <Button variant={listScope === "team" ? "primary" : "secondary"} onClick={() => { setListScope("team"); setPage(1); setSelected(new Set()); }}>Team reports</Button>
        </div>
      )}
      {(role === "admin" || role === "super_admin") && (
        <div className="flex gap-2" role="tablist" aria-label="DCR views">
          <Button variant={listScope === "unassigned" ? "primary" : "secondary"} onClick={() => { setListScope("unassigned"); setPage(1); }}>Routing issues</Button>
          <Button variant={listScope === "team" ? "primary" : "secondary"} onClick={() => { setListScope("team"); setPage(1); }}>Tenant history</Button>
        </div>
      )}

      {/* Filter bar — single row */}
      <div className="pr-card px-4 py-3 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {/* Status */}
          <Select
            options={[
              { value: "", label: "All statuses" },
              { value: "draft", label: "Ready to submit" },
              { value: "submitted", label: "Awaiting manager review" },
              { value: "approved", label: "Approved" },
              { value: "rejected", label: "Returned for correction" },
            ]}
            value={statusFilter === "all" ? "" : statusFilter}
            onChange={(v) => applyFilter(setStatusFilter)((v || "all") as StatusFilter)}
            placeholder="All statuses"
            searchable
            className="w-44"
          />

          {/* Rep dropdown — only shown to managers/admins */}
          {canApprove && (
            <Select
              options={repOptions}
              value={mrId ?? ""}
              onChange={(v) => { setMrId(v || null); setPage(1); setSelected(new Set()); }}
              placeholder="All reps"
              searchable
              className="w-48"
            />
          )}

          {/* Doctor dropdown */}
          <Select
            options={doctorOptions}
            value={doctorId ?? ""}
            onChange={(v) => { setDoctorId(v || null); setPage(1); setSelected(new Set()); }}
            placeholder="All doctors"
            searchable
            className="w-52"
          />

          {/* Date range */}
          <div className="flex items-center gap-1.5">
            <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>From</span>
            <input
              type="date"
              value={from}
              onChange={(e) => applyFilter(setFrom)(e.target.value)}
              className="rounded-md border px-2.5 py-1.5 text-sm w-36 focus:outline-none"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", color: "var(--pr-text-primary)" }}
            />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>To</span>
            <input
              type="date"
              value={to}
              onChange={(e) => applyFilter(setTo)(e.target.value)}
              className="rounded-md border px-2.5 py-1.5 text-sm w-36 focus:outline-none"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", color: "var(--pr-text-primary)" }}
            />
          </div>

          {/* Clear all */}
          {(statusFilter !== "all" || mrId || doctorId || from || to) && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter("all");
                setMrId(null);
                setDoctorId(null);
                setFrom("");
                setTo("");
                setPage(1);
                setSelected(new Set());
              }}
              className="flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors"
              style={{ color: "var(--pr-text-secondary)", background: "var(--pr-surface-raised)" }}
            >
              <X size={11} /> Clear
            </button>
          )}
        </div>

        {/* Bulk action bar */}
        {selected.size > 0 && canDecide && (
          <div
            className="flex items-center gap-3 pt-2 border-t"
            style={{ borderColor: "var(--pr-border)" }}
          >
            <span className="text-sm font-medium" style={{ color: "var(--pr-text-secondary)" }}>
              {selected.size} selected
            </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => bulkReject.mutate()}
              disabled={bulkReject.isPending || bulkApprove.isPending}
              loading={bulkReject.isPending}
            >
              <XCircle size={14} /> Reject
            </Button>
            <Button
              size="sm"
              variant="primary"
              shine
              onClick={() => bulkApprove.mutate()}
              disabled={bulkApprove.isPending || bulkReject.isPending}
              loading={bulkApprove.isPending}
            >
              <CheckCircle2 size={14} /> Approve
            </Button>
          </div>
        )}
      </div>

      {/* Table */}
      <div
        className="rounded-(--pr-radius-lg) border shadow-(--pr-shadow-md) overflow-hidden"
        style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
      >
        {isLoading ? (
          <SkeletonTable rowCount={6} colCount={canDecide ? 6 : 5} />
        ) : items.length === 0 ? (
          <EmptyState
            Icon={ClipboardList}
            title="No DCRs found"
            description="Daily call reports matching your filters will appear here."
          />
        ) : (
          <>
            <div className="pr-table-scroll">
              <table className="w-full text-sm">
                <thead className="pr-table-sticky-header">
                  <tr
                    className="text-left"
                    style={{
                      background: "color-mix(in srgb, var(--pr-surface-raised) 82%, white 18%)",
                    }}
                  >
                    {canDecide && (
                      <th className="pr-th w-10">
                        <input
                          type="checkbox"
                          checked={allSelected}
                          onChange={toggleAll}
                          title="Select all submitted"
                          className="rounded accent-(--pr-brand-500)"
                        />
                      </th>
                    )}
                    <th
                      className="pr-th text-xs font-semibold uppercase tracking-[0.14em]"
                      style={{ color: "var(--pr-text-secondary)" }}
                    >
                      Rep
                    </th>
                    <th
                      className="pr-th text-xs font-semibold uppercase tracking-[0.14em]"
                      style={{ color: "var(--pr-text-secondary)" }}
                    >
                      Doctor
                    </th>
                    <th
                      className="pr-th text-xs font-semibold uppercase tracking-[0.14em]"
                      style={{ color: "var(--pr-text-secondary)" }}
                    >
                      Date
                    </th>
                    <th
                      className="pr-th text-xs font-semibold uppercase tracking-[0.14em]"
                      style={{ color: "var(--pr-text-secondary)" }}
                    >
                      Visits
                    </th>
                    <th
                      className="pr-th text-xs font-semibold uppercase tracking-[0.14em]"
                      style={{ color: "var(--pr-text-secondary)" }}
                    >
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row, i) => (
                    <tr
                      key={row.id}
                      onClick={() => setOpenId(row.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setOpenId(row.id);
                        }
                      }}
                      tabIndex={0}
                      className="pr-row pr-row-enter border-t cursor-pointer focus:outline-none focus:ring-2 focus:ring-inset focus:ring-(--pr-brand-500)"
                      style={{ borderColor: "var(--pr-border)", animationDelay: `${i * 28}ms` }}
                    >
                      {canDecide && (
                        <td
                          className="pr-td"
                          onClick={(e) => {
                            if (row.allowedActions.includes("approve")) toggleItem(row.id, e);
                            else e.stopPropagation();
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={selected.has(row.id)}
                            onChange={() => {}}
                            disabled={!row.allowedActions.includes("approve")}
                            className="rounded accent-(--pr-brand-500) disabled:opacity-30"
                          />
                        </td>
                      )}
                      <td className="pr-td font-medium">{row.rep}</td>
                      <td className="pr-td">
                        {row.doctorName ? (
                          <div>
                            <div>{row.doctorName}</div>
                            {row.specialty && (
                              <div
                                className="text-xs mt-0.5"
                                style={{ color: "var(--pr-text-muted)" }}
                              >
                                {row.specialty}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span style={{ color: "var(--pr-text-muted)" }}>—</span>
                        )}
                      </td>
                      <td className="pr-td">{fmtDate(row.date)}</td>
                      <td className="pr-td">{row.visits}</td>
                      <td className="pr-td">
                        <Badge tone={statusStyle(row.status).tone}>{statusStyle(row.status).label}</Badge>
                        {row.autoSubmittedAt && (
                          <span className="ml-1.5" title="The rep did not submit this day; it was submitted automatically the next morning.">
                            <Badge tone="neutral">Auto-submitted</Badge>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div
                className="flex items-center justify-between px-5 py-3.5 border-t text-xs"
                style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}
              >
                <span>
                  Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Previous page"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page === 1}
                    className="p-1.5 rounded-(--pr-radius-md) disabled:opacity-30 hover:bg-(--pr-surface-raised)"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span>
                    {page} / {totalPages}
                  </span>
                  <button
                    type="button"
                    aria-label="Next page"
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={page >= totalPages}
                    className="p-1.5 rounded-(--pr-radius-md) disabled:opacity-30 hover:bg-(--pr-surface-raised)"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <DCRDrawer dcrId={openId} onClose={closeDrawer} />
    </div>
  );
}
