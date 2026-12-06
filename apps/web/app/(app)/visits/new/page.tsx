"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Clock3, MapPin, NotebookPen } from "lucide-react";
import { createVisit, fetchDoctors, fetchChemists, fetchStockists, fetchFarms } from "@/lib/api";
import { DoctorSearchCombobox } from "@/components/doctors/DoctorSearchCombobox";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";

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

export default function NewVisitPage() {
  return (
    <Suspense fallback={<NewVisitPageFallback />}>
      <NewVisitPageContent />
    </Suspense>
  );
}

function NewVisitPageFallback() {
  return (
    <div className="pr-panel p-6 lg:p-7">
      <p className="text-xs font-semibold uppercase tracking-[0.28em]" style={{ color: "var(--pr-brand-600)" }}>
        Field flow
      </p>
      <h1 className="mt-2 pr-page-title">Plan a visit</h1>
    </div>
  );
}

function NewVisitPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const qc = useQueryClient();
  const { data: doctors, isLoading } = useQuery({ queryKey: ["doctors"], queryFn: fetchDoctors });
  const [visitType, setVisitType] = useState<"doctor" | "chemist" | "stockist" | "farm">("doctor");
  const [doctorId, setDoctorId] = useState(searchParams.get("doctorId") ?? "");
  const [targetId, setTargetId] = useState("");
  // Honours `?date=YYYY-MM-DD`, which is how Daily Plan's "Add visit" carries
  // the day being viewed. Without this the link would silently drop the date
  // and every visit added from a past or future day would land on today.
  // Validated rather than trusted: a junk param must not produce an invalid
  // date input the browser then refuses to submit.
  const [scheduledDate, setScheduledDate] = useState(() => {
    const requested = searchParams.get("date");
    return requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) && !Number.isNaN(Date.parse(requested))
      ? requested
      : toDateInputValue(new Date());
  });
  const [scheduledTime, setScheduledTime] = useState(() => toTimeInputValue(new Date()));
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: chemists } = useQuery({
    queryKey: ["chemists", "visit-picker"],
    queryFn: () => fetchChemists({ limit: 200 }),
    enabled: visitType === "chemist",
  });
  const { data: stockists } = useQuery({
    queryKey: ["stockists", "visit-picker"],
    queryFn: () => fetchStockists({ limit: 200 }),
    enabled: visitType === "stockist",
  });
  const { data: farms } = useQuery({
    queryKey: ["farms", "visit-picker"],
    queryFn: () => fetchFarms({ limit: 200 }),
    enabled: visitType === "farm",
  });

  useEffect(() => {
    const nextDoctorId = searchParams.get("doctorId");
    if (nextDoctorId) setDoctorId(nextDoctorId);
  }, [searchParams]);

  const selectedDoctor = useMemo(
    () => doctors?.find((doctor) => doctor.id === doctorId),
    [doctors, doctorId],
  );

  const dtError = scheduledError(scheduledDate, scheduledTime);
  const hasTarget = visitType === "doctor" ? Boolean(doctorId) : Boolean(targetId);
  const canSubmit = Boolean(hasTarget && !dtError && !loading);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (visitType === "doctor" && !doctorId) { setError("Choose a doctor to continue."); return; }
    if (visitType !== "doctor" && !targetId) { setError(`Choose a ${visitType} to continue.`); return; }
    const dtErr = scheduledError(scheduledDate, scheduledTime);
    if (dtErr) { setError(dtErr); return; }

    setLoading(true);
    try {
      const scheduledAt = new Date(`${scheduledDate}T${scheduledTime}:00`).toISOString();
      const payload: import("@/lib/api").CreateVisitInput = { visitType, scheduledAt, notes: notes.trim() || undefined };
      if (visitType === "doctor") payload.doctorId = doctorId;
      else if (visitType === "chemist") payload.chemistId = targetId;
      else if (visitType === "stockist") payload.stockistId = targetId;
      else if (visitType === "farm") payload.farmId = targetId;
      await createVisit(payload);
      // Invalidate so the visits list shows the new row immediately on return.
      await qc.invalidateQueries({ queryKey: ["visits"] });
      router.push(`/visits?created=1`);
    } catch (err) {
      setError((err as Error).message || "Unable to create visit");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(320px,0.8fr)]">
      <section className="pr-panel p-6 lg:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.28em]" style={{ color: "var(--pr-brand-600)" }}>
              Field flow
            </p>
            <h1 className="mt-2 pr-page-title">Plan a visit</h1>
            <p className="mt-2 text-sm max-w-2xl leading-6" style={{ color: "var(--pr-text-secondary)" }}>
              Select a doctor, set a future date and time, and save. The MR will see it in their queue immediately.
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
              Visit type
            </span>
            <div className="flex flex-wrap gap-2">
              {(["doctor", "chemist", "stockist", "farm"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => { setVisitType(t); setTargetId(""); }}
                  className="rounded-full px-4 py-1.5 text-sm font-medium capitalize transition"
                  style={
                    visitType === t
                      ? { background: "var(--pr-brand-600)", color: "var(--pr-on-brand-600)" }
                      : { background: "var(--pr-surface-2)", color: "var(--pr-text-secondary)", border: "1px solid var(--pr-border)" }
                  }
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          {visitType === "doctor" ? (
            <div className="block">
              <span className="mb-2 flex items-center gap-2 text-sm font-medium">
                <MapPin size={15} style={{ color: "var(--pr-brand-600)" }} />
                Doctor
              </span>
              <DoctorSearchCombobox
                doctors={doctors ?? []}
                value={doctorId}
                onChange={setDoctorId}
                disabled={isLoading}
              />
              {isLoading && (
                <p className="mt-1 text-[11px]" style={{ color: "var(--pr-text-muted)" }}>Loading doctors…</p>
              )}
            </div>
          ) : (
            <div className="block">
              <span className="mb-2 flex items-center gap-2 text-sm font-medium capitalize">
                <MapPin size={15} style={{ color: "var(--pr-brand-600)" }} />
                {visitType}
              </span>
              <select
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="pr-input"
              >
                <option value="">Select a {visitType}…</option>
                {visitType === "chemist" &&
                  (chemists?.items ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}{c.city ? ` · ${c.city}` : ""}</option>
                  ))}
                {visitType === "stockist" &&
                  (stockists?.items ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}{s.city ? ` · ${s.city}` : ""}</option>
                  ))}
                {visitType === "farm" &&
                  (farms?.items ?? []).map((f) => (
                    <option key={f.id} value={f.id}>{f.name}{f.city ? ` · ${f.city}` : ""}</option>
                  ))}
              </select>
            </div>
          )}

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
              {loading ? "Saving…" : "Save visit"}
            </Button>
            <Link href="/visits" className="text-sm font-medium" style={{ color: "var(--pr-text-secondary)" }}>
              Cancel
            </Link>
          </div>
        </form>
      </section>

      <aside className="space-y-4">
        <div className="pr-panel space-y-2 p-5 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          <p className="font-semibold text-sm" style={{ color: "var(--pr-text-primary)" }}>How this works</p>
          <ul className="space-y-2 list-disc list-inside">
            <li>Visit is created as <strong>Planned</strong> — no DCR yet.</li>
            <li>The MR sees it on their mobile queue for the day.</li>
            <li>When they check in and complete it, the DCR is auto-generated.</li>
            <li>Manager then approves or rejects the DCR.</li>
          </ul>
        </div>

        {selectedDoctor ? (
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
            <div className="mt-4 rounded-2xl border px-4 py-3 text-sm" style={{ borderColor: "var(--pr-border)" }}>
              <div className="font-medium">Last visit</div>
              <div style={{ color: "var(--pr-text-secondary)" }}>{selectedDoctor.lastVisit}</div>
            </div>
          </div>
        ) : (
          <div className="pr-panel p-5 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Pick a doctor to see summary details here.
          </div>
        )}
      </aside>
    </div>
  );
}
