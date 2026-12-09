"use client";

import { usePermStore } from "@/stores/permStore";
import Link from "next/link";
import { quantityText } from '@/lib/product-units';
import { Suspense, use, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CalendarClock, ClipboardList, MapPin, Pencil, Star, Trash2, User2, Users } from "lucide-react";
import { DCRDrawer } from "@/components/dcr/DCRDrawer";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Skeleton } from "@/components/ui/Skeleton";
import { fetchVisitDetail, deleteVisit } from "@/lib/api";
import { useToast } from "@/components/ui/Toast";
import { QuickCustomerOrder } from "@/components/orders/QuickCustomerOrder";

export default function VisitDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<VisitDetailPageFallback />}>
      <VisitDetailPageContent params={params} />
    </Suspense>
  );
}

function VisitDetailPageFallback() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-8 w-64" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(320px,0.7fr)]">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </div>
    </div>
  );
}

function VisitDetailPageContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const qc = useQueryClient();
  const searchParams = useSearchParams();
  // Samples is a Pro feature: no section when the plan leaves it out.
  const canSamples = usePermStore((s) => s.can("samples"));
  const { data, isLoading, error } = useQuery({
    queryKey: ["visit", id],
    queryFn: () => fetchVisitDetail(id),
  });
  const [dcrOpen, setDcrOpen] = useState(searchParams.get("review") === "dcr");
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const { toast } = useToast();

  useEffect(() => {
    setDcrOpen(searchParams.get("review") === "dcr");
  }, [searchParams]);

  const isFuturePlanned =
    data?.status === "planned" && new Date(data.scheduledAt) > new Date();

  async function handleDelete() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteVisit(id);
      await qc.invalidateQueries({ queryKey: ["visits"] });
      toast({ title: "Visit deleted", description: `Planned visit with ${data?.doctor.name} was removed.`, tone: "success" });
      router.push("/visits");
    } catch (err) {
      const msg = (err as Error).message || "Failed to delete visit.";
      setDeleteError(msg);
      toast({ title: "Delete failed", description: msg, tone: "danger" });
      setDeleting(false);
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(320px,0.7fr)]">
          <Skeleton className="h-96" />
          <Skeleton className="h-96" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <EmptyState
        Icon={ClipboardList}
        title="Visit not found"
        description="This visit may have been removed or you may not have access to it."
        action={<Link href="/visits"><Button>Back to visits</Button></Link>}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        <Link href="/visits" className="inline-flex items-center gap-1 hover:underline">
          <ArrowLeft size={14} /> All visits
        </Link>
      </div>

      {searchParams.get("created") === "1" && (
        <div className="pr-alert pr-alert-success">
          <ClipboardList size={18} className="pr-alert-icon" />
          <div className="text-sm">
            <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>Visit created</div>
            <div style={{ color: "var(--pr-text-secondary)" }}>The DCR is ready for review on this page.</div>
          </div>
        </div>
      )}

      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">
            Visit
            <span className="pr-eyebrow-dot" aria-hidden />
            {data.status === "planned" ? "Planned" : "DCR ready"}
          </div>
          <h1 className="pr-page-title">{data.doctor.name}</h1>
          <div className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            {data.doctor.specialty} · {data.doctor.city}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.doctor && <QuickCustomerOrder id={data.doctor.id} name={data.doctor.name} />}
          <Badge tone={data.status === "completed" ? "success" : data.status === "planned" ? "info" : data.status === "missed" ? "danger" : "brand"}>
            {data.status}
          </Badge>
          {isFuturePlanned && (
            <>
              <button
                type="button"
                onClick={() => setDeleteConfirm((v) => !v)}
                className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors"
                style={{ color: "var(--pr-danger-500)", background: "color-mix(in srgb, var(--pr-danger-500) 8%, transparent)" }}
              >
                <Trash2 size={14} /> Delete
              </button>
              <Link href={`/visits/${id}/edit`}>
                <Button variant="secondary">
                  <Pencil size={14} /> Edit visit
                </Button>
              </Link>
            </>
          )}
          {data.dcr && (
            <Button magnetic shine onClick={() => setDcrOpen(true)}>
              <ClipboardList size={14} /> Review DCR
            </Button>
          )}
        </div>
      </div>

      {/* Delete confirmation banner */}
      {deleteConfirm && (
        <div
          className="rounded-2xl p-4 space-y-3"
          style={{ background: "color-mix(in srgb, var(--pr-danger-500) 8%, var(--pr-surface))", border: "1px solid color-mix(in srgb, var(--pr-danger-500) 25%, transparent)" }}
        >
          <div className="flex items-start gap-3">
            <AlertTriangle size={18} className="shrink-0 mt-0.5" style={{ color: "var(--pr-danger-500)" }} />
            <div className="text-sm" style={{ color: "var(--pr-text-primary)" }}>
              <div className="font-semibold" style={{ color: "var(--pr-danger-500)" }}>Delete this visit?</div>
              <div className="mt-0.5" style={{ color: "var(--pr-text-secondary)" }}>
                This will permanently remove the planned visit. The MR will no longer see it in their queue.
              </div>
              {deleteError && <div className="mt-1 font-medium" style={{ color: "var(--pr-danger-500)" }}>{deleteError}</div>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => { setDeleteConfirm(false); setDeleteError(null); }}
              disabled={deleting}
              className="rounded-lg px-3 py-2 text-sm font-medium"
              style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}
            >
              Cancel
            </button>
            <Button variant="destructive" size="sm" onClick={handleDelete} disabled={deleting}>
              <Trash2 size={13} />
              {deleting ? "Deleting…" : "Yes, delete visit"}
            </Button>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(320px,0.7fr)]">
        <section className="space-y-6">
          <div className="pr-panel p-6">
            <SectionEyebrow label="Visit summary" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <Info icon={<CalendarClock size={14} />} label="Scheduled" value={new Date(data.scheduledAt).toLocaleString()} />
              <Info icon={<User2 size={14} />} label="Rep" value={data.rep.name} />
              <Info icon={<MapPin size={14} />} label="Location" value={data.latitude != null && data.longitude != null ? `${data.latitude.toFixed(4)}, ${data.longitude.toFixed(4)}` : data.doctor.city} />
              <Info icon={<Star size={14} />} label="Feedback" value={data.feedbackScore ? `${data.feedbackScore}/5` : "—"} />
              {data.accompaniedBy && (
                <Info icon={<Users size={14} />} label="Joint working" value={`With ${data.accompaniedBy.name}`} />
              )}
            </div>
            {data.notes && (
              <div className="mt-4 rounded-2xl p-4 text-sm" style={{ background: "var(--pr-surface)", color: "var(--pr-text-secondary)" }}>
                {data.notes}
              </div>
            )}
          </div>

          {canSamples && <div className="pr-panel p-6">
            <SectionEyebrow label="Samples" />
            {data.samples.length === 0 ? (
              <div className="mt-3 text-sm" style={{ color: "var(--pr-text-secondary)" }}>No samples logged for this visit.</div>
            ) : (
              <ul className="mt-3 space-y-2">
                {data.samples.map((sample) => (
                  <li key={sample.id} className="flex items-center justify-between rounded-2xl border px-4 py-3" style={{ borderColor: "var(--pr-border)" }}>
                    <div>
                      <div className="font-medium">{sample.product.name}</div>
                      <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{sample.product.category ?? "Product"}</div>
                    </div>
                    <Badge tone="brand">{quantityText(sample.quantity,sample.unitSnapshot)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>}

          <div className="pr-panel p-6">
            <SectionEyebrow label="Expenses" />
            {data.expenses.length === 0 ? (
              <div className="mt-3 text-sm" style={{ color: "var(--pr-text-secondary)" }}>No expenses linked to this visit.</div>
            ) : (
              <ul className="mt-3 space-y-2 text-sm">
                {data.expenses.map((expense) => (
                  <li key={expense.id} className="flex items-center justify-between rounded-2xl border px-4 py-3" style={{ borderColor: "var(--pr-border)" }}>
                    <span>{expense.category}</span>
                    <span className="font-medium">₹{expense.amount.toLocaleString("en-IN")}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <aside className="space-y-4">
          <div className="pr-panel p-5">
            <div className="text-xs font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>Doctor</div>
            <div className="mt-2 text-lg font-semibold">{data.doctor.name}</div>
            <div className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>{data.doctor.specialty}</div>
            <div className="mt-4 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              {data.doctor.hospital ?? data.doctor.city}
            </div>
          </div>

          <div className="pr-panel p-5 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>Review flow</div>
            <ul className="mt-3 space-y-2">
              <li>Open the DCR drawer from this page to review submission status.</li>
              <li>Use the back link to return to the visit list after review.</li>
              <li>The doctor detail page now links here from recent visits.</li>
            </ul>
          </div>
        </aside>
      </div>

      <DCRDrawer dcrId={dcrOpen ? data.dcr?.id ?? null : null} onClose={() => setDcrOpen(false)} />
    </div>
  );
}

function Info({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div>
      <div className="flex items-center gap-1 text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>
        {icon}{label}
      </div>
      <div className="mt-1">{value}</div>
    </div>
  );
}
