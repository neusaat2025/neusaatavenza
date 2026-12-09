"use client";

import { usePermStore } from "@/stores/permStore";
import Link from "next/link";
import { quantitySummary,quantityText } from '@/lib/product-units';
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  X,
  CheckCircle2,
  XCircle,
  MapPin,
  User2,
  Package,
  FileText,
  Calendar,
  Pencil,
  Send,
  Users,
  AlertTriangle,
  Clock,
} from "lucide-react";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useAuthStore } from "@/stores/authStore";
import {
  fetchDcrDetail,
  approveDcr,
  rejectDcr,
  submitDcr,
  submitDcrAmendment,
  approveDcrAmendment,
  rejectDcrAmendment,
  editDcr,
  reassignDcr,
  fetchDcrReviewers,
  fetchTeam,
  type DcrDetail,
} from "@/lib/api";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { Modal } from "@/components/ui/Modal";
import { Field } from "@/components/ui/Field";
import { duration, seconds } from "@/lib/tokens";

type Tab = "overview" | "activity" | "expenses";

interface Props {
  dcrId: string | null;
  onClose: () => void;
}

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "activity", label: "Activity" },
  { id: "expenses", label: "Expenses" },
];

const statusTone: Record<string, "info" | "success" | "danger" | "warning"> = {
  draft: "warning",
  submitted: "info",
  approved: "success",
  rejected: "danger",
};

