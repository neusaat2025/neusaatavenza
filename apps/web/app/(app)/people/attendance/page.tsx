"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, ChevronLeft, ChevronRight, FileSpreadsheet } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { AttendanceUpload, DayModal, DayStatus, ShiftNotes } from "@/components/people/attendance";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { SearchInput } from "@/components/ui/SearchInput";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { attendance, hours, monthName, shiftMonth, type DayRecord, type DayTotals, type RegisterRow } from "@/lib/attendance";
import { errorText, fmtDay } from "@/lib/hr";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const TABS = [{ id: "day", label: "Day" }, { id: "month", label: "Month" }];
const PAGE = 50;
const localToday = () => new Date().toLocaleDateString("en-CA");

export default function AttendancePage() {
  return <ModuleGuard module="hr_attendance"><AttendanceBody /></ModuleGuard>;
}

function AttendanceBody() {
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_attendance", "write");
  const [tab, setTab] = useState("day");
  const [uploading, setUploading] = useState(false);
  // The server's today, once a list has loaded. Until then the browser's.
  const [today, setToday] = useState(localToday);
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="People" title="Attendance"
        description="Who was present each day, and each person's month. Admins see everyone; managers see the people below them."
        actions={canWrite ? <Button variant="secondary" onClick={() => setUploading(true)}><FileSpreadsheet size={16} aria-hidden /> Upload from Excel</Button> : undefined}
      />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Attendance views" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === "day" ? <DayView today={today} onToday={setToday} /> : <MonthView today={today} />}
      </div>
      {uploading && <AttendanceUpload today={today} onClose={() => setUploading(false)} />}
    </div>
  );
}

/* -------------------------------------------------------------------- day */

function DayView({ today, onToday }: { today: string; onToday: (d: string) => void }) {
  const can = usePermStore((s) => s.can);
  const me = useAuthStore((s) => s.user);
  const canWrite = can("hr_attendance", "write");
  const canFull = can("hr_attendance", "full");
  const [date, setDate] = useState(today);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<RegisterRow | null>(null);
  const [removing, setRemoving] = useState<RegisterRow | null>(null);
  const q = useQuery({
    queryKey: ["attendance", "day", date, search.trim(), page],
    queryFn: async () => {
      const r = await attendance.day({ date, q: search.trim() || undefined, page, pageSize: PAGE });
      onToday(r.today);
      return r;
    },
    placeholderData: (prev) => prev,
  });
  const past = date <= today;
  const mayMark = (r: RegisterRow) => past && (r.user.id !== me?.id || me?.role === "super_admin");
  const move = (by: number) => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + by);
    setDate(d.toISOString().slice(0, 10));
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex items-center gap-1">
          <Button size="sm" variant="secondary" aria-label="Day before" onClick={() => move(-1)}><ChevronLeft size={16} aria-hidden /></Button>
          <input aria-label="Date" type="date" className="pr-input w-44" max={today} value={date} onChange={(e) => { if (e.target.value) { setDate(e.target.value); setPage(1); } }} />
          <Button size="sm" variant="secondary" aria-label="Next day" disabled={date >= today} onClick={() => move(1)}><ChevronRight size={16} aria-hidden /></Button>
        </div>
        <div className="w-64"><SearchInput aria-label="Find a person" placeholder="Name or employee code" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>
      </div>
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : (
        <>
          <Totals totals={q.data.totals} />
          {q.data.items.length === 0 ? <EmptyState Icon={CalendarCheck} title="Nobody to show" description={search ? "Nobody matches that search." : "There are no employee records for this day."} /> : (
            <Table head={["Name", "Status", "In", "Out", "Hours", ""]}>
              {q.data.items.map((r) => (
                <Row key={r.user.id}>
                  <td className="px-4 py-3">
                    <div className="font-medium">{r.user.name}</div>
                    <div className="text-xs" style={muted}>{r.user.employeeCode}</div>
                  </td>
                  <td className="px-4 py-3">
                    <DayStatus record={r.record} expected={r.expected} offDayWork={r.offDayWork} />
                    <ShiftNotes record={r.record} />
                    {r.record?.notes && <div className="mt-1 max-w-64 break-words text-xs" style={muted}>{r.record.notes}</div>}
                  </td>
                  <td className="px-4 py-3 tabular-nums">{r.record?.checkIn ?? "—"}</td>
                  <td className="px-4 py-3 tabular-nums">{r.record?.checkOut ?? "—"}</td>
                  <td className="px-4 py-3 tabular-nums">{hours(r.record?.workedHours ?? null)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    {!r.record && canWrite && mayMark(r) && <Button size="sm" aria-label={`Mark ${r.user.name}`} onClick={() => setOpen(r)}>Mark</Button>}
                    {r.record && canFull && mayMark(r) && (
                      <span className="inline-flex gap-2">
                        <Button size="sm" variant="secondary" aria-label={`Change ${r.user.name}'s day`} onClick={() => setOpen(r)}>Change</Button>
                        {r.record.source !== "field" && <Button size="sm" variant="ghost" aria-label={`Delete ${r.user.name}'s day`} onClick={() => setRemoving(r)}>Delete</Button>}
                      </span>
                    )}
                    {r.user.id === me?.id && me?.role !== "super_admin" && <span className="text-xs" style={muted}>Your own day</span>}
                  </td>
                </Row>
              ))}
            </Table>
          )}
          {q.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(q.data.total / PAGE)} onPageChange={setPage} totalItems={q.data.total} pageSize={PAGE} />}
        </>
      )}
      {open && <DayModal person={open.user} date={date} record={open.record} onClose={() => setOpen(null)} />}
      {removing?.record && <DeleteDay row={removing} record={removing.record} onClose={() => setRemoving(null)} />}
    </div>
  );
}

