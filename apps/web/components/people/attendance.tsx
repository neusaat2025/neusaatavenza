"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import {
  ATTENDANCE_LABEL, ATTENDANCE_STATUSES, ATTENDANCE_TONE, WORKED, attendance, expectedText, hours,
  type AttendanceStatus, type DayRecord, type Expected, type UploadResult, type UploadRow,
} from "@/lib/attendance";
import { downloadAttendanceTemplate, readAttendanceFile } from "@/lib/attendanceExcel";
import { errorText, fmtDay } from "@/lib/hr";

const statusOptions = ATTENDANCE_STATUSES.map((value) => ({ value, label: ATTENDANCE_LABEL[value] }));

/** The status if marked, otherwise what the day was expected to be. */
export function DayStatus({ record, expected, offDayWork }: { record: DayRecord | null; expected: Expected; offDayWork: boolean }) {
  const note = expectedText(expected);
  if (!record) return note ? <span className="text-sm" style={muted}>{note}</span> : <Badge tone="warning">Not marked</Badge>;
  return (
    <div>
      <Badge tone={ATTENDANCE_TONE[record.status]}>{ATTENDANCE_LABEL[record.status]}</Badge>
      {record.source === "field" && <div className="mt-1 text-xs" style={muted}>From field day</div>}
      {record.source === "biometric" && <div className="mt-1 text-xs" style={muted}>From device</div>}
      {offDayWork && <div className="mt-1 text-xs" style={muted}>Worked on a {expected?.kind === "holiday" ? "holiday" : "weekly off"}</div>}
      {!offDayWork && expected?.kind === "leave" && <div className="mt-1 text-xs" style={muted}>{note}</div>}
    </div>
  );
}

/** The shift that matched, and anything worth noticing about it. */
export function ShiftNotes({ record }: { record: DayRecord | null }) {
  if (!record?.shift) return null;
  const late = record.lateMinutes;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1 text-xs" style={muted}>
      <span>{record.shift.name} shift</span>
      {late > 0 && <Badge tone="warning">Late {late < 60 ? `${late} min` : `${Math.floor(late / 60)} h${late % 60 ? ` ${late % 60} min` : ""}`}</Badge>}
      {record.isLessHours && <Badge tone="warning">Short hours</Badge>}
      {record.beyondShiftHours > 0 && <Badge tone="info">Beyond shift {hours(record.beyondShiftHours)}</Badge>}
    </div>
  );
}

