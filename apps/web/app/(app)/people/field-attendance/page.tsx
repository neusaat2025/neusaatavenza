"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPinCheck, RefreshCw } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { DayModal } from "@/components/people/attendance";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { SearchInput } from "@/components/ui/SearchInput";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { ATTENDANCE_LABEL, hours } from "@/lib/attendance";
import { OUTCOME_LABEL, OUTCOME_TONE, SOURCE_LABEL, checkedText, duration, fieldAttendance, type FieldDay, type FieldOutcome, type FieldSettings } from "@/lib/fieldAttendance";
import { errorText, fmtDay } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import { workTypeLabel } from "@/lib/workType";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const TABS = [{ id: "reviews", label: "Days to check" }, { id: "days", label: "Field days" }, { id: "settings", label: "Settings" }];
const PAGE = 25;

export default function FieldAttendancePage() {
  return <ModuleGuard module="hr_field_attendance"><Body /></ModuleGuard>;
}

function useAccess() {
  const can = usePermStore((s) => s.can);
  return { canWrite: can("hr_field_attendance", "write"), canFull: can("hr_field_attendance", "full"), canMark: can("hr_attendance", "write") };
}

function Body() {
  const companyHr = useCompanyHr("hr_field_attendance");
  const [tab, setTab] = useState("reviews");
  const settings = useQuery({ queryKey: ["field-attendance", "settings"], queryFn: fieldAttendance.settings, enabled: companyHr });
  if (!companyHr) return <EmptyState Icon={MapPinCheck} title="Company admins and HR only" description="Field days are also shown in Travel & Attendance." />;
  const s = settings.data?.settings;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Field attendance" description="Field days from the app become attendance. Days entered by HR are never changed automatically." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Field attendance sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label} className="space-y-4">
        {settings.isError ? <LoadError error={settings.error} /> : !s ? <Loading /> : (
          <>
            {tab !== "settings" && !s.enabled && <Notice>Field attendance is off, so new field days are not counted. Turn it on in Settings.</Notice>}
            {s.enabled && !s.shift?.ready && <Notice>The shift for field attendance cannot be used, so new days are not counted. Choose another in Settings.</Notice>}
            {tab === "reviews" && <Reviews />}
            {tab === "days" && <Days today={s.today} />}
            {tab === "settings" && <Settings key={`${s.from}:${s.shift?.id}`} saved={s} />}
          </>
        )}
      </div>
    </div>
  );
}

const Notice = ({ children }: { children: React.ReactNode }) => (
  <p role="status" className="pr-panel px-4 py-3 text-sm" style={{ color: "var(--pr-warning-600)" }}>{children}</p>
);

/** What attendance says for the day now. */
function Saved({ day }: { day: FieldDay }) {
  const a = day.attendance;
  if (!a) return <span style={muted}>Nothing saved</span>;
  return (
    <>
      <div>{ATTENDANCE_LABEL[a.status]}{a.workedHours !== null ? `, ${hours(a.workedHours)}` : ""}</div>
      <div className="text-xs" style={muted}>{a.checkIn ? `${a.checkIn} to ${a.checkOut ?? "no check-out"}, ` : ""}{SOURCE_LABEL[a.source]}</div>
    </>
  );
}

function Work({ day }: { day: FieldDay }) {
  return (
    <>
      <div>{day.workType ? workTypeLabel(day.workType) : "Not known yet"}, {duration(day.actualMinutes)} recorded</div>
      {day.workType === "field" && <div className="text-xs" style={muted}>{day.verifiedKm} km verified, {day.completedCalls} {day.completedCalls === 1 ? "visit" : "visits"}</div>}
    </>
  );
}

function Why({ day }: { day: FieldDay }) {
  return (
    <>
      {day.reasonText && <div>{day.reasonText}</div>}
      {day.details.map((d) => <div key={d} className="text-xs" style={muted}>{d}</div>)}
      {day.decision && <div className="mt-1 break-words text-xs" style={muted}>{day.decision.by}: {day.decision.note}</div>}
    </>
  );
}