function Totals({ totals }: { totals: DayTotals }) {
  const items: Array<[string, number]> = [
    ["Present", totals.present], ["Half day", totals.half_day], ["Absent", totals.absent], ["On leave", totals.on_leave],
    // Not marked, and not expected to work: approved leave, a holiday or a weekly off.
    ["Day off", totals.offToday + totals.holiday], ["Not marked", totals.notMarked],
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Totals for the day">
      {items.map(([label, n]) => (
        <div key={label} className="pr-panel px-4 py-3">
          <dt className="text-xs" style={muted}>{label}</dt>
          <dd className="text-xl font-semibold tabular-nums" style={label === "Not marked" && n > 0 ? { color: "var(--pr-warning-600)" } : undefined}>{n}</dd>
        </div>
      ))}
    </dl>
  );
}

function DeleteDay({ row, record, onClose }: { row: RegisterRow; record: DayRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const remove = useMutation({
    mutationFn: () => attendance.remove(record.id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["attendance"] }); toast({ title: "Day deleted", tone: "success" }); onClose(); },
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });
  return (
    <Modal open onClose={onClose} title="Delete this day?" description={`${row.user.name}, ${fmtDay(record.date)}. The day will show as not marked.`}>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" data-modal-close>Cancel</Button>
        <Button variant="destructive" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ month */

function MonthView({ today }: { today: string }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ["attendance", "month", month, search.trim(), page],
    queryFn: () => attendance.month({ month, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  const go = (m: string) => { setMonth(m); setPage(1); };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex items-center gap-1">
          <Button size="sm" variant="secondary" aria-label="Month before" onClick={() => go(shiftMonth(month, -1))}><ChevronLeft size={16} aria-hidden /></Button>
          <span className="w-36 text-center text-sm font-medium">{monthName(month)}</span>
          <Button size="sm" variant="secondary" aria-label="Next month" disabled={month >= today.slice(0, 7)} onClick={() => go(shiftMonth(month, 1))}><ChevronRight size={16} aria-hidden /></Button>
        </div>
        <div className="w-64"><SearchInput aria-label="Find a person" placeholder="Name or employee code" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>
      </div>
      <p className="text-xs" style={muted}>Counts days up to today. &quot;Not marked&quot; is working days with no attendance, holiday or approved leave.</p>
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : q.data.items.length === 0 ? (
        <EmptyState Icon={CalendarCheck} title="Nobody to show" description={search ? "Nobody matches that search." : "There are no employee records for this month."} />
      ) : (
        <>
          <Table head={["Name", "Present", "Half days", "Absent", "On leave", "Holidays", "Hours", "Not marked"]}>
            {q.data.items.map((r) => (
              <Row key={r.user.id}>
                <td className="px-4 py-3"><div className="font-medium">{r.user.name}</div><div className="text-xs" style={muted}>{r.user.employeeCode}</div></td>
                {[r.present, r.halfDays, r.absent, r.onLeave, r.holidays].map((n, i) => <td key={i} className="px-4 py-3 tabular-nums">{n}</td>)}
                <td className="px-4 py-3 tabular-nums">{hours(r.hours)}</td>
                <td className="px-4 py-3 tabular-nums" style={r.notMarked ? { color: "var(--pr-warning-600)", fontWeight: 600 } : undefined}>{r.notMarked}</td>
              </Row>
            ))}
          </Table>
          {q.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(q.data.total / PAGE)} onPageChange={setPage} totalItems={q.data.total} pageSize={PAGE} />}
        </>
      )}
    </div>
  );
}
