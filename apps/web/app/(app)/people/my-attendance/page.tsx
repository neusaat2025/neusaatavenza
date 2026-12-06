"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, UserRound } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { DayStatus, ShiftNotes } from "@/components/people/attendance";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { ApiError } from "@/lib/apiClient";
import { attendance, hours, monthName, shiftMonth } from "@/lib/attendance";
import { fmtDay } from "@/lib/hr";
import { usePermStore } from "@/stores/permStore";

export default function MyAttendancePage() {
  return <ModuleGuard module="hr_my_attendance"><MyAttendance /></ModuleGuard>;
}

const weekday = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });

function MyAttendance() {
  const canLeave = usePermStore((s) => s.can)("hr_my_leave", "write");
  const [month, setMonth] = useState<string>();
  const q = useQuery({
    queryKey: ["attendance", "mine", month ?? "current"],
    queryFn: () => attendance.mine(month),
    placeholderData: (prev) => prev,
    retry: (count, e) => !(e instanceof ApiError && e.status === 404) && count < 2,
  });
  const noRecord = q.error instanceof ApiError && q.error.status === 404;
  const shown = q.data?.month;
  const s = q.data?.summary;

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="My attendance" description="Your days as marked by your manager or HR, or recorded by a device or a field day. Ask HR if something is wrong." />
      {noRecord ? <EmptyState Icon={UserRound} title="No employee record yet" description="Ask your HR team to add your employee record." /> : q.isError ? <LoadError error={q.error} /> : !q.data || !s ? <Loading /> : (
        <>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="secondary" aria-label="Month before" disabled={shown! <= q.data.joiningDate.slice(0, 7)} onClick={() => setMonth(shiftMonth(shown!, -1))}><ChevronLeft size={16} aria-hidden /></Button>
            <span className="w-36 text-center text-sm font-medium">{monthName(shown!)}</span>
            <Button size="sm" variant="secondary" aria-label="Next month" disabled={shown! >= q.data.today.slice(0, 7)} onClick={() => setMonth(shiftMonth(shown!, 1))}><ChevronRight size={16} aria-hidden /></Button>
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5" aria-label="Month totals">
            {([["Present", s.present], ["Half days", s.halfDays], ["Absent", s.absent], ["On leave", s.onLeave], ["Hours", hours(s.hours)]] as const).map(([label, n]) => (
              <div key={label} className="pr-panel px-4 py-3">
                <dt className="text-xs" style={muted}>{label}</dt>
                <dd className="text-xl font-semibold tabular-nums">{n}</dd>
              </div>
            ))}
          </dl>
          {q.data.days.length === 0 ? <p className="text-sm" style={muted}>Nothing to show for this month yet.</p> : (
            <Table head={["Date", "Status", "In", "Out", "Hours"]}>
              {q.data.days.map((d) => (
                <Row key={d.date}>
                  <td className="px-4 py-3"><span className="font-medium">{fmtDay(d.date)}</span> <span style={muted}>{weekday(d.date)}</span></td>
                  <td className="px-4 py-3">
                    <DayStatus record={d.record} expected={d.expected} offDayWork={d.offDayWork} />
                    <ShiftNotes record={d.record} />
                    {d.offDayWork && canLeave && <Link href="/people/leave" className="mt-1 block text-xs underline underline-offset-2">Claim comp-off</Link>}
                  </td>
                  <td className="px-4 py-3 tabular-nums">{d.record?.checkIn ?? "—"}</td>
                  <td className="px-4 py-3 tabular-nums">{d.record?.checkOut ?? "—"}</td>
                  <td className="px-4 py-3 tabular-nums">{hours(d.record?.workedHours ?? null)}</td>
                </Row>
              ))}
            </Table>
          )}
        </>
      )}
    </div>
  );
}