const fmtINR = (n: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(n);

const fmtDate = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

export function DCRDrawer({ dcrId, onClose }: Props) {
  const open = dcrId !== null;
  const ref = useRef<HTMLElement>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [comment, setComment] = useState("");
  const [showEdit, setShowEdit] = useState(false);
  const [showReassign, setShowReassign] = useState(false);
  const [reassignReviewerId, setReassignReviewerId] = useState("");
  const [reassignReason, setReassignReason] = useState("");
  const [editVisits, setEditVisits] = useState(0);
  const [editJointIds, setEditJointIds] = useState<string[]>([]);
  const [editHasDeviation, setEditHasDeviation] = useState(false);
  const [editDeviationReason, setEditDeviationReason] = useState("");
  const role = useAuthStore((s) => s.user?.role);
  const userId = useAuthStore((s) => s.user?.id);
  const qc = useQueryClient();
  const handleClose = useCallback(() => {
    setShowEdit(false);
    onClose();
  }, [onClose]);

  useFocusTrap(ref as React.RefObject<HTMLElement>, open && !showEdit, handleClose);

  useEffect(() => {
    if (open) {
      setTab("overview");
      setComment("");
      setShowEdit(false);
    }
  }, [dcrId, open]);

  const { data, isLoading } = useQuery<DcrDetail>({
    queryKey: ["dcr", dcrId],
    queryFn: () => fetchDcrDetail(dcrId as string),
    enabled: open,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (data) {
      setEditVisits(data.visitsCount);
      setEditJointIds(data.jointWith.map((t) => t.id));
      setEditHasDeviation(data.hasDeviation);
      setEditDeviationReason(data.deviationReason ?? "");
    }
  }, [data]);

  const teamQ = useQuery({
    queryKey: ["team", "dcr-joint"],
    queryFn: fetchTeam,
    enabled: open && (showEdit || showReassign),
    staleTime: 5 * 60_000,
  });
  const reviewersQ = useQuery({
    queryKey: ["dcr", "eligible-reviewers"],
    queryFn: fetchDcrReviewers,
    enabled: open && showReassign,
    staleTime: 60_000,
  });

  const approve = useMutation({
    mutationFn: () => approveDcr(dcrId as string, comment || undefined, data?.workflowVersion),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dcr"] });
      handleClose();
    },
  });

  const reject = useMutation({
    mutationFn: () => rejectDcr(dcrId as string, comment || undefined, data?.workflowVersion),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dcr"] });
      handleClose();
    },
  });

  const submit = useMutation({
    mutationFn: () => submitDcr(dcrId as string, data?.workflowVersion),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dcr"] });
      handleClose();
    },
  });

  const activeAmendment = data?.amendments?.find((item) => ["draft", "rejected", "submitted"].includes(item.status));
  const submitAmendment = useMutation({
    mutationFn: () => submitDcrAmendment(dcrId as string, activeAmendment!.revision),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dcr", dcrId] }),
  });
  const approveAmendment = useMutation({
    mutationFn: () => approveDcrAmendment(dcrId as string, activeAmendment!.revision, comment || undefined),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["dcr"] }); setComment(""); },
  });
  const rejectAmendment = useMutation({
    mutationFn: () => rejectDcrAmendment(dcrId as string, activeAmendment!.revision, comment || undefined),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["dcr"] }); setComment(""); },
  });

  const edit = useMutation({
    mutationFn: () => editDcr(dcrId as string, {
      visitsCount: editVisits,
      jointWithIds: editJointIds,
      isJointWork: editJointIds.length > 0,
      hasDeviation: editHasDeviation,
      deviationReason: editHasDeviation ? (editDeviationReason.trim() || null) : null,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dcr", dcrId] });
      setShowEdit(false);
    },
  });

  const reassign = useMutation({
    mutationFn: () => reassignDcr(dcrId as string, reassignReviewerId, reassignReason.trim(), data!.workflowVersion),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dcr"] });
      setShowReassign(false);
      setReassignReviewerId("");
      setReassignReason("");
    },
  });

  /**
   * Whether *this* report is this person's to decide.
   *
   * Holding the manager role is not the test. A report is addressed to one
   * person -- the submitter's immediate manager -- and stays with them until
   * they decide it or hand it up a level. A manager two rungs above can see the
   * report and is still not the one deciding it.
   *
   * This used to be the role check alone, so the drawer offered Approve and
   * Reject on every submitted report to every manager, and the server refused
   * them. Administrators route stuck reports but do not decide them.
   */
  const canApprove = data?.allowedActions.includes("approve") === true;
  const isPending = data?.status === "submitted";
  const isOwnDraft = data?.allowedActions.includes("submit") === true;
  const isOwnAmendmentDraft = data?.rep.id === userId && !!activeAmendment && ["draft", "rejected"].includes(activeAmendment.status);
  const canApproveAmendment = !!activeAmendment && activeAmendment.status === "submitted" &&
    role === "manager" && (activeAmendment.currentApproverId === userId || data?.allowedActions.includes("approve_amendment"));

  return (
    <>
      <AnimatePresence>
        {open && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: seconds(duration.fast) }}
              onPointerDown={(event) => {
                event.currentTarget.style.pointerEvents = "none";
              }}
              onClick={handleClose}
              className="fixed inset-0 z-50 bg-black/50"
              style={{ pointerEvents: open ? "auto" : "none" }}
              aria-hidden
            />
            <motion.aside
              ref={ref}
              initial={{ x: 480 }}
              animate={{ x: 0 }}
              exit={{ x: 480 }}
              transition={{ type: "spring", stiffness: 360, damping: 32 }}
              className="fixed top-0 right-0 bottom-0 z-50 w-full sm:w-120 flex flex-col"
              style={{ background: "var(--pr-surface)", pointerEvents: open ? "auto" : "none" }}
              aria-label="DCR details"
              role="dialog"
              aria-modal="true"
            >
              {/* Header */}
              <div
                className="flex items-center justify-between px-5 h-14 border-b shrink-0"
                style={{ borderColor: "var(--pr-border)" }}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <FileText size={18} style={{ color: "var(--pr-brand-600)" }} />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">
                      {data
                        ? `DCR · ${fmtDate(data.visit?.scheduledAt ?? data.date)}`
                        : "DCR"}
                    </div>
                    {data && (
                      <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                        <Link
                          href="/team"
                          tabIndex={-1}
                          className="hover:underline"
                          style={{ color: "var(--pr-brand-600)" }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {data.rep.name}
                        </Link>
                      </div>
                    )}
                  </div>
                  {data && (
                    <Badge tone={statusTone[data.status] ?? "neutral"}>
                      {data.status.charAt(0).toUpperCase() + data.status.slice(1)}
                    </Badge>
                  )}
                  {data?.autoSubmittedAt && (
                    <span title="The rep did not submit this day; it was submitted automatically the next morning.">
                      <Badge tone="neutral">Auto-submitted</Badge>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={handleClose}
                  className="p-2 rounded-md hover:bg-(--pr-surface-raised)"
                >
                  <X size={18} />
                </button>
              </div>

              {data?.blockingReason === "FIELD_DAY_ACTIVE" && (
                <div
                  className="mx-5 mt-4 rounded-lg border px-4 py-3 text-sm"
                  style={{ borderColor: "var(--pr-warning)", background: "color-mix(in srgb, var(--pr-warning) 10%, transparent)" }}
                >
                  Complete the active visit and check out in the mobile app before submitting this DCR.
                </div>
              )}

              {/* Tabs */}
              <div
                role="tablist"
                aria-label="DCR sections"
                className="flex border-b shrink-0"
                style={{ borderColor: "var(--pr-border)" }}
              >
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.id}
                    onClick={() => setTab(t.id)}
                    className="relative flex-1 px-4 py-3 text-sm font-medium transition-colors"
                    style={{
                      color:
                        tab === t.id
                          ? "var(--pr-brand-600)"
                          : "var(--pr-text-secondary)",
                    }}
                  >
                    {t.label}
                    {tab === t.id && (
                      <span
                        className="absolute left-3 right-3 -bottom-px h-0.5"
                        style={{ background: "var(--pr-brand-500)" }}
                      />
                    )}
                  </button>
                ))}
              </div>

              {/* Body */}
              <div className="flex-1 overflow-y-auto p-5">
                {isLoading || !data ? (
                  <div className="space-y-3">
                    <Skeleton className="h-6 w-40" />
                    <Skeleton className="h-20 w-full" />
                    <Skeleton className="h-20 w-full" />
                  </div>
                ) : (
                  <motion.div
                    key={tab}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: seconds(duration.fast) }}
                  >
                    {tab === "overview" && <OverviewTab data={data} />}
                    {tab === "activity" && <ActivityTab data={data} />}
                    {tab === "expenses" && <ExpensesTab data={data} />}
                  </motion.div>
                )}
              </div>

              {/* Comment zone — shown only when a manager can action a submitted DCR */}
              {(canApprove && isPending || canApproveAmendment) && (
                <div
                  className="px-5 py-3 border-t space-y-1.5 shrink-0"
                  style={{ borderColor: "var(--pr-border)" }}
                >
                  <label
                    htmlFor="dcr-approver-comment"
                    className="block text-xs uppercase tracking-wider"
                    style={{ color: "var(--pr-text-muted)" }}
                  >
                    Comment (optional)
                  </label>
                  <textarea
                    id="dcr-approver-comment"
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    rows={2}
                    className="w-full rounded-md px-3 py-2 text-sm border focus:outline-none focus:ring-2"
                    style={{
                      borderColor: "var(--pr-border)",
                      background: "var(--pr-surface-raised)",
                      color: "var(--pr-text-primary)",
                    }}
                    placeholder="Notes shared with the rep on approval/rejection…"
                  />
                </div>
              )}

              {/* Footer actions */}
              {(submit.error || submitAmendment.error || approveAmendment.error || rejectAmendment.error) && (
                <div className="border-t px-5 py-2 text-sm" style={{ borderColor: "var(--pr-border)", color: "var(--pr-danger)" }}>
                  {(submit.error ?? submitAmendment.error ?? approveAmendment.error ?? rejectAmendment.error)?.message}
                </div>
              )}
              <div
                className="border-t px-5 py-3 flex items-center justify-between gap-3 shrink-0"
                style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
              >
                <Button variant="ghost" onClick={handleClose}>
                  Close
                </Button>
                <div className="flex items-center gap-2">
                  {isOwnDraft && (
                    <>
                      <Button variant="secondary" onClick={() => setShowEdit(true)}>
                        <Pencil size={14} /> Edit
                      </Button>
                      <Button
                        variant="primary"
                        shine
                        onClick={() => submit.mutate()}
                        loading={submit.isPending}
                        disabled={submit.isPending}
                      >
                        <Send size={14} /> Submit
                      </Button>
                    </>
                  )}
                  {isOwnAmendmentDraft && (
                    <Button variant="primary" onClick={() => submitAmendment.mutate()} loading={submitAmendment.isPending}>
                      <Send size={14} /> Submit amendment {activeAmendment!.revision}
                    </Button>
                  )}
                  {canApprove && isPending && (
                    <>
                      <Button
                        variant="secondary"
                        onClick={() => reject.mutate()}
                        disabled={reject.isPending || approve.isPending}
                        loading={reject.isPending}
                      >
                        <XCircle size={14} /> Reject
                      </Button>
                      <Button
                        variant="primary"
                        onClick={() => approve.mutate()}
                        disabled={approve.isPending || reject.isPending}
                        loading={approve.isPending}
                        shine
                      >
                        <CheckCircle2 size={14} /> Approve
                      </Button>
                    </>
                  )}
                  {data?.allowedActions.includes("reassign") && (
                    <Button variant="primary" onClick={() => setShowReassign(true)}>
                      <Users size={14} /> Assign reviewer
                    </Button>
                  )}
                  {canApproveAmendment && (
                    <>
                      <Button variant="secondary" onClick={() => rejectAmendment.mutate()} loading={rejectAmendment.isPending}>
                        <XCircle size={14} /> Return amendment
                      </Button>
                      <Button variant="primary" onClick={() => approveAmendment.mutate()} loading={approveAmendment.isPending}>
                        <CheckCircle2 size={14} /> Approve amendment
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      {/* Edit draft modal */}
      <Modal
        open={showEdit}
        onClose={() => setShowEdit(false)}
        title="Edit Draft DCR"
      >
        <div className="space-y-5">
          <Field label="Visits count" htmlFor="edit-visits">
            <input
              id="edit-visits"
              type="number"
              min={0}
              value={editVisits}
              onChange={(e) => setEditVisits(Number(e.target.value))}
              className="w-full rounded-md border px-3 py-2 text-sm focus:outline-none focus:ring-2"
              style={{
                borderColor: "var(--pr-border)",
                background: "var(--pr-surface)",
                color: "var(--pr-text-primary)",
              }}
            />
          </Field>

          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
              <Users size={14} style={{ color: "var(--pr-text-muted)" }} /> Joint work
            </div>
            <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
              Select teammates who worked this day with you. The DCR becomes visible to their reporting chain too.
            </p>
            <div className="max-h-40 overflow-y-auto rounded-md border divide-y" style={{ borderColor: "var(--pr-border)" }}>
              {teamQ.isLoading && <div className="px-3 py-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>Loading teammates…</div>}
              {!teamQ.isLoading && (teamQ.data ?? []).filter((m) => m.id !== userId).length === 0 && (
                <div className="px-3 py-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>No teammates available.</div>
              )}
              {(teamQ.data ?? []).filter((m) => m.id !== userId).map((m) => (
                <label key={m.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-(--pr-brand-500)"
                    checked={editJointIds.includes(m.id)}
                    onChange={(e) =>
                      setEditJointIds((prev) =>
                        e.target.checked ? [...prev, m.id] : prev.filter((id) => id !== m.id),
                      )
                    }
                  />
                  <span style={{ color: "var(--pr-text-primary)" }}>{m.name}</span>
                  {m.territory && <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>· {m.territory}</span>}
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium cursor-pointer" style={{ color: "var(--pr-text-primary)" }}>
              <input
                type="checkbox"
                className="accent-(--pr-brand-500)"
                checked={editHasDeviation}
                onChange={(e) => setEditHasDeviation(e.target.checked)}
              />
              <AlertTriangle size={14} style={{ color: "var(--pr-warning)" }} /> Deviated from the approved tour plan
            </label>
            {editHasDeviation && (
              <Field label="Reason for deviation" htmlFor="edit-deviation">
                <textarea
                  id="edit-deviation"
                  rows={3}
                  value={editDeviationReason}
                  onChange={(e) => setEditDeviationReason(e.target.value)}
                  className="w-full rounded-md border px-3 py-2 text-sm focus:outline-none focus:ring-2"
                  style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", color: "var(--pr-text-primary)" }}
                  placeholder="Explain why the actual visits differed from the plan…"
                />
              </Field>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setShowEdit(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => edit.mutate()}
              loading={edit.isPending}
              disabled={edit.isPending || (editHasDeviation && !editDeviationReason.trim())}
              shine
            >
              Save
            </Button>
          </div>
        </div>
      </Modal>
      <Modal open={showReassign} onClose={() => setShowReassign(false)} title="Assign DCR reviewer" maxWidth={440} protectUnsaved>
        <div className="space-y-4">
          <Field label="Eligible manager">
            <select className="pr-input" value={reassignReviewerId} onChange={(event) => setReassignReviewerId(event.target.value)}>
              <option value="">Select manager</option>
              {(reviewersQ.data ?? []).filter((member) => member.id !== data?.rep.id).map((member) => <option key={member.id} value={member.id}>{member.name}{member.designation ? ` · ${member.designation}` : ""}</option>)}
            </select>
          </Field>
          <Field label="Reason">
            <textarea className="pr-input min-h-24" value={reassignReason} onChange={(event) => setReassignReason(event.target.value)} placeholder="Why is this report being reassigned?" />
          </Field>
          {reassign.error && <p className="text-sm" style={{ color: "var(--pr-danger)" }}>{reassign.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setShowReassign(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => reassign.mutate()} loading={reassign.isPending} disabled={!reassignReviewerId || reassignReason.trim().length < 5 || reassign.isPending}>Assign</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/* ---------- Tabs ---------- */

function Row({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof MapPin;
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 py-2">
      <Icon
        size={15}
        className="mt-0.5 shrink-0"
        style={{ color: "var(--pr-text-muted)" }}
      />
      <div className="min-w-0 flex-1">
        <div
          className="text-xs uppercase tracking-wider"
          style={{ color: "var(--pr-text-muted)" }}
        >
          {label}
        </div>
        <div className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
          {value}
        </div>
      </div>
    </div>
  );
}

function OverviewTab({ data }: { data: DcrDetail }) {
  const day = data.day;
  // Samples, orders, RCPA and e-detailing are Pro features: left out when the
  // company's plan does not include them.
  const can = usePermStore((st) => st.can);
  const canSamples = can("samples");
  const canOrders = can("orders") || can("secondary_orders");
  const canRcpa = can("rcpa");
  if (day) return (
    <div className="space-y-5">
      <Section title="Workflow">
        <Row icon={Calendar} label="Status" value={data.status === "draft" ? "Ready to submit" : data.status === "submitted" ? "Awaiting manager review" : data.status === "rejected" ? "Returned for correction" : "Approved"} />
        {data.submissionDueAt && <Row icon={Clock} label="Submission deadline" value={new Date(data.submissionDueAt).toLocaleString("en-IN")} />}
        {data.submissionSource && <Row icon={Send} label="Submission method" value={data.submissionSource === "automatic" ? "Automatic at cutoff" : "Submitted by rep"} />}
        <Row icon={User2} label="Current reviewer" value={data.currentReviewer?.name ?? (data.status === "submitted" ? "Unassigned · Admin routing required" : "—")} />
      </Section>
      {day.integrity?.reviewRequired && <Section title="Integrity warnings">
        <div className="rounded-md border p-3 text-sm" style={{ borderColor: "var(--pr-warning)", background: "var(--pr-warning-subtle)" }}>
          {day.integrity.warningCount} visit{day.integrity.warningCount === 1 ? "" : "s"} require manager review. Highest integrity score: {day.integrity.maxFraudScore}.
        </div>
      </Section>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Tile label="Planned" value={day.counts.plannedStops} />
        <Tile label="Completed planned" value={day.counts.completedPlanned ?? day.counts.completed} tone="var(--pr-success-500)" />
        <Tile label="Additional" value={day.counts.completedAdditional ?? day.counts.additional} tone="var(--pr-brand-500)" />
        <Tile label="Missed" value={day.counts.missed} tone="var(--pr-danger-500)" />
        <Tile label="Not attempted" value={day.counts.notAttempted} tone="var(--pr-warning-500)" />
      </div>
      {day.session && <Section title="Field attendance">
        <Row icon={Calendar} label="Check-in / checkout" value={`${fmtDate(day.session.checkInAt)} · ${day.session.checkOutAt ? fmtDate(day.session.checkOutAt) : "not checked out"}`} />
        <Row icon={MapPin} label="Distance / duration" value={`${day.session.distanceKm} km · ${day.session.minutesWorked} minutes`} />
      </Section>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {canSamples && <Tile label="Samples" value={quantitySummary(day.samples.map(sample => ({quantity:sample.quantity,product:sample.unitSnapshot})))} />}
        {canOrders && <Tile label="Orders" value={day.orders.length} />}
        {canRcpa && <Tile label="RCPA" value={day.rcpa.length} />}
        <Tile label="Expenses" value={`₹${day.expenseTotal.toLocaleString("en-IN")}`} />
      </div>
      {day.gaps.length > 0 && <Section title="Review reasons">
        <ul className="list-disc space-y-1 pl-5 text-sm">{day.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>
      </Section>}
      {(data.amendments?.length ?? 0) > 0 && <Section title="Late-visit amendments">
        <div className="space-y-2">
          {data.amendments!.map((amendment) => (
            <div key={amendment.id} className="rounded-md border p-3" style={{ borderColor: "var(--pr-border)" }}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">Revision {amendment.revision} · {amendment.visitIds.length} visit{amendment.visitIds.length === 1 ? "" : "s"}</span>
                <Badge tone={statusTone[amendment.status] ?? "neutral"}>{amendment.status.replaceAll("_", " ")}</Badge>
              </div>
              {amendment.decisionComment && <p className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>{amendment.decisionComment}</p>}
            </div>
          ))}
        </div>
      </Section>}
      {(data.postSubmissionActivity?.length ?? 0) > 0 && <Section title="Waiting for amendment">
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          {data.postSubmissionActivity!.length} late visit{data.postSubmissionActivity!.length === 1 ? " is" : "s are"} kept outside the approved revision until its amendment is approved.
        </p>
      </Section>}
      <Row icon={User2} label="Representative" value={data.rep.name} />
      <Row icon={Calendar} label="Decision" value={`${data.status}${data.approverComment ? ` · ${data.approverComment}` : ""}`} />
    </div>
  );
  const v = data.visit;
  return (
    <div>
      <Row
        icon={Calendar}
        label="Visit date"
        value={fmtDate(v?.scheduledAt ?? data.date)}
      />
      <Row
        icon={User2}
        label="Doctor"
        value={
          v ? (
            <>
              <div className="font-medium">{v.doctor.name}</div>
              <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                {v.doctor.specialty} · {v.doctor.city}
              </div>
            </>
          ) : (
            "—"
          )
        }
      />
      <Row icon={User2} label="Rep" value={data.rep.name} />
      {data.isJointWork && data.jointWith.length > 0 && (
        <Row
          icon={Users}
          label="Joint work with"
          value={
            <div className="flex flex-wrap gap-1.5">
              {data.jointWith.map((t) => (
                <Badge key={t.id} tone="info">{t.name}</Badge>
              ))}
            </div>
          }
        />
      )}
      {data.hasDeviation && (
        <Row
          icon={AlertTriangle}
          label="Tour plan deviation"
          value={
            <div>
              <Badge tone="warning">Deviated from plan</Badge>
              {data.deviationReason && (
                <div className="mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>{data.deviationReason}</div>
              )}
            </div>
          }
        />
      )}
      <Row
        icon={MapPin}
        label="Location"
        value={
          v?.latitude != null && v?.longitude != null
            ? `${v.latitude.toFixed(4)}, ${v.longitude.toFixed(4)}`
            : v?.doctor.city ?? "—"
        }
      />
      {canSamples && <div className="mt-4">
        <div className="flex items-center gap-2 mb-2">
          <Package size={14} style={{ color: "var(--pr-text-muted)" }} />
          <div
            className="text-xs uppercase tracking-wider"
            style={{ color: "var(--pr-text-muted)" }}
          >
            Samples
          </div>
        </div>
        {(v?.samples ?? []).length === 0 ? (
          <div className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            No samples logged.
          </div>
        ) : (
          <ul className="space-y-1.5">
            {v!.samples.map((s) => (
              <li
                key={s.id}
                className="flex items-center justify-between text-sm rounded-md px-3 py-2"
                style={{ background: "var(--pr-surface-raised)" }}
              >
                <span>{s.product.name}</span>
                <span style={{ color: "var(--pr-text-secondary)" }}>
                  {quantityText(s.quantity,s.unitSnapshot)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>}
      <div className="mt-5">
        <div
          className="text-xs uppercase tracking-wider mb-1"
          style={{ color: "var(--pr-text-muted)" }}
        >
          Notes
        </div>
        <div
          className="text-sm whitespace-pre-wrap"
          style={{ color: "var(--pr-text-primary)" }}
        >
          {v?.notes ?? "—"}
        </div>
      </div>
    </div>
  );
}

const ENTITY_LABEL: Record<string, string> = {
  doctor: "Doctor", chemist: "Chemist", stockist: "Stockist", farm: "Farm",
};
const ENTITY_TONE: Record<string, "info" | "brand" | "neutral" | "success"> = {
  doctor: "info", chemist: "brand", stockist: "neutral", farm: "success",
};
const VISIT_TONE: Record<string, "success" | "brand" | "info" | "danger"> = {
  completed: "success", in_progress: "brand", planned: "info", missed: "danger",
};

function Tile({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className="rounded-(--pr-radius-md) px-3 py-2"
      style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
      <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums" style={{ color: tone ?? "var(--pr-text-primary)" }}>{value}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>{title}</div>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

/**
 * The day itself.
 *
 * This tab used to synthesise two entries: "Visit completed", read from a legacy
 * per-visit link that is null on every day-level report, and "DCR submitted"
 * from `createdAt`. It described a shape the data has not had for a long time,
 * which is why the screen looked empty.
 */
function ActivityTab({ data }: { data: DcrDetail }) {
  const day = data.day;
  const canDetailing = usePermStore((st) => st.can("detailing"));
  const visits = day?.visits ?? [];

  return (
    <div className="space-y-5">
      {day?.session && (
        <div className="rounded-(--pr-radius-md) p-3 text-sm"
          style={{ background: "var(--pr-surface-raised)", border: "1px solid var(--pr-border)" }}>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <span><strong>In</strong> {fmtDate(day.session.checkInAt)}</span>
            <span><strong>Out</strong> {day.session.checkOutAt ? fmtDate(day.session.checkOutAt) : "not yet"}</span>
            <span><strong>{day.session.distanceKm} km</strong> travelled</span>
            <span>{Math.round(day.session.minutesWorked / 60)}h in the field</span>
          </div>
        </div>
      )}

      {day && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <Tile label="Planned" value={day.counts.plannedStops} />
          <Tile label="Completed" value={day.counts.completed} tone="var(--pr-success-500)" />
          <Tile label="Additional" value={day.counts.additional} tone="var(--pr-brand-500)" />
          <Tile label="Missed" value={day.counts.missed} tone="var(--pr-danger-500)" />
          <Tile label="Not attempted" value={day.counts.notAttempted} tone="var(--pr-warning-500)" />
        </div>
      )}

      {(day?.gaps.length ?? 0) > 0 && (
        <div className="rounded-(--pr-radius-md) p-3 text-sm"
          style={{ background: "color-mix(in srgb, var(--pr-warning-500) 10%, transparent)" }}>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--pr-warning-500)" }}>
            Needs attention
          </div>
          <ul className="list-disc space-y-0.5 pl-4">
            {day!.gaps.map((g) => <li key={g}>{g}</li>)}
          </ul>
        </div>
      )}

      {visits.length === 0 ? (
        <div className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          No visits recorded on this day.
        </div>
      ) : (
        <ol className="relative space-y-3 border-l pl-5" style={{ borderColor: "var(--pr-border)" }}>
          {visits.map((v) => (
            <li key={v.id} className="relative">
              <span className="absolute -left-[9px] top-1.5 h-3 w-3 rounded-full"
                style={{
                  background:
                    v.status === "completed" ? "var(--pr-success-500)"
                    : v.status === "missed" ? "var(--pr-danger-500)"
                    : "var(--pr-brand-500)",
                }}
                aria-hidden
              />
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{v.targetName}</span>
                <Badge tone={ENTITY_TONE[v.targetType] ?? "neutral"}>{ENTITY_LABEL[v.targetType] ?? v.targetType}</Badge>
                <Badge tone={VISIT_TONE[v.status] ?? "neutral"}>{v.status.replace("_", " ")}</Badge>
                <Badge tone={v.isPlanned ? "neutral" : "warning"}>{v.isPlanned ? "Planned" : "Additional"}</Badge>
              </div>
              <div className="mt-0.5 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                {[
                  fmtDate(v.completedAt ?? v.scheduledAt),
                  v.targetCode,
                  v.city,
                  v.durationMinutes != null ? String(v.durationMinutes) + " min" : null,
                  v.sampleCount > 0 ? String(v.sampleCount) + " samples" : null,
                  v.status === "completed" && !v.hasLocation ? "no GPS" : null,
                ].filter(Boolean).join(" · ")}
              </div>
              {v.notes && (
                <div className="mt-1 text-xs italic" style={{ color: "var(--pr-text-muted)" }}>{v.notes}</div>
              )}
              {(v.detailings?.length ?? 0) > 0 && (
                <div className="mt-1 space-y-1">
                  {v.detailings.map((item) => <div key={item.id} className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                    E-detailing · {item.assetTitle} · {item.status === "presented" ? `${item.secondsViewed}s${item.reaction ? ` · ${item.reaction}` : ""}` : `skipped · ${item.skipReason ?? "reason not recorded"}`}
                  </div>)}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}

      {canDetailing && day?.detailingSummary && (
        <Section title="E-detailing plan vs actual">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Tile label="Planned" value={day.detailingSummary.planned} />
            <Tile label="Presented" value={day.detailingSummary.plannedPresented} tone="var(--pr-success-500)" />
            <Tile label="Skipped" value={day.detailingSummary.plannedSkipped} tone="var(--pr-warning-500)" />
            <Tile label="Unresolved" value={day.detailingSummary.plannedUnresolved} tone="var(--pr-danger-500)" />
            <Tile label="Additional" value={day.detailingSummary.additionalPresented} tone="var(--pr-brand-500)" />
            <Tile label="Standalone" value={day.detailingSummary.standalonePresented} />
          </div>
          {(day.detailingVariance?.length ?? 0) > 0 && <div className="mt-2 space-y-1">
            {day.detailingVariance!.map((item) => <Row key={`${item.targetType}:${item.targetId}:${item.assetId}`}
              icon={FileText} label={`${item.assetTitle}${item.productName ? ` · ${item.productName}` : ""}`}
              value={item.outcome === "skipped" ? `Skipped · ${item.skipReason ?? ""}` : item.outcome} />)}
          </div>}
        </Section>
      )}

      {(day?.detailings?.some((item) => item.source === "standalone") ?? false) && (
        <Section title="Standalone e-detailing">
          {day!.detailings!.filter((item) => item.source === "standalone").map((item) =>
            <Row key={item.id} icon={FileText} label={`${item.targetName} · ${item.assetTitle}`}
              value={`${item.secondsViewed}s${item.reaction ? ` · ${item.reaction}` : ""}`} />)}
        </Section>
      )}

      {(day?.orders.length ?? 0) > 0 && (
        <Section title={"Orders (" + day!.orders.length + ")"}>
          {day!.orders.map((o) => (
            <Row key={o.id} icon={Package} label={`${o.reference ?? ""} · ${o.orderType ?? "secondary"} · ${o.customer?.name ?? o.chemist?.name ?? "Order"} · ${o.workDate ?? ""}`} value={o.status} />
          ))}
        </Section>
      )}
      {(day?.rcpa.length ?? 0) > 0 && (
        <Section title={"RCPA (" + day!.rcpa.length + ")"}>
          {day!.rcpa.map((r) => (
            <Row key={r.id} icon={FileText} label={r.brand + " · " + r.company} value={r.qtyPerMonth + "/mo"} />
          ))}
        </Section>
      )}
      {(day?.samples.length ?? 0) > 0 && (
        <Section title={"Samples (" + day!.samples.length + ")"}>
          {day!.samples.map((sm) => (
            <Row key={sm.id} icon={Package} label={sm.product.name} value={quantityText(sm.quantity,sm.unitSnapshot)} />
          ))}
        </Section>
      )}
      {(day?.sampleVariance?.length ?? 0) > 0 && (
        <Section title={"Sample variance (" + day!.sampleVariance!.length + ")"}>
          {/* Only lines that differ from the plan — the ones that went exactly
              to plan are the uninteresting majority, and a reviewer is looking
              for what did not. Nothing here moves stock: the units never left
              the shelf, so there is nothing to return on approval. */}
          <p className="mb-2 text-xs" style={{ color: "var(--pr-text-muted)" }}>
            Planned against handed over. Short of plan is a call that did not go as intended;
            over plan is usually a doctor asking for something else.
          </p>
          {day!.sampleVariance!.map((v) => (
            <div
              key={v.doctorId + v.productId}
              className="flex items-center justify-between gap-2 py-1.5 text-sm"
            >
              <div className="min-w-0">
                <div className="truncate">{v.productName}</div>
                {v.doctorName && (
                  <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{v.doctorName}</div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2 tabular-nums">
                <span style={{ color: "var(--pr-text-muted)" }}>
                  {quantityText(v.planned,v.unitSnapshot)} planned · {quantityText(v.given,v.unitSnapshot)} given
                </span>
                <Badge tone={v.difference < 0 ? "warning" : "info"}>
                  {v.difference > 0 ? "+" : ""}{v.difference}
                </Badge>
              </div>
            </div>
          ))}
        </Section>
      )}
      {(day?.events.length ?? 0) > 0 && (
        <Section title={"Events (" + day!.events.length + ")"}>
          {day!.events.map((e) => <Row key={e.id} icon={Calendar} label={e.title} value={fmtDate(e.startsAt)} />)}
        </Section>
      )}

      {data.approverComment && (
        <div className="rounded-md p-3 text-sm"
          style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-primary)" }}>
          <div className="mb-1 text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>
            {data.status === "rejected" ? "Rejection reason" : "Approver comment"}
          </div>
          {data.approverComment}
          {data.approvedAt && (
            <div className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>{fmtDate(data.approvedAt)}</div>
          )}
        </div>
      )}
    </div>
  );
}

function ExpensesTab({ data }: { data: DcrDetail }) {
  // The day's expenses, including those not attached to a visit — travel and
  // daily allowance usually are not, so reading them off the visit missed them
  // even before the legacy link went null.
  const items = data.day?.expenses ?? [];
  const total = items.reduce((sum, e) => sum + Number(e.amount), 0);
  if (items.length === 0) {
    return (
      <div className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        No expenses linked to this DCR.
      </div>
    );
  }
  return (
    <div>
      <ul className="space-y-2">
        {items.map((e) => (
          <li
            key={e.id}
            className="flex items-center justify-between rounded-md px-3 py-2"
            style={{ background: "var(--pr-surface-raised)" }}
          >
            <div>
              <div className="text-sm font-medium capitalize">{e.category}</div>
              <Badge
                tone={
                  statusTone[
                    e.status === "pending" ? "submitted" : e.status
                  ] ?? "neutral"
                }
              >
                {e.status}
              </Badge>
            </div>
            <div className="text-sm font-semibold tabular-nums">
              {fmtINR(Number(e.amount))}
            </div>
          </li>
        ))}
      </ul>
      <div
        className="mt-4 flex items-center justify-between border-t pt-3 text-sm font-semibold"
        style={{ borderColor: "var(--pr-border)" }}
      >
        <span>Total</span>
        <span className="tabular-nums">{fmtINR(total)}</span>
      </div>
    </div>
  );
}
