"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2, Plus, Receipt, Send, XCircle, FileText, Pencil,
  ChevronLeft, ChevronRight, AlertCircle, Paperclip, ExternalLink,
} from "lucide-react";
import {
  approveExpense,
  bulkApproveExpenses,
  bulkRejectExpenses,
  createExpense,
  editExpense,
  fetchDoctors,
  fetchExpenses,
  fetchExpense,
  reassignExpense,
  fetchTeam,
  rejectExpense,
  requestExpenseInformation,
  withdrawExpense,
  uploadExpenseReceipt,
  fetchExpenseReceiptBlobUrl,
  EXPENSE_CATEGORIES,
  type Expense,
} from "@/lib/api";
import { api } from '@/lib/apiClient';
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/components/ui/Toast";
import { formatINR } from "@/lib/utils";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import { TravelClaimsLink } from '@/components/expenses/TravelClaimsLink';

function errMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * Receipts are served from an auth-gated API route, not a direct storage
 * link — a plain <img src>/<a href> would hit the API with no Authorization
 * header and get a 401. Fetch it as a blob (with the bearer token attached)
 * and render an object URL instead.
 */
function ReceiptView({ expenseId, receiptUrl }: { expenseId: string; receiptUrl: string }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isImage = /\.(jpe?g|png|webp|gif)$/i.test(receiptUrl);

  useEffect(() => {
    let revoke: string | null = null;
    let cancelled = false;
    fetchExpenseReceiptBlobUrl(expenseId)
      .then((url) => {
        if (cancelled) { URL.revokeObjectURL(url); return; }
        revoke = url;
        setBlobUrl(url);
      })
      .catch((err) => setError(errMessage(err, "Could not load the receipt.")));
    return () => {
      cancelled = true;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [expenseId]);

  if (error) return <p className="text-sm" style={{ color: "var(--pr-danger-500)" }}>{error}</p>;
  if (!blobUrl) return <Skeleton className="h-40 w-full" />;

  return isImage ? (
    <a href={blobUrl} target="_blank" rel="noreferrer" className="block group">
      <img
        src={blobUrl}
        alt="Expense receipt"
        className="w-full max-h-72 object-contain rounded-(--pr-radius-md) border"
        style={{ borderColor: "var(--pr-border)" }}
      />
      <div className="mt-1.5 flex items-center gap-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>
        <ExternalLink size={11} /> Open full size
      </div>
    </a>
  ) : (
    <a
      href={blobUrl}
      target="_blank"
      rel="noreferrer"
      className="flex items-center gap-2 rounded-(--pr-radius-md) border px-4 py-3 text-sm font-medium"
      style={{ borderColor: "var(--pr-border)", color: "var(--pr-brand-600)" }}
    >
      <Paperclip size={14} /> View attached receipt
    </a>
  );
}

const PAGE_SIZE = 20;

const statusMap: Record<Expense["status"], { tone: "success" | "info" | "danger" | "neutral"; label: string }> = {
  submitted: { tone: "info", label: "Submitted" },
  approved: { tone: "success", label: "Approved" },
  rejected: { tone: "danger", label: "Rejected" },
  withdrawn: { tone: "neutral", label: "Withdrawn" },
};

const fmtDate = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

const fmtINR = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);

export default function ExpensesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const role = useAuthStore((s) => s.user?.role);
  const userId = useAuthStore((s) => s.user?.id);
  const can = usePermStore((s) => s.can);
  const warehouse = usePermStore(s => s.workspace === "warehouse");
  const canApprove = !warehouse && (can("expenses", "full") || ["manager","admin","super_admin"].includes(role??""));

  /* ── filters ─────────────────────────────────────────────────────────── */
  const [statusFilter, setStatusFilter] = useState<"" | "pending" | "approved" | "rejected" | "withdrawn">("");
  const [mrId, setMrId] = useState<string | null>(null);
  const [doctorId, setDoctorId] = useState<string | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [scope, setScope] = useState<"mine" | "assigned" | "team">("mine");
  useEffect(() => { const requested = new URLSearchParams(window.location.search).get('scope'); if (requested === 'mine' || requested === 'assigned' || requested === 'team') setScope(requested); }, []);

  /* ── selection (bulk) ────────────────────────────────────────────────── */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkComment, setBulkComment] = useState("");
  const [bulkCommentOpen, setBulkCommentOpen] = useState<"approve" | "reject" | null>(null);

  /* ── drawer ──────────────────────────────────────────────────────────── */
  const [openExpense, setOpenExpense] = useState<Expense | null>(null);
  const [submitOpen, setSubmitOpen] = useState(false);
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('expense');
    if(id) void fetchExpense(id).then(setOpenExpense).catch(e=>toast({title:errMessage(e,'Could not open expense'),tone:'danger'}));
  }, [toast]);


  function applyFilter<T>(setter: (v: T) => void) {
    return (v: T) => { setter(v); setPage(1); setSelected(new Set()); };
  }

  /* ── queries ─────────────────────────────────────────────────────────── */
  const { data, isLoading } = useQuery({
    queryKey: ["expenses", scope, statusFilter, mrId, doctorId, from, to, page],
    queryFn: () => fetchExpenses({
      scope,
      status: statusFilter || undefined,
      mrId: mrId || undefined,
      doctorId: doctorId || undefined,
      from: from || undefined,
      to: to || undefined,
      page,
      limit: PAGE_SIZE,
    }),
  });

  const { data: teamData } = useQuery({
    queryKey: ["team"],
    queryFn: fetchTeam,
    staleTime: 60_000,
    enabled: canApprove && can("team"),
  });

  const { data: doctorsData } = useQuery({
    queryKey: ["doctors"],
    queryFn: fetchDoctors,
    enabled: !warehouse && can("doctors"),
    staleTime: 60_000,
  });

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;

  const repOptions = useMemo(() => [
    { value: "", label: "All reps" },
    ...(teamData ?? []).map((m) => ({ value: m.id, label: m.name })),
  ], [teamData]);

  const doctorOptions = useMemo(() => [
    { value: "", label: "All doctors" },
    ...(doctorsData ?? []).map((d) => ({ value: d.id, label: `${d.name} · ${d.specialty}` })),
  ], [doctorsData]);

  /* ── summary counts (from current page + live data) ─────────────────── */
  const pendingCount = useQuery({
    queryKey: ["expenses-pending-count"],
    queryFn: () => fetchExpenses({ scope: "assigned", status: "pending", limit: 1 }),
    staleTime: 30_000,
  }).data?.total ?? 0;

  /* ── quick status ────────────────────────────────────────────────────
     Mirrors the four figures mobile already shows above its claim list
     (tester finding TC11). Web had only a "N pending" badge, so a reviewer
     could not see what the filtered set was worth without adding it up.

     Deliberately scoped to the current page for the two money figures: the
     list endpoint returns one page, and labelling a page subtotal as a grand
     total is the kind of number someone reports upward. The labels say so. */
  const pageTotal = items.reduce((sum, e) => sum + e.amount, 0);
  const approvedOnPage = items
    .filter((e) => e.status === "approved")
    .reduce((sum, e) => sum + e.amount, 0);

  /* ── mutations ───────────────────────────────────────────────────────── */
  const invalidate = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["expenses"] });
  }, [qc]);

  const approveMut = useMutation({
    mutationFn: ({ id, comment }: { id: string; comment?: string }) => approveExpense(id, comment, {expectedRevision:openExpense?.approvalRevision??1,expectedApprovalVersion:openExpense?.approvalVersion??0}),
    onSuccess: (updated) => {
      invalidate();
      setOpenExpense((e) => e?.id === updated.id ? updated : e);
      toast({ tone: "success", title: updated.status==='approved'?"Claim approved":"Approval recorded; awaiting next reviewer" });
    },
    onError: (err) => toast({ tone: "danger", title: "Couldn't approve claim", description: errMessage(err, "Please try again.") }),
  });

  const rejectMut = useMutation({
    mutationFn: ({ id, comment }: { id: string; comment?: string }) => rejectExpense(id, comment, {expectedRevision:openExpense?.approvalRevision??1,expectedApprovalVersion:openExpense?.approvalVersion??0}),
    onSuccess: (updated) => {
      invalidate();
      setOpenExpense((e) => e?.id === updated.id ? updated : e);
      toast({ tone: "success", title: "Claim rejected" });
    },
    onError: (err) => toast({ tone: "danger", title: "Couldn't reject claim", description: errMessage(err, "Please try again.") }),
  });

  const informationMut=useMutation({mutationFn:(comment:string)=>requestExpenseInformation(openExpense!.id,{comment,expectedRevision:openExpense!.approvalRevision??1,expectedApprovalVersion:openExpense!.approvalVersion??0}),onSuccess:updated=>{invalidate();setOpenExpense(updated);toast({tone:'success',title:'Returned to employee for more information'});},onError:err=>toast({tone:'danger',title:'Could not return claim',description:errMessage(err,'Refresh and try again.')})});

  const withdrawMut = useMutation({
    mutationFn: ({ id, revision, reason }: { id: string; revision: number; reason: string }) => withdrawExpense(id, revision, reason),
    onSuccess: (updated) => { invalidate(); setOpenExpense(updated); toast({ tone: "success", title: "Claim withdrawn" }); },
    onError: (err) => toast({ tone: "danger", title: "Couldn't withdraw claim", description: errMessage(err, "Refresh and try again.") }),
  });

  const bulkApproveMut = useMutation({
    mutationFn: () => bulkApproveExpenses(Array.from(selected), bulkComment || undefined, Object.fromEntries(items.filter(e=>selected.has(e.id)).map(e=>[e.id,{expectedRevision:e.approvalRevision??1,expectedApprovalVersion:e.approvalVersion??0}]))),
    onSuccess: (result) => { invalidate(); toast({ tone: result.count ? "success" : "danger", title: `${result.count} approval decisions recorded`, description: result.count < selected.size ? "Some claims changed or need another reviewer. Refresh and review the remaining claims." : "Claims with remaining stages stay pending." }); setSelected(new Set()); setBulkComment(""); setBulkCommentOpen(null); },
    onError: (err) => toast({ tone: "danger", title: "Couldn't approve claims", description: errMessage(err, "Please try again.") }),
  });

  const bulkRejectMut = useMutation({
    mutationFn: () => bulkRejectExpenses(Array.from(selected), bulkComment || undefined, Object.fromEntries(items.filter(e=>selected.has(e.id)).map(e=>[e.id,{expectedRevision:e.approvalRevision??1,expectedApprovalVersion:e.approvalVersion??0}]))),
    onSuccess: (result) => { invalidate(); toast({ tone: result.count ? "success" : "danger", title: `${result.count} claims rejected`, description: result.count < selected.size ? "Some claims changed or need another reviewer. Refresh and review them." : undefined }); setSelected(new Set()); setBulkComment(""); setBulkCommentOpen(null); },
    onError: (err) => toast({ tone: "danger", title: "Couldn't reject claims", description: errMessage(err, "Please try again.") }),
  });

  /* ── row selection ───────────────────────────────────────────────────── */
  const selectableItems = items.filter((i) =>
    scope === "assigned" && i.status === "submitted" &&
    i.currentApproverId === userId && i.repId !== userId,
  );
  const allSelected = selectableItems.length > 0 && selectableItems.every((i) => selected.has(i.id));

  function toggleItem(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
  }
  function toggleAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(selectableItems.map((i) => i.id)));
  }

  const hasFilters = !!(statusFilter || mrId || doctorId || from || to);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Spend review · Claims desk"
        title="Expenses"
        description="Submit field expenses, inspect claim context, and approve or reject pending claims."
        actions={
          <div className="flex items-center gap-2">
            <TravelClaimsLink />
            {pendingCount > 0 && (
              <Badge tone="warning">{pendingCount} pending</Badge>
            )}

            {can("expenses","write")&&<Button magnetic shine onClick={() => setSubmitOpen(true)}>
              <Plus size={14} /> Submit claim
            </Button>}
          </div>
        }
      />

      {canApprove && (
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Expense view">
          {([
            ["mine", "My claims"],
            ["assigned", "Needs my review"],
            ["team", "Team claims"],
          ] as const).filter(([value])=>value!=="team"||can("expenses")).map(([value, label]) => (
            <Button
              key={value}
              variant={scope === value ? "primary" : "secondary"}
              onClick={() => {
                setScope(value);
                setMrId(null);
                setPage(1);
                setSelected(new Set());
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: "Claims", value: String(data?.total ?? 0), warn: false },
          { label: "Pending review", value: String(pendingCount), warn: pendingCount > 0 },
          { label: "This page", value: fmtINR(pageTotal), warn: false },
          { label: "Approved here", value: fmtINR(approvedOnPage), warn: false },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-2xl border p-4"
            style={{
              background: "var(--pr-surface)",
              borderColor: kpi.warn ? "var(--pr-warning-500)" : "var(--pr-border)",
            }}
          >
            <div
              className="text-lg font-bold tabular-nums"
              style={{ color: kpi.warn ? "var(--pr-warning-500)" : "var(--pr-text-primary)" }}
            >
              {kpi.value}
            </div>
            <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
              {kpi.label}
            </div>
          </div>
        ))}
      </div>

      {/* Filter bar */}
      <div className="pr-card px-4 py-3 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            options={[
              { value: "", label: "All statuses" },
              { value: "pending", label: "Submitted" },
              { value: "approved", label: "Approved" },
              { value: "rejected", label: "Rejected" },
              { value: "withdrawn", label: "Withdrawn" },
            ]}
            value={statusFilter}
            onChange={(v) => applyFilter(setStatusFilter)(v as typeof statusFilter)}
            placeholder="All statuses"
            searchable
            className="w-44"
          />

          {canApprove && scope === "team" && (
            <Select
              options={repOptions}
              value={mrId ?? ""}
              onChange={(v) => { setMrId(v || null); setPage(1); setSelected(new Set()); }}
              placeholder="All reps"
              searchable
              className="w-44"
            />
          )}

          {!warehouse && <Select
            options={doctorOptions}
            value={doctorId ?? ""}
            onChange={(v) => { setDoctorId(v || null); setPage(1); setSelected(new Set()); }}
            placeholder="All doctors"
            searchable
            className="w-52"
          />}

          <div className="flex items-center gap-1.5">
            <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>From</span>
            <input
              type="date" value={from}
              onChange={(e) => applyFilter(setFrom)(e.target.value)}
              className="rounded-md border px-2.5 py-1.5 text-sm w-36 focus:outline-none"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", color: "var(--pr-text-primary)" }}
            />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>To</span>
            <input
              type="date" value={to}
              onChange={(e) => applyFilter(setTo)(e.target.value)}
              className="rounded-md border px-2.5 py-1.5 text-sm w-36 focus:outline-none"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", color: "var(--pr-text-primary)" }}
            />
          </div>

          {hasFilters && (
            <button
              type="button"
              onClick={() => { setStatusFilter(""); setMrId(null); setDoctorId(null); setFrom(""); setTo(""); setPage(1); setSelected(new Set()); }}
              className="rounded-md px-2.5 py-1.5 text-xs font-medium"
              style={{ color: "var(--pr-text-secondary)", background: "var(--pr-surface-raised)" }}
            >
              Clear
            </button>
          )}
        </div>

        {/* Bulk action bar */}
        {selected.size > 0 && canApprove && (
          <div className="flex items-center gap-3 pt-2 border-t" style={{ borderColor: "var(--pr-border)" }}>
            <span className="text-sm font-medium" style={{ color: "var(--pr-text-secondary)" }}>
              {selected.size} selected
            </span>
            <Button size="sm" variant="secondary"
              onClick={() => { setBulkComment(""); setBulkCommentOpen("reject"); }}
              disabled={bulkRejectMut.isPending || bulkApproveMut.isPending}
            >
              <XCircle size={14} /> Reject
            </Button>
            <Button size="sm" variant="primary" shine
              onClick={() => { setBulkComment(""); setBulkCommentOpen("approve"); }}
              disabled={bulkRejectMut.isPending || bulkApproveMut.isPending}
            >
              <CheckCircle2 size={14} /> Approve
            </Button>
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="ml-auto text-xs"
              style={{ color: "var(--pr-text-muted)" }}
            >
              Clear selection
            </button>
          </div>
        )}
      </div>

      {/* Table */}
      <div className="pr-card overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
              {canApprove && (
                <th className="w-10 px-4 py-3">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    disabled={selectableItems.length === 0}
                    className="rounded"
                  />
                </th>
              )}
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Submitter</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Category</th>
              <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Amount</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Date</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              Array.from({ length: 6 }).map((_, i) => (
                <tr key={i} className="border-b" style={{ borderColor: "var(--pr-border)" }}>
                  {canApprove && <td className="px-4 py-3" />}
                  <td className="px-4 py-3"><Skeleton className="h-4 w-28" /></td>
                  <td className="px-4 py-3"><Skeleton className="h-4 w-20" /></td>
                  <td className="px-4 py-3"><Skeleton className="h-4 w-16 ml-auto" /></td>
                  <td className="px-4 py-3"><Skeleton className="h-4 w-20" /></td>
                  <td className="px-4 py-3"><Skeleton className="h-4 w-16" /></td>
                </tr>
              ))
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={canApprove ? 6 : 5} className="px-4 py-16 text-center">
                  <EmptyState
                    Icon={Receipt}
                    title="No expense claims"
                    description={hasFilters ? "No claims match the current filters." : "Submit a claim here or from the mobile app."}
                    action={!hasFilters && can("expenses","write") ? <Button magnetic shine onClick={() => setSubmitOpen(true)}><Plus size={14} /> Submit claim</Button> : undefined}
                  />
                </td>
              </tr>
            ) : items.map((row) => {
              const isSelected = selected.has(row.id);
              const isSelectable = scope === "assigned" &&
                row.status === "submitted" && row.repId !== userId &&
                row.currentApproverId === userId;
              const isOwnPending = row.repId === userId && row.status === "submitted";
              return (
                <tr
                  key={row.id}
                  onClick={() => setOpenExpense(row)}
                  className="border-b cursor-pointer transition-colors"
                  style={{
                    borderColor: "var(--pr-border)",
                    background: isSelected ? "color-mix(in srgb, var(--pr-brand-500) 5%, transparent)" : undefined,
                  }}
                  onMouseEnter={(e) => { if (!isSelected) (e.currentTarget as HTMLTableRowElement).style.background = "var(--pr-surface-raised)"; }}
                  onMouseLeave={(e) => { if (!isSelected) (e.currentTarget as HTMLTableRowElement).style.background = ""; }}
                >
                  {canApprove && (
                    <td className="px-4 py-3" onClick={(e) => { if (isSelectable) toggleItem(row.id, e); }}>
                      {isSelectable && (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => {}}
                          onClick={(e) => toggleItem(row.id, e)}
                          className="rounded"
                        />
                      )}
                    </td>
                  )}
                  <td className="px-4 py-3">
                    <div className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{row.rep}</div>
                    <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{row.doctorName ?? row.city ?? "Field claim"}</div>
                  </td>
                  <td className="px-4 py-3" style={{ color: "var(--pr-text-primary)" }}>{row.category}</td>
                  <td className="px-4 py-3 text-right tabular-nums font-medium" style={{ color: "var(--pr-text-primary)" }}>{formatINR(row.amount)}</td>
                  <td className="px-4 py-3 text-sm" style={{ color: "var(--pr-text-secondary)" }}>{fmtDate(row.date)}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Badge tone={statusMap[row.status].tone}>{row.status==='rejected'&&row.approvalHistory?.at(-1)?.action==='information_requested'?'More information needed':statusMap[row.status].label}</Badge>
                      {row.payment&&<div className="mt-1 text-xs" style={{color:row.payment.state==='held'?'var(--pr-warning-600)':'var(--pr-text-secondary)'}}>{row.payment.label}</div>}
                      {isOwnPending && !canApprove && <Pencil size={12} style={{ color: "var(--pr-text-muted)" }} />}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t px-4 py-3" style={{ borderColor: "var(--pr-border)" }}>
            <span className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              {total} claims · page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="rounded-md p-1.5 disabled:opacity-40"
                style={{ background: "var(--pr-surface-raised)" }}
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="rounded-md p-1.5 disabled:opacity-40"
                style={{ background: "var(--pr-surface-raised)" }}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Expense detail drawer */}
      {openExpense && (
        <ExpenseDrawer
          expense={openExpense}
          canApprove={
            canApprove && (can("expenses","full")||!!openExpense.approvalRoute) &&
            openExpense.currentApproverId === userId &&
            openExpense.repId !== userId
          }
          isOwnPending={openExpense.repId === userId && openExpense.status === "submitted"}
          onClose={() => setOpenExpense(null)}
          isOwner={openExpense.repId===userId}
          canReassign={['admin','super_admin'].includes(role??'')&&can('integrations','full')&&openExpense.repId!==userId}
          onReassigned={updated=>{setOpenExpense(updated);invalidate();}}
          onApprove={(comment) => approveMut.mutate({ id: openExpense.id, comment })}
          onRequestInformation={(comment)=>informationMut.mutate(comment)}
          onReject={(comment) => rejectMut.mutate({ id: openExpense.id, comment })}
          onEdit={() => { setSubmitOpen(true); }}
          onWithdraw={(reason) => withdrawMut.mutate({ id: openExpense.id, revision: openExpense.approvalRevision ?? 1, reason })}
          isSaving={informationMut.isPending || approveMut.isPending || rejectMut.isPending || withdrawMut.isPending}
        />
      )}

      {/* Bulk comment modal */}
      <Modal
        open={bulkCommentOpen !== null}
        onClose={() => setBulkCommentOpen(null)}
        title={bulkCommentOpen === "approve" ? `Approve ${selected.size} claims` : `Reject ${selected.size} claims`}
        description="Optionally add a comment that will be visible to the submitters."
        maxWidth={440}
      >
        <div className="space-y-4">
          <Field label="Comment (optional)" htmlFor="bulk-comment">
            <textarea
              id="bulk-comment"
              className="pr-input min-h-20"
              value={bulkComment}
              onChange={(e) => setBulkComment(e.target.value)}
              placeholder={bulkCommentOpen === "approve" ? "Approved for reimbursement." : "Please resubmit with receipt."}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setBulkCommentOpen(null)}>Cancel</Button>
            {bulkCommentOpen === "approve" ? (
              <Button magnetic shine loading={bulkApproveMut.isPending} onClick={() => bulkApproveMut.mutate()}>
                <CheckCircle2 size={14} /> Approve all
              </Button>
            ) : (
              <Button variant="destructive" loading={bulkRejectMut.isPending} onClick={() => bulkRejectMut.mutate()}>
                <XCircle size={14} /> Reject all
              </Button>
            )}
          </div>
        </div>
      </Modal>

      {/* Submit / Edit modal */}
      {submitOpen && (
        <SubmitExpenseModal
          expense={openExpense && openExpense.repId === userId && ["submitted","rejected","withdrawn"].includes(openExpense.status) ? openExpense : null}
          onClose={() => setSubmitOpen(false)}
          onSaved={(updated) => {
            invalidate();
            setSubmitOpen(false);
            if (updated) setOpenExpense(updated);
          }}
        />
      )}

    </div>
  );
}

