"use client";

import Link from "next/link";
import { use, Suspense, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarPlus, Clock3, MapPin, NotebookPen } from "lucide-react";
import { fetchVisitDetail, fetchDoctors, updateVisit } from "@/lib/api";
import { DoctorSearchCombobox } from "@/components/doctors/DoctorSearchCombobox";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/components/ui/Toast";

/* ── helpers (same as new/page.tsx) ─────────────────────────────────── */
function toDateInputValue(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}
function toTimeInputValue(date: Date) {
  return date.toTimeString().slice(0, 5);
}
function todayStr() {
  return toDateInputValue(new Date());
}
function scheduledError(date: string, time: string): string | null {
  if (!date || !time) return null;
  const dt = new Date(`${date}T${time}:00`);
  if (isNaN(dt.getTime())) return "Invalid date or time.";
  if (dt < new Date()) return "Scheduled time is in the past — choose a future date and time.";
  return null;
}

/* ── page ────────────────────────────────────────────────────────────── */
export default function EditVisitPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<div className="pr-panel p-6"><Skeleton className="h-64 w-full" /></div>}>
      <EditVisitContent params={params} />
    </Suspense>
  );
}

function EditVisitContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const qc = useQueryClient();

  const { data: visit, isLoading: visitLoading, error: visitError } = useQuery({
    queryKey: ["visit", id],
    queryFn: () => fetchVisitDetail(id),
  });
  const { data: doctors, isLoading: doctorsLoading } = useQuery({
    queryKey: ["doctors"],
    queryFn: fetchDoctors,
  });

  const [doctorId, setDoctorId]         = useState("");
  const [scheduledDate, setScheduledDate] = useState("");
  const [scheduledTime, setScheduledTime] = useState("");
  const [notes, setNotes]               = useState("");
  const [loading, setLoading]           = useState(false);
  const [error, setError]               = useState<string | null>(null);
  const [seeded, setSeeded]             = useState(false);
  const { toast } = useToast();

  // Pre-fill once the visit loads
  useEffect(() => {
    if (visit && !seeded) {
      setDoctorId(visit.doctor.id);
      const dt = new Date(visit.scheduledAt);
      setScheduledDate(toDateInputValue(dt));
      setScheduledTime(toTimeInputValue(dt));
      setNotes(visit.notes ?? "");
      setSeeded(true);
    }
  }, [visit, seeded]);

  const selectedDoctor = useMemo(
    () => doctors?.find((d) => d.id === doctorId),
    [doctors, doctorId],
  );

  const dtError  = scheduledError(scheduledDate, scheduledTime);
  const canSubmit = Boolean(doctorId && !dtError && !loading);

  // Guard: only editable if planned + future
  const isFuturePlanned =
    visit && visit.status === "planned" && new Date(visit.scheduledAt) > new Date();

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!doctorId) { setError("Choose a doctor to continue."); return; }
    const dtErr = scheduledError(scheduledDate, scheduledTime);
    if (dtErr) { setError(dtErr); return; }

    setLoading(true);
    try {
      const scheduledAt = new Date(`${scheduledDate}T${scheduledTime}:00`).toISOString();
      await updateVisit(id, { doctorId, scheduledAt, notes: notes.trim() || null });
      await qc.invalidateQueries({ queryKey: ["visits"] });
      await qc.invalidateQueries({ queryKey: ["visit", id] });
      toast({ title: "Visit updated", description: "Changes saved and visible to the MR.", tone: "success" });
      router.push("/visits");
    } catch (err) {
      const msg = (err as Error).message || "Unable to update visit.";
      setError(msg);
      toast({ title: "Update failed", description: msg, tone: "danger" });
    } finally {
      setLoading(false);
    }
  }

  if (visitLoading) {
    return (
      <div className="pr-panel p-6 lg:p-7 space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (visitError || !visit) {
    return (
      <EmptyState
        Icon={CalendarPlus}
        title="Visit not found"
        description="This visit may have been removed or you may not have access to it."
        action={<Link href="/visits"><Button>Back to visits</Button></Link>}
      />
    );
  }

  if (!isFuturePlanned) {
    return (
      <EmptyState
        Icon={CalendarPlus}
        title="Cannot edit this visit"
        description={
          visit.status !== "planned"
            ? "Only planned visits can be edited. This visit has already been completed or missed."
            : "This visit's scheduled time has already passed and can no longer be edited."
        }
        action={<Link href="/visits"><Button>Back to visits</Button></Link>}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        <Link href={`/visits/${id}`} className="inline-flex items-center gap-1 hover:underline">
          <ArrowLeft size={14} /> Visit details
        </Link>
        <span style={{ color: "var(--pr-border)" }}>/</span>
        <span>Edit</span>
      </div>

    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(320px,0.8fr)]">
      <section className="pr-panel p-6 lg:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.28em]" style={{ color: "var(--pr-brand-600)" }}>
              Field flow
            </p>
            <h1 className="mt-2 pr-page-title">Edit planned visit</h1>
            <p className="mt-2 text-sm max-w-2xl leading-6" style={{ color: "var(--pr-text-secondary)" }}>
              Update the doctor, date, time, or notes. Changes take effect immediately for the MR.
            </p>
          </div>
          <div className="hidden sm:flex h-12 w-12 items-center justify-center rounded-2xl" style={{ background: "linear-gradient(135deg, var(--pr-brand-500), var(--pr-accent-500))", color: "white" }}>
            <CalendarPlus size={22} />
          </div>
        </div>

        <form onSubmit={onSubmit} className="mt-8 space-y-5">
          <div className="block">
            <span className="mb-2 flex items-center gap-2 text-sm font-medium">
              <MapPin size={15} style={{ color: "var(--pr-brand-600)" }} />
              Doctor
            </span>
            <DoctorSearchCombobox
              doctors={doctors ?? []}
              value={doctorId}
              onChange={setDoctorId}
              disabled={doctorsLoading}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-2 flex items-center gap-2 text-sm font-medium">
                <Clock3 size={15} style={{ color: "var(--pr-brand-600)" }} />
                Date
              </span>
              <input
                type="date"
                value={scheduledDate}
                min={todayStr()}
                onChange={(e) => setScheduledDate(e.target.value)}
                className="pr-input"
                style={{ borderColor: dtError ? "var(--pr-danger)" : undefined }}
              />
            </label>

            <label className="block">
              <span className="mb-2 flex items-center gap-2 text-sm font-medium">
                <Clock3 size={15} style={{ color: "var(--pr-brand-600)" }} />
                Time
              </span>
              <input
                type="time"
                value={scheduledTime}
                onChange={(e) => setScheduledTime(e.target.value)}
                className="pr-input"
                style={{ borderColor: dtError ? "var(--pr-danger)" : undefined }}
              />
            </label>
          </div>

          {dtError && (
            <p className="text-xs px-3 py-2 rounded-lg" style={{ background: "color-mix(in srgb, var(--pr-danger) 10%, transparent)", color: "var(--pr-danger)" }}>
              {dtError}
            </p>
          )}

          <label className="block">
            <span className="mb-2 flex items-center gap-2 text-sm font-medium">
              <NotebookPen size={15} style={{ color: "var(--pr-brand-600)" }} />
              Notes
            </span>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={4}
              placeholder="Purpose, sample plan, follow-up points…"
              className="pr-textarea"
            />
          </label>

          <FormError message={error} />

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Button magnetic shine type="submit" disabled={!canSubmit}>
              {loading ? "Saving…" : "Save changes"}
            </Button>
            <Link href="/visits" className="text-sm font-medium" style={{ color: "var(--pr-text-secondary)" }}>
              Cancel
            </Link>
          </div>
        </form>
      </section>

      <aside className="space-y-4">
        <div className="pr-panel space-y-2 p-5 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          <p className="font-semibold text-sm" style={{ color: "var(--pr-text-primary)" }}>What gets updated</p>
          <ul className="space-y-2 list-disc list-inside">
            <li>Doctor, date, time and notes are updated immediately.</li>
            <li>The MR sees the updated visit in their queue on next refresh.</li>
            <li>No DCR is generated until the MR completes the visit on mobile.</li>
          </ul>
        </div>

        {selectedDoctor && (
          <div className="pr-panel p-5">
            <div className="text-xs font-semibold uppercase tracking-[0.24em]" style={{ color: "var(--pr-text-muted)" }}>
              Selected doctor
            </div>
            <div className="mt-3 text-lg font-semibold">{selectedDoctor.name}</div>
            <div className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              {selectedDoctor.specialty} · {selectedDoctor.city}
            </div>
            {selectedDoctor.hospital && (
              <div className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>{selectedDoctor.hospital}</div>
            )}
          </div>
        )}
      </aside>
    </div>
    </div>
  );
}
