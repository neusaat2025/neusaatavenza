"use client";

import { usePermStore } from "@/stores/permStore";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  X,
  Calendar,
  User2,
  MapPin,
  Star,
  Package,
  Receipt,
  ClipboardList,
  ExternalLink,
  Pencil,
  Trash2,
  AlertTriangle,
} from "lucide-react";
import Link from "next/link";
import { quantityText } from '@/lib/product-units';
import { useRouter } from "next/navigation";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { fetchVisitDetail, deleteVisit, type VisitDetail } from "@/lib/api";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { QuickCustomerOrder } from "@/components/orders/QuickCustomerOrder";
import { duration, seconds } from "@/lib/tokens";

interface Props {
  visitId: string | null;
  onClose: () => void;
  onOpenDcr?: (dcrId: string) => void;
}

const statusTone: Record<string, "brand" | "success" | "danger" | "info" | "warning"> = {
  planned: "info",
  in_progress: "brand",
  completed: "success",
  missed: "danger",
};

const statusLabel: Record<string, string> = {
  planned: "Planned",
  in_progress: "In Progress",
  completed: "Completed",
  missed: "Missed",
};

const fmtINR = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n);

const fmtDateTime = (s: string) =>
  new Date(s).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });

export function VisitDrawer({ visitId, onClose, onOpenDcr }: Props) {
  const open = visitId !== null;
  const ref = useRef<HTMLElement>(null);
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useFocusTrap(ref as React.RefObject<HTMLElement>, open, onClose);

  const { data, isLoading } = useQuery<VisitDetail>({
    queryKey: ["visit", visitId],
    queryFn: () => fetchVisitDetail(visitId as string),
    enabled: open,
  });

  // Reset confirm state when drawer closes or a different visit opens
  const prevId = useRef(visitId);
  if (prevId.current !== visitId) {
    prevId.current = visitId;
    if (deleteConfirm) setDeleteConfirm(false);
    if (deleteError) setDeleteError(null);
  }

  const isFuturePlanned =
    data?.status === "planned" && new Date(data.scheduledAt) > new Date();

  async function handleDelete() {
    if (!data) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteVisit(data.id);
      await qc.invalidateQueries({ queryKey: ["visits"] });
      toast({ title: "Visit deleted", description: `Planned visit with ${data.doctor.name} was removed.`, tone: "success" });
      onClose();
      router.refresh();
    } catch (err) {
      const msg = (err as Error).message || "Failed to delete visit.";
      setDeleteError(msg);
      toast({ title: "Delete failed", description: msg, tone: "danger" });
      setDeleting(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <>
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: seconds(duration.fast) }}
            onClick={onClose}
            className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm"
            style={{ pointerEvents: open ? "auto" : "none" }}
            aria-hidden
          />

          {/* Panel */}
          <motion.aside
            ref={ref}
            initial={{ x: 520 }}
            animate={{ x: 0 }}
            exit={{ x: 520 }}
            transition={{ type: "spring", stiffness: 360, damping: 32 }}
            className="fixed top-0 right-0 bottom-0 z-50 flex w-full flex-col sm:w-130"
            style={{ background: "var(--pr-surface)", pointerEvents: open ? "auto" : "none" }}
            role="dialog"
            aria-modal="true"
            aria-label="Visit details"
          >
            {/* Header */}
            <div
              className="flex h-14 shrink-0 items-center justify-between border-b px-5"
              style={{ borderColor: "var(--pr-border)" }}
            >
              <div className="flex min-w-0 items-center gap-3">
                <ClipboardList size={17} style={{ color: "var(--pr-brand-600)", flexShrink: 0 }} />
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>
                    {data ? data.doctor.name : "Visit"}
                  </div>
                  {data && (
                    <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                      {data.doctor.specialty} · {data.doctor.city}
                    </div>
                  )}
                </div>
                {data && (
                  <Badge tone={statusTone[data.status] ?? "neutral"}>
                    {statusLabel[data.status] ?? data.status}
                  </Badge>
                )}
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={onClose}
                className="rounded-md p-2 hover:bg-(--pr-surface-raised)"
              >
                <X size={17} />
              </button>
            </div>

            {/* Scrollable body */}
            <div className="flex-1 overflow-y-auto">
              {isLoading || !data ? (
                <div className="space-y-3 p-5">
                  <Skeleton className="h-5 w-48" />
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-16 w-full" />
                </div>
              ) : (
                <VisitBody data={data} onOpenDcr={onOpenDcr} />
              )}
            </div>

            {/* Footer */}
            <div
              className="shrink-0 border-t px-5 py-3"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
            >
              {/* Delete confirmation state */}
              {deleteConfirm ? (
                <div className="space-y-2">
                  <div
                    className="flex items-start gap-2 rounded-(--pr-radius-md) px-3 py-2.5 text-sm"
                    style={{ background: "color-mix(in srgb, var(--pr-danger-500) 8%, transparent)", color: "var(--pr-danger-500)" }}
                  >
                    <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                    <span>This will permanently remove the planned visit. The MR will no longer see it in their queue.</span>
                  </div>
                  {deleteError && (
                    <p className="text-xs px-1" style={{ color: "var(--pr-danger-500)" }}>{deleteError}</p>
                  )}
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => { setDeleteConfirm(false); setDeleteError(null); }}
                      disabled={deleting}
                      className="rounded-lg px-3 py-2 text-sm font-medium transition-colors"
                      style={{ color: "var(--pr-text-secondary)", background: "var(--pr-surface-raised)" }}
                    >
                      Cancel
                    </button>
                    <Button variant="destructive" size="sm" onClick={handleDelete} disabled={deleting}>
                      <Trash2 size={13} />
                      {deleting ? "Deleting…" : "Yes, delete visit"}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <Button variant="ghost" onClick={onClose}>Close</Button>

                  <div className="flex items-center gap-2">
                    {/* Edit + Delete only for future planned visits */}
                    {data?.doctor && <QuickCustomerOrder id={data.doctor.id} name={data.doctor.name} />}
                    {isFuturePlanned && data && (
                      <>
                        <button
                          type="button"
                          onClick={() => setDeleteConfirm(true)}
                          className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
                          style={{ color: "var(--pr-danger-500)", background: "color-mix(in srgb, var(--pr-danger-500) 8%, transparent)" }}
                        >
                          <Trash2 size={13} /> Delete
                        </button>
                        <Link href={`/visits/${data.id}/edit`}>
                          <Button variant="secondary">
                            <Pencil size={13} /> Edit
                          </Button>
                        </Link>
                      </>
                    )}

                    {data?.dcr && onOpenDcr && (
                      <Button
                        variant="secondary"
                        onClick={() => { onClose(); onOpenDcr(data.dcr!.id); }}
                      >
                        <ClipboardList size={14} /> Review DCR
                      </Button>
                    )}
                    {data && (
                      <Link href={`/visits/${data.id}`}>
                        <Button shine>
                          <ExternalLink size={14} /> Full page
                        </Button>
                      </Link>
                    )}
                  </div>
                </div>
              )}
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