/** Mark a day, or change a saved one. */
export function DayModal({ person, date, record, onClose }: {
  person: { id: string; name: string }; date: string; record: DayRecord | null; onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({
    status: record?.status ?? "present", checkIn: record?.checkIn ?? "", checkOut: record?.checkOut ?? "", notes: record?.notes ?? "",
  });
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const status = form.status as AttendanceStatus;
  const timed = WORKED.includes(status);
  const save = useMutation({
    mutationFn: () => {
      const body = { status, checkIn: timed ? form.checkIn || null : null, checkOut: timed ? form.checkOut || null : null, notes: form.notes?.trim() || null };
      return record ? attendance.edit(record.id, body) : attendance.mark({ userId: person.id, date, ...body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["attendance"] });
      toast({ title: record ? "Attendance changed" : "Attendance marked", tone: "success" });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title={`${person.name}, ${fmtDay(date)}`} description={record ? "Change the saved day." : "Mark this day."} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <SelectInput form={form} set={set} name="status" label="Status" options={statusOptions} required />
        {timed && (
          <div className="grid grid-cols-2 gap-3">
            <TimeInput form={form} set={set} name="checkIn" label="Check in" required />
            <TimeInput form={form} set={set} name="checkOut" label="Check out" hint="Earlier than check-in means the next morning" />
          </div>
        )}
        <TextInput form={form} set={set} name="notes" label="Note" />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function TimeInput({ form, set, name, label, required, hint }: { form: FormValues; set: (k: string, v: string) => void; name: string; label: string; required?: boolean; hint?: string }) {
  const id = `f-${name}`;
  return (
    <Field label={label} htmlFor={id} required={required} hint={hint}>
      <input id={id} type="time" required={required} className="pr-input" value={form[name] ?? ""} onChange={(e) => set(name, e.target.value)} />
    </Field>
  );
}

const firstOfMonth = (today: string) => `${today.slice(0, 7)}-01`;

/** Download a sheet for a date range, fill it in, upload it, check, then save. */
export function AttendanceUpload({ today, onClose }: { today: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [range, setRange] = useState<FormValues>({ from: firstOfMonth(today), to: today });
  const [rows, setRows] = useState<{ list: UploadRow[]; lines: number[] } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [check, setCheck] = useState<UploadResult | null>(null);
  const reset = () => { setRows(null); setErrors([]); setCheck(null); };
  const setDate = (key: string, value: string) => { setRange((r) => ({ ...r, [key]: value })); reset(); };
  const days = range.from && range.to ? (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 + 1 : 0;
  const rangeError = !range.from || !range.to ? "Choose both dates." : days < 1 ? "The end date is before the start date." : days > 31 ? "Choose up to 31 days." : range.to > today ? "Attendance is only for days already past." : null;

  const download = useMutation({
    mutationFn: async () => {
      const data = await attendance.template(range.from!, range.to!);
      if (!data.people.length) throw new Error("There is nobody you can mark for these dates.");
      downloadAttendanceTemplate(range.from!, range.to!, data.people, data.records);
    },
  });
  const read = useMutation({
    mutationFn: async (file: File) => {
      reset();
      const { people } = await attendance.template(range.from!, range.to!);
      const parsed = await readAttendanceFile(file, range.from!, range.to!, people);
      setErrors(parsed.errors);
      if (parsed.errors.length) return;
      const result = await attendance.upload(parsed.rows, true);
      setRows({ list: parsed.rows, lines: parsed.rowNumbers });
      setCheck(result);
      setErrors(result.problems.map((p) => `Row ${parsed.rowNumbers[p.row] ?? p.row + 2}: ${p.message}`));
    },
  });
  const save = useMutation({
    mutationFn: () => attendance.upload(rows!.list, false),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["attendance"] });
      toast({ title: `Attendance saved: ${r.added} added, ${r.updated} changed`, tone: "success" });
      onClose();
    },
  });
  const failed = [download, read, save].find((m) => m.isError);
  const changes = check && !check.problemCount ? check.added + check.updated : 0;

  return (
    <Modal open onClose={onClose} title="Upload attendance from Excel" description="Up to 31 days at a time. Nothing is saved until every row is right." maxWidth={600}>
      <div className="space-y-4 text-sm">
        <FormError message={failed ? errorText(failed.error, failed.error instanceof Error ? failed.error.message : undefined) : null} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="From" htmlFor="up-from"><input id="up-from" type="date" max={today} className="pr-input" value={range.from} onChange={(e) => setDate("from", e.target.value)} /></Field>
          <Field label="To" htmlFor="up-to"><input id="up-to" type="date" max={today} className="pr-input" value={range.to} onChange={(e) => setDate("to", e.target.value)} /></Field>
        </div>
        {rangeError && <p role="alert" className="text-sm" style={{ color: "var(--pr-danger-600)" }}>{rangeError}</p>}
        <div>
          <Button variant="secondary" disabled={!!rangeError} loading={download.isPending} onClick={() => download.mutate()}><Download size={14} aria-hidden /> Download the sheet</Button>
          <p className="mt-1 text-xs" style={muted}>One row for each person and day, with what is already saved.</p>
        </div>
        <Field label="Upload the filled-in sheet" htmlFor="attendance-file">
          <input
            id="attendance-file" type="file" accept=".xlsx" disabled={!!rangeError || read.isPending}
            // Cleared, so choosing the same file again after fixing it works.
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) read.mutate(file); }}
          />
        </Field>
        {read.isPending && <p role="status" style={muted}>Checking the file…</p>}
        {errors.length > 0 && (
          <div role="alert" className="pr-alert pr-alert-danger block">
            <p className="font-medium">{errors.length === 1 ? "1 row needs fixing" : `${errors.length} rows need fixing`}. Nothing has been saved.</p>
            <ul className="mt-2 max-h-48 list-disc space-y-1 overflow-y-auto pl-5">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
          </div>
        )}
        {check && !check.problemCount && (
          <p role="status" className="font-medium">{check.added} to add, {check.updated} to change, {check.unchanged} already the same</p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={!changes} onClick={() => save.mutate()}>Save {changes ? changes : ""} {changes === 1 ? "day" : "days"}</Button>
        </div>
      </div>
    </Modal>
  );
}