const Name = ({ day }: { day: FieldDay }) => <><div className="font-medium">{day.user.name}</div><div className="text-xs" style={muted}>{day.user.employeeCode}</div></>;

/* ---------------------------------------------------------------- reviews */

function Reviews() {
  const { canWrite } = useAccess();
  const myId = useAuthStore((s) => s.user?.id);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<FieldDay | null>(null);
  const q = useQuery({ queryKey: ["field-attendance", "reviews", page], queryFn: () => fieldAttendance.reviews(page), placeholderData: (prev) => prev });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { items, total } = q.data;
  return (
    <>
      <p className="max-w-3xl text-sm" style={muted}>These days need a decision. Attendance stays as it is until you decide. If the cause is put right, such as leave being taken back, the day usually updates by the next morning.</p>
      {items.length === 0 ? <EmptyState Icon={MapPinCheck} title="Nothing to check" description={total ? "Go back to the first page." : "No field days need a decision."} /> : (
        <Table head={["Employee", "Day", "Field day", "Attendance now", "Why", ""]}>
          {items.map((d) => (
            <Row key={d.id}>
              <td className="px-4 py-3"><Name day={d} /></td>
              <td className="whitespace-nowrap px-4 py-3">{fmtDay(d.date)}</td>
              <td className="px-4 py-3"><Work day={d} /></td>
              <td className="px-4 py-3"><Saved day={d} /></td>
              <td className="max-w-72 px-4 py-3"><Why day={d} /></td>
              <td className="px-4 py-3 text-right">
                {d.user.id === myId ? <span className="text-xs" style={muted}>Somebody else must decide</span>
                  : canWrite && <Button size="sm" aria-label={`Decide ${fmtDay(d.date)} for ${d.user.name}`} onClick={() => setOpen(d)}>Decide</Button>}
              </td>
            </Row>
          ))}
        </Table>
      )}
      {(total > PAGE || page > 1) && <Pagination page={page} pageCount={Math.max(1, Math.ceil(total / PAGE))} onPageChange={setPage} totalItems={total} pageSize={PAGE} />}
      {open && <Decide day={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function Decide({ day, onClose }: { day: FieldDay; onClose: () => void }) {
  const { canMark } = useAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({});
  const [byHand, setByHand] = useState(false);
  const note = (form.note ?? "").trim();
  const refresh = () => { for (const key of ["field-attendance", "attendance"]) void qc.invalidateQueries({ queryKey: [key] }); };
  const save = useMutation({
    mutationFn: (decision: "use_field" | "keep") => fieldAttendance.decide(day.id, { decision, reason: day.reason!, note }),
    onSuccess: (_, decision) => { toast({ title: decision === "use_field" ? "Counted as a field day" : "Kept as it is", tone: "success" }); onClose(); },
    onSettled: refresh,
  });
  if (byHand) return <DayModal person={day.user} date={day.date} record={null} onClose={() => { refresh(); onClose(); }} />;
  const ready = note.length >= 10 && !save.isPending;
  return (
    <Modal open onClose={onClose} title={`${day.user.name}, ${fmtDay(day.date)}`} protectUnsaved dirty={note !== ""}>
      <div className="space-y-4 text-sm">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="font-medium"><Why day={day} /></div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><h3 className="text-xs" style={muted}>Field day</h3><Work day={day} /></div>
          <div><h3 className="text-xs" style={muted}>Attendance now</h3><Saved day={day} /></div>
        </div>
        {!day.canCount && <p style={muted}>This cannot be counted from here. Put the cause right, or enter the day by hand.</p>}
        <TextInput form={form} set={(key, value) => setForm({ [key]: value })} name="note" label="Reason for your decision" required hint="At least 10 characters. It is kept with your name." />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" data-modal-close>Cancel</Button>
          {canMark && <Button variant="secondary" disabled={save.isPending} onClick={() => setByHand(true)}>Enter by hand</Button>}
          <Button variant="secondary" disabled={!ready} onClick={() => save.mutate("keep")}>{day.attendance ? "Keep attendance as it is" : "Do not count"}</Button>
          {day.canCount && <Button disabled={!ready} loading={save.isPending} onClick={() => save.mutate("use_field")}>Count as field day</Button>}
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------- days */

function Days({ today }: { today: string }) {
  const { canWrite } = useAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [outcome, setOutcome] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const valid = !!from && to >= from && (Date.parse(to) - Date.parse(from)) / 86_400_000 <= 92;
  const q = useQuery({
    queryKey: ["field-attendance", "days", from, to, outcome, search.trim(), page], enabled: valid,
    queryFn: () => fieldAttendance.days({ from, to, outcome: outcome || undefined, q: search.trim() || undefined, page }), placeholderData: (prev) => prev,
  });
  const check = useMutation({
    mutationFn: () => fieldAttendance.check(from, to),
    onSuccess: (r) => toast({ title: checkedText(r), tone: r.failed ? "danger" : "success" }),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
    onSettled: () => { for (const key of ["field-attendance", "attendance"]) void qc.invalidateQueries({ queryKey: [key] }); },
  });
  const change = (set: (v: string) => void) => (e: { target: { value: string } }) => { set(e.target.value); setPage(1); };
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs" style={muted}>From<input type="date" className="pr-input mt-1 w-40" max={to || undefined} value={from} onChange={change(setFrom)} /></label>
        <label className="text-xs" style={muted}>To<input type="date" className="pr-input mt-1 w-40" min={from || undefined} value={to} onChange={change(setTo)} /></label>
        <select aria-label="Result" className="pr-select max-w-44" value={outcome} onChange={change(setOutcome)}>
          <option value="">All results</option>
          {(Object.keys(OUTCOME_LABEL) as FieldOutcome[]).map((o) => <option key={o} value={o}>{OUTCOME_LABEL[o]}</option>)}
        </select>
        <div className="w-60"><SearchInput aria-label="Find a person" placeholder="Name or employee code" value={search} onChange={change(setSearch)} /></div>
        {canWrite && <Button variant="secondary" disabled={!valid} loading={check.isPending} onClick={() => check.mutate()}><RefreshCw size={16} aria-hidden /> Check again</Button>}
      </div>
      {!valid ? <p role="alert" className="text-sm">Choose a first and last day, up to 93 days apart.</p> : q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Totals">
            {(Object.keys(OUTCOME_LABEL) as FieldOutcome[]).map((o) => (
              <div key={o} className="pr-panel px-4 py-3">
                <dt className="text-xs" style={muted}>{OUTCOME_LABEL[o]}</dt>
                <dd className="text-xl font-semibold tabular-nums">{q.data.totals[o]}</dd>
              </div>
            ))}
          </dl>
          {q.data.items.length === 0 ? <EmptyState Icon={MapPinCheck} title="No field days" description="Nothing matches. Finished days appear a few minutes after they end." /> : (
            <Table head={["Employee", "Day", "Result", "Field day", "Attendance now", "Details"]}>
              {q.data.items.map((d) => (
                <Row key={d.id}>
                  <td className="px-4 py-3"><Name day={d} /></td>
                  <td className="whitespace-nowrap px-4 py-3">{fmtDay(d.date)}</td>
                  <td className="whitespace-nowrap px-4 py-3"><Badge tone={OUTCOME_TONE[d.outcome]}>{OUTCOME_LABEL[d.outcome]}</Badge></td>
                  <td className="px-4 py-3"><Work day={d} /></td>
                  <td className="px-4 py-3"><Saved day={d} /></td>
                  <td className="max-w-72 px-4 py-3"><Why day={d} /></td>
                </Row>
              ))}
            </Table>
          )}
          {(q.data.total > PAGE || page > 1) && <Pagination page={page} pageCount={Math.max(1, Math.ceil(q.data.total / PAGE))} onPageChange={setPage} totalItems={q.data.total} pageSize={PAGE} />}
        </>
      )}
    </>
  );
}

/* --------------------------------------------------------------- settings */

function Settings({ saved }: { saved: FieldSettings }) {
  const { canFull } = useAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ from: saved.from ?? saved.today, shiftId: saved.shift?.ready ? saved.shift.id : "" });
  const [turningOff, setTurningOff] = useState(false);
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: (enabled: boolean) => fieldAttendance.saveSettings(enabled ? { enabled, shiftId: form.shiftId, ...(saved.enabled ? {} : { from: form.from }) } : { enabled }),
    onSuccess: (_, enabled) => {
      setTurningOff(false);
      toast({ title: !enabled ? "Field attendance is off" : saved.enabled ? "Settings saved" : "Field attendance is on", tone: "success" });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["field-attendance"] }),
  });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(true); }} className="pr-panel space-y-4 p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold">Field attendance <Badge tone={saved.enabled ? "success" : "neutral"}>{saved.enabled ? "On" : "Off"}</Badge></h2>
        <FormError message={save.isError ? errorText(save.error) : null} />
        {saved.linkedElsewhere > 0 && <Notice>{saved.linkedElsewhere} {saved.linkedElsewhere === 1 ? "person is" : "people are"} linked to a separate HRMS. Their field days go there and are not counted here.</Notice>}
        {saved.shifts.length === 0 && <p className="text-sm">First, add a shift with minimum hours in <Link href="/people/shifts" className="underline">Shifts &amp; Overtime</Link>.</p>}
        <fieldset disabled={!canFull} className="space-y-4">
          {saved.enabled
            ? <p className="text-sm">Field days count from <b>{fmtDay(saved.from!)}</b>. This date cannot change while field attendance is on.</p>
            : <TextInput form={form} set={set} name="from" label="First day" type="date" required hint={`From ${fmtDay(saved.earliestFrom)}. Field days already recorded from this day are checked too.`} />}
          <SelectInput form={form} set={set} name="shiftId" label="Shift" required empty="Choose"
            options={saved.shifts.map((x) => ({ value: x.id, label: `${x.name} (${hours(x.minHours)} minimum)` }))}
            hint="A counted day gets this shift and its minimum hours. Days already counted do not change." />
          {canFull && (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" loading={save.isPending && !turningOff}>{saved.enabled ? "Save" : "Turn on"}</Button>
              {saved.enabled && <Button type="button" variant="secondary" onClick={() => setTurningOff(true)}>Turn off</Button>}
            </div>
          )}
        </fieldset>
      </form>
      <section className="pr-panel space-y-3 p-5 text-sm" aria-label="How a day counts">
        <h2 className="font-semibold">How a day counts</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li><b>Field work</b> needs an approved tour plan, a DCR approved by somebody else, at least one completed visit and 1 km of verified travel.</li>
          <li><b>Office, meeting, training and travel days</b> need an approved tour plan. The employee must also confirm the activity in Travel &amp; Attendance.</li>
          <li>The employee must have recorded a work session, and have no compliance case that blocks attendance.</li>
          <li>Only full-time employees are counted automatically.</li>
          <li>A counted day is present, with no check-in or check-out times and no overtime.</li>
          <li>Leave, a holiday, device punches or a different earlier entry by HR sends the day to Days to check.</li>
          <li>A counted day is never removed automatically. If it later fails its checks, HR decides, unless the plan or DCR only needs approving again.</li>
        </ul>
      </section>
      {turningOff && (
        <Modal open onClose={() => setTurningOff(false)} title="Turn off field attendance?" description="Days already counted stay. New field days are not counted, and days waiting for a decision must be entered by hand. If you turn it on again, you choose a new first day, up to 31 days back.">
          <div className="flex justify-end gap-2">
            <Button variant="secondary" data-modal-close>Cancel</Button>
            <Button variant="destructive" loading={save.isPending} onClick={() => save.mutate(false)}>Turn off</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