/* ---------- Inner body ---------- */

function VisitBody({ data, onOpenDcr }: { data: VisitDetail; onOpenDcr?: (id: string) => void }) {
  // Samples is a Pro feature: no section when the plan leaves it out.
  const canSamples = usePermStore((s) => s.can("samples"));
  return (
    <div className="divide-y" style={{ borderColor: "var(--pr-border)" }}>
      {/* Visit info */}
      <div className="space-y-1 p-5">
        <SectionLabel>Visit details</SectionLabel>
        <InfoRow icon={Calendar} label="Scheduled" value={fmtDateTime(data.scheduledAt)} />
        <InfoRow icon={User2} label="Rep" value={`${data.rep.name} · ${data.rep.email}`} />
        <InfoRow
          icon={MapPin}
          label="Location"
          value={
            data.latitude != null && data.longitude != null
              ? `${data.latitude.toFixed(5)}, ${data.longitude.toFixed(5)}`
              : data.doctor.city
          }
        />
        {data.feedbackScore != null && (
          <InfoRow
            icon={Star}
            label="Feedback"
            value={
              <span className="inline-flex items-center gap-1">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Star
                    key={i}
                    size={12}
                    fill={i < data.feedbackScore! ? "var(--pr-warning-500)" : "none"}
                    stroke={i < data.feedbackScore! ? "var(--pr-warning-500)" : "var(--pr-text-muted)"}
                  />
                ))}
                <span className="ml-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                  {data.feedbackScore}/5
                </span>
              </span>
            }
          />
        )}
        {data.notes && (
          <div
            className="mt-3 rounded-(--pr-radius-md) p-3 text-sm"
            style={{
              background: "var(--pr-surface-raised)",
              color: "var(--pr-text-secondary)",
              borderColor: "var(--pr-border)",
            }}
          >
            {data.notes}
          </div>
        )}
      </div>

      {/* DCR status */}
      {data.dcr && (
        <div className="px-5 py-4">
          <SectionLabel>DCR</SectionLabel>
          <div className="mt-2 flex items-center justify-between rounded-(--pr-radius-md) border px-3 py-2.5" style={{ borderColor: "var(--pr-border)" }}>
            <div className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
              {new Date(data.dcr.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
            </div>
            <Badge tone={
              data.dcr.status === "approved" ? "success"
              : data.dcr.status === "rejected" ? "danger"
              : data.dcr.status === "submitted" ? "info"
              : "warning"
            }>
              {data.dcr.status}
            </Badge>
          </div>
        </div>
      )}

      {/* Samples */}
      {canSamples && <div className="px-5 py-4">
        <div className="flex items-center gap-2">
          <Package size={14} style={{ color: "var(--pr-text-muted)" }} />
          <SectionLabel>Samples</SectionLabel>
        </div>
        {data.samples.length === 0 ? (
          <p className="mt-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            No samples logged for this visit.
          </p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {data.samples.map((s) => (
              <li
                key={s.id}
                className="flex items-center justify-between rounded-lg px-3 py-2 text-sm"
                style={{ background: "var(--pr-surface-raised)" }}
              >
                <div>
                  <div style={{ color: "var(--pr-text-primary)" }}>{s.product.name}</div>
                  {s.product.category && (
                    <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                      {s.product.category}
                    </div>
                  )}
                </div>
                <Badge tone="brand">{quantityText(s.quantity,s.unitSnapshot)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </div>}

      {/* Expenses */}
      {data.expenses.length > 0 && (
        <div className="px-5 py-4">
          <div className="flex items-center gap-2">
            <Receipt size={14} style={{ color: "var(--pr-text-muted)" }} />
            <SectionLabel>Expenses</SectionLabel>
          </div>
          <ul className="mt-2 space-y-1.5">
            {data.expenses.map((e) => (
              <li
                key={e.id}
                className="flex items-center justify-between rounded-lg px-3 py-2 text-sm"
                style={{ background: "var(--pr-surface-raised)" }}
              >
                <div className="capitalize" style={{ color: "var(--pr-text-primary)" }}>
                  {e.category}
                </div>
                <div className="tabular-nums font-medium" style={{ color: "var(--pr-text-primary)" }}>
                  {fmtINR(e.amount)}
                </div>
              </li>
            ))}
          </ul>
          <div
            className="mt-3 flex items-center justify-between border-t pt-2.5 text-sm font-semibold"
            style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
          >
            <span>Total</span>
            <span className="tabular-nums">
              {fmtINR(data.expenses.reduce((s, e) => s + e.amount, 0))}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-xs font-semibold uppercase tracking-widest" style={{ color: "var(--pr-text-muted)" }}>
      {children}
    </div>
  );
}

function InfoRow({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Calendar;
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <Icon size={14} className="mt-0.5 shrink-0" style={{ color: "var(--pr-text-muted)" }} />
      <div className="min-w-0 flex-1">
        <div className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>
          {label}
        </div>
        <div className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
          {value}
        </div>
      </div>
    </div>
  );
}