function ExpenseDrawer({
  expense, canApprove, isOwnPending, isOwner, canReassign, onReassigned, onClose, onApprove, onReject, onRequestInformation, onEdit, onWithdraw, isSaving,
}: {
  expense: Expense;
  canApprove: boolean;
  isOwnPending: boolean;
  isOwner?:boolean;
  canReassign:boolean;
  onReassigned:(expense:Expense)=>void;
  onClose: () => void;
  onApprove: (comment?: string) => void;
  onReject: (comment?: string) => void;
  onRequestInformation: (comment:string) => void;
  onEdit: () => void;
  onWithdraw: (reason: string) => void;
  isSaving: boolean;
}) {
  const [comment, setComment] = useState("");
  const [withdrawReason, setWithdrawReason] = useState("");
  const isPending = expense.status === "submitted";
  const [reviewer,setReviewer]=useState(''),[reason,setReason]=useState('');
  const reviewers=useQuery({queryKey:['expense-reassignment-reviewers'],enabled:canReassign&&!!expense.approvalRoute&&isPending,queryFn:()=>api<{users:{id:string;name:string;role?:string;expensePermission:string}[]}>('/travel-claims/settings/approvers')});
  const reassign=useMutation({mutationFn:()=>reassignExpense(expense.id,{reviewerId:reviewer,reason,expectedRevision:expense.approvalRevision??1,expectedApprovalVersion:expense.approvalVersion??0}),onSuccess:updated=>{setReason('');onReassigned(updated);}});


  return (
    <RightDrawer
      open
      onClose={onClose}
      title="Expense claim"
      description={`${expense.rep} · ${formatINR(expense.amount)}`}
      icon={<FileText size={16} />}
      footer={
        <>
          {!isPending&&['rejected','withdrawn'].includes(expense.status)&&isOwner&&<Button onClick={onEdit}>Revise and resubmit</Button>}
          {isOwnPending && isPending && (
            <>
              <Button variant="outline" loading={isSaving} disabled={!withdrawReason.trim()} onClick={() => onWithdraw(withdrawReason.trim())}>Withdraw</Button>
              <Button variant="secondary" onClick={onEdit}><Pencil size={13} /> Edit</Button>
            </>
          )}
          {/* Not on your own claim, whatever your role. The API already refuses
              it — `PATCH /expenses/:id/approve` answers 403 `self_approval` —
              but offering a button that always fails looks like a hole in the
              controls rather than a control working. A manager reviewing their
              own submission sees the claim and no decision. */}
          {canApprove && isPending && !isOwnPending && (
            <>
              <Button variant="secondary" loading={isSaving} disabled={comment.trim().length<5} onClick={()=>onRequestInformation(comment.trim())}>Request more information</Button>
              <Button variant="outline" loading={isSaving} onClick={() => onReject(comment || undefined)}>
                <XCircle size={14} /> Reject
              </Button>
              <Button magnetic shine loading={isSaving} onClick={() => onApprove(comment || undefined)}>
                <CheckCircle2 size={14} /> Approve
              </Button>
            </>
          )}
          {canApprove && isPending && isOwnPending && (
            <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
              Another approver must review your own claim.
            </span>
          )}
          {!canApprove && !isOwnPending && <Button variant="ghost" onClick={onClose}>Close</Button>}
        </>
      }
    >
      <div className="space-y-5">
        {canReassign&&expense.approvalRoute&&isPending&&<details className="rounded-lg border p-3"><summary>Reassign current review</summary><p className="text-sm my-2">Only the current stage changes. The remaining approval sequence is preserved.</p><select className="pr-input" aria-label="Replacement reviewer" value={reviewer} onChange={e=>setReviewer(e.target.value)}><option value="">Select reviewer</option>{reviewers.data?.users.filter(u=>(u.expensePermission==='full'||['manager','admin','super_admin'].includes(u.role??''))&&u.id!==expense.repId).map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select><textarea className="pr-input mt-2" aria-label="Reassignment reason" placeholder="Reason for reassignment" value={reason} onChange={e=>setReason(e.target.value)}/><Button disabled={!reviewer||reason.trim().length<10} loading={reassign.isPending} onClick={()=>reassign.mutate()}>Reassign current stage</Button>{reassign.error&&<p role="alert">{reassign.error.message}</p>}</details>}

        <div className="grid gap-3 sm:grid-cols-2">
          <Detail label="Submitter" value={expense.rep} />
          <Detail label="Status" value={<Badge tone={statusMap[expense.status].tone}>{expense.status==='rejected'&&expense.approvalHistory?.at(-1)?.action==='information_requested'?'More information needed':statusMap[expense.status].label}</Badge>} />
          {expense.status==='rejected'&&expense.approvalHistory?.at(-1)?.action==='information_requested'&&<p className="col-span-2 rounded-lg border p-3" role="status">More information requested: {expense.approverComment}. Update the claim and resubmit. Approval restarts from the reporting manager.</p>}
          {expense.approvalRoute&&<div className="col-span-2 rounded-lg border p-3 space-y-2"><strong>Approval sequence</strong>{expense.approvalRoute.stages.map((step,i)=><p key={step.stage}>{step.stage}: {step.name}: {i<(expense.approvalStage??0)?'Completed':i===(expense.approvalStage??0)&&isPending?'Awaiting review':'Upcoming'}</p>)}{expense.approvalHistory?.map((h,i)=><p className="text-xs" key={i}>Revision {h.revision}: {h.action} {h.stages.join(', ')} - {new Date(h.at).toLocaleString()} {h.comment}</p>)}</div>}
          {expense.payment&&<Detail label="Payment" value={<span style={{color:expense.payment.state==='held'?'var(--pr-warning-600)':undefined}}>{expense.payment.label}</span>} />}
          {expense.payrollStatus&&<div className="col-span-2 rounded-lg border p-3"><strong>HRMS delivery / payment</strong><p>{expense.payrollStatus.status} {expense.payrollStatus.lastErrorCode?.replaceAll('_',' ')}</p>{expense.payrollStatus.financialState!=null&&<pre className="text-xs whitespace-pre-wrap">{JSON.stringify(expense.payrollStatus.financialState,null,2)}</pre>}</div>}
          <Detail label="Category" value={expense.category} />
          <Detail label="Amount" value={<span className="tabular-nums font-semibold">{formatINR(expense.amount)}</span>} />
          <Detail label="Expense date" value={fmtDate(expense.date)} />
          <Detail label="Doctor / visit" value={expense.doctorName ?? "Not linked"} />
          {expense.city && <Detail label="City" value={expense.city} />}
        </div>

        {expense.notes && (
          <div className="rounded-(--pr-radius-md) border p-4" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
            <div className="text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: "var(--pr-text-muted)" }}>Notes</div>
            <p className="mt-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>{expense.notes}</p>
          </div>
        )}

        {expense.approverComment && expense.status === "rejected" && (
          <div className="flex gap-3 rounded-(--pr-radius-md) border p-4" style={{ borderColor: "var(--pr-danger-300, var(--pr-border))", background: "color-mix(in srgb, var(--pr-danger-500) 6%, transparent)" }}>
            <AlertCircle size={16} className="mt-0.5 shrink-0" style={{ color: "var(--pr-danger-500)" }} />
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-danger-500)" }}>Rejection reason</div>
              <p className="mt-1 text-sm" style={{ color: "var(--pr-text-primary)" }}>{expense.approverComment}</p>
            </div>
          </div>
        )}

        {expense.approverComment && expense.status === "approved" && (
          <div className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
            <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Manager comment</div>
            <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>{expense.approverComment}</p>
          </div>
        )}
        {expense.withdrawalReason && (
          <div className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
            <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>Withdrawal reason</div>
            <p className="mt-1 text-sm">{expense.withdrawalReason}</p>
          </div>
        )}

        {/* Receipt */}
        {expense.receiptUrl && (
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.14em] mb-2" style={{ color: "var(--pr-text-muted)" }}>Receipt</div>
            <ReceiptView expenseId={expense.id} receiptUrl={expense.receiptUrl} />
          </div>
        )}

        {/* Comment box for managers actioning */}
        {canApprove && isPending && (
          <div>
            <label htmlFor="approver-comment" className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: "var(--pr-text-muted)" }}>
              Comment (optional)
            </label>
            <textarea
              id="approver-comment"
              className="pr-input min-h-20 w-full"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Add a note for the rep…"
            />
          </div>
        )}
        {isOwnPending && (
          <div>
            <label htmlFor="withdraw-reason" className="block text-xs font-semibold uppercase tracking-wider mb-1.5" style={{ color: "var(--pr-text-muted)" }}>Withdrawal reason *</label>
            <textarea id="withdraw-reason" className="pr-input min-h-20 w-full" value={withdrawReason} onChange={(e) => setWithdrawReason(e.target.value)} placeholder="Why are you withdrawing this claim?" />
          </div>
        )}
      </div>
    </RightDrawer>
  );
}

/* ── Detail cell ─────────────────────────────────────────────────────────── */

function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
      <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className="mt-1 text-sm font-medium">{value}</div>
    </div>
  );
}

/* ── Submit / Edit modal ─────────────────────────────────────────────────── */

function SubmitExpenseModal({
  expense,
  onClose,
  onSaved,
}: {
  expense: Expense | null;
  onClose: () => void;
  onSaved: (updated: Expense | null) => void;
}) {
  const isEdit = expense !== null;
  const today = new Date().toISOString().slice(0, 10);
  const [category, setCategory] = useState(isEdit ? expense.category.toLowerCase() : "travel_fares");
  const [amount, setAmount] = useState(isEdit ? String(expense.amount) : "");
  const [date, setDate] = useState(isEdit ? expense.date : today);
  const [notes, setNotes] = useState(isEdit ? (expense.notes ?? "") : "");
  const [amountError, setAmountError] = useState("");
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");

  // Existing receipts live behind an auth-gated route, not a direct link —
  // fetch it as a blob to preview, same reason as ReceiptView above.
  useEffect(() => {
    if (!isEdit || !expense.receiptUrl) return;
    let revoke: string | null = null;
    let cancelled = false;
    fetchExpenseReceiptBlobUrl(expense.id)
      .then((url) => {
        if (cancelled) { URL.revokeObjectURL(url); return; }
        revoke = url;
        setReceiptPreview(url);
      })
      .catch(() => { /* best-effort preview; upload form still works without it */ });
    return () => {
      cancelled = true;
      if (revoke) URL.revokeObjectURL(revoke);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, expense?.id]);

  // Blob URLs carry no filename, so image-vs-PDF has to be decided from the
  // source instead of sniffing receiptPreview's own (always "blob:") string.
  const previewIsImage = receiptFile
    ? receiptFile.type.startsWith("image/") || /\.(jpe?g|png|webp|gif)$/i.test(receiptFile.name)
    : Boolean(isEdit && expense?.receiptUrl && /\.(jpe?g|png|webp|gif)$/i.test(expense.receiptUrl));

  function validateAmount(v: string) {
    const n = Number(v);
    if (!v || n <= 0) { setAmountError("Enter a valid amount"); return false; }
    if (n > 100_000) { setAmountError("Cannot exceed ₹1,00,000 per claim"); return false; }
    setAmountError("");
    return true;
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { setUploadError("File must be under 5 MB"); return; }
    setUploadError("");
    setReceiptFile(file);
    setReceiptPreview(URL.createObjectURL(file));
  }

  const mut = useMutation({
    mutationFn: async () => {
      let receiptUrl: string | undefined;

      if (receiptFile) {
        setUploading(true);
        try {
          receiptUrl = (await uploadExpenseReceipt(receiptFile)).receiptUrl;
        } finally {
          setUploading(false);
        }
      }

      return isEdit
        ? editExpense(expense.id, { resubmit:['rejected','withdrawn'].includes(expense.status),expectedRevision:expense.approvalRevision??1,category, amount: Number(amount), date, notes: notes.trim() || undefined, receiptUrl })
        : createExpense({ category, amount: Number(amount), date, notes: notes.trim() || undefined, receiptUrl });
    },
    onSuccess: (result) => onSaved(result ?? null),
  });

  function handleSubmit() {
    if (!validateAmount(amount) || !date) return;
     if(category==='travel_fares'&&(!notes.trim()||(!receiptFile&&!expense?.receiptUrl))){setUploadError('Travel tickets & fares requires a receipt and business purpose.');return;}
    mut.mutate();
  }

  const isBusy = mut.isPending || uploading;
  const canSubmit = Number(amount) > 0 && Number(amount) <= 100_000 && !!date && !amountError;

  return (
    <Modal
      open
      onClose={onClose}
      title={isEdit ? "Edit expense claim" : "Submit expense claim"}
      description={isEdit ? "Update the pending claim details." : "Create a pending claim for manager approval."}
      maxWidth={520}
    >
      <div className="space-y-4">
        <p className="text-sm">Use Travel tickets &amp; fares for actual bills with a receipt and business purpose. Claim kilometres in Travel by payroll period.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Category" htmlFor="expense-category">
            <select
              id="expense-category"
              className="pr-input capitalize"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {category==='travel'&&<option value="travel">Travel (legacy; requires overlap review)</option>}{EXPENSE_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c==='travel_fares'?'Travel tickets & fares':c==='misc'?'Other':c.charAt(0).toUpperCase() + c.slice(1)}</option>
              ))}
            </select>
          </Field>
          <Field label="Amount (₹)" htmlFor="expense-amount" required error={amountError || null}>
            <input
              id="expense-amount"
              className="pr-input"
              type="number"
              min={1}
              max={100000}
              value={amount}
              onChange={(e) => { setAmount(e.target.value); validateAmount(e.target.value); }}
              placeholder="1250"
            />
          </Field>
          <Field label="Date" htmlFor="expense-date" required>
            <input
              id="expense-date"
              className="pr-input"
              type="date"
              value={date}
              max={today}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
        </div>

        <Field label={category==='travel_fares'?'Business purpose':'Notes'} required={category==='travel_fares'} htmlFor="expense-notes">
          <textarea
            id="expense-notes"
            className="pr-input min-h-24"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Brief claim context — restaurant name, trip purpose, etc."
          />
        </Field>

        {/* Receipt upload */}
        <div>
          <div className="text-sm font-medium mb-2">Receipt <span className="text-xs font-normal" style={{ color: "var(--pr-text-muted)" }}>(optional · JPG, PNG, PDF · max 5 MB)</span></div>
          {receiptPreview ? (
            <div className="space-y-2">
              {previewIsImage ? (
                <img src={receiptPreview} alt="Receipt preview" className="w-full max-h-48 object-contain rounded-(--pr-radius-md) border" style={{ borderColor: "var(--pr-border)" }} />
              ) : (
                <div className="flex items-center gap-2 rounded-(--pr-radius-md) border px-3 py-2.5 text-sm" style={{ borderColor: "var(--pr-border)" }}>
                  <Paperclip size={14} style={{ color: "var(--pr-text-muted)" }} />
                  <span className="truncate" style={{ color: "var(--pr-text-secondary)" }}>{receiptFile?.name ?? "Attached receipt"}</span>
                </div>
              )}
              <button
                type="button"
                onClick={() => { setReceiptFile(null); setReceiptPreview(null); setUploadError(""); }}
                className="text-xs"
                style={{ color: "var(--pr-danger-500)" }}
              >
                Remove receipt
              </button>
            </div>
          ) : (
            <label className="flex cursor-pointer items-center gap-2 rounded-(--pr-radius-md) border border-dashed px-4 py-3 text-sm transition-colors hover:bg-(--pr-surface-raised)" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
              <Paperclip size={14} />
              Attach bill / receipt
              <input type="file" accept="image/*,.pdf" className="sr-only" onChange={handleFileChange} />
            </label>
          )}
          {uploadError && <p className="mt-1 text-xs" style={{ color: "var(--pr-danger-500)" }}>{uploadError}</p>}
          {uploading && <p className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>Uploading receipt…</p>}
        </div>

        {mut.isError && <FormError message={mut.error instanceof Error && mut.error.message ? mut.error.message : "Could not save the expense claim. Please try again."} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button magnetic shine disabled={!canSubmit || isBusy} loading={isBusy} onClick={handleSubmit}>
            <Send size={14} /> {isEdit ? "Save changes" : "Submit"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
