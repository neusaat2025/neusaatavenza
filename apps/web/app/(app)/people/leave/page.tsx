"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Plus, UserRound } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { CompOffDecisionModal, CompOffTable, MyCompOff } from "@/components/people/comp-off";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { BalanceTable, DecisionModal, LoadError, Loading, Row, StatusCell, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { ApiError } from "@/lib/apiClient";
import { errorText, fmtDay, type Named } from "@/lib/hr";
import {
  LEAVE_LABEL, LEAVE_STATUS_LABEL, LEAVE_STATUS_TONE, dayCount, leave, leaveDates, waitingRevocation,
  type BalanceSheet, type CompOff, type LeaveRequest, type MyLeave,
} from "@/lib/leave";
import { usePermStore } from "@/stores/permStore";

export default function MyLeavePage() {
  return <ModuleGuard module="hr_my_leave"><MyLeavePageBody /></ModuleGuard>;
}

function MyLeavePageBody() {
  const canWrite = usePermStore((s) => s.can)("hr_my_leave", "write");
  const [year, setYear] = useState<number>();
  const [applying, setApplying] = useState(false);
  const q = useQuery({
    queryKey: ["leave", "mine", year ?? "current"],
    queryFn: () => leave.mine(year),
    placeholderData: (prev) => prev,
    // No employee record is an answer, not a failure to retry.
    retry: (count, e) => !(e instanceof ApiError && e.status === 404) && count < 2,
  });
  const noRecord = q.error instanceof ApiError && q.error.status === 404;
  const thisYear = q.data ? Number(q.data.today.slice(0, 4)) : 0;
  const today = q.data?.today ?? new Date().toLocaleDateString("en-CA");
  const people = useQuery({ queryKey: ["leave", "people"], queryFn: leave.people, enabled: canWrite });
  const others = people.data?.items ?? [];
  const own = !noRecord && !!q.data;

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="People" title="My leave" description="Days are held as soon as you apply, and returned if the request is rejected or cancelled."
        actions={canWrite && (own || (noRecord && others.length > 0)) ? <Button onClick={() => setApplying(true)}><Plus size={16} aria-hidden /> Apply for leave</Button> : undefined}
      />
      {/* Managers without an employee record still decide their team's requests. */}
      <Approvals canWrite={canWrite} />
      {noRecord ? (
        <EmptyState Icon={UserRound} title="No employee record yet" description="Ask your HR team to add your employee record before you apply for leave." />
      ) : q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : (
        <>
          <section aria-label="Balance" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold">Balance</h2>
              <select aria-label="Year" className="pr-select max-w-32" value={q.data.year} onChange={(e) => setYear(Number(e.target.value))}>
                {[thisYear - 1, thisYear, thisYear + 1].map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </div>
            <BalanceTable sheet={q.data} />
          </section>
          <MyRequests data={q.data} canWrite={canWrite} />
          <MyCompOff canWrite={canWrite} today={today} />
          <section aria-label="Holidays" className="space-y-3">
            <h2 className="text-sm font-semibold">Holidays in {q.data.year}</h2>
            {q.data.holidays.length === 0 ? <p className="text-sm" style={muted}>No holidays added yet.</p> : (
              <ul className="pr-panel grid gap-2 p-4 text-sm sm:grid-cols-2">
                {q.data.holidays.map((h) => <li key={h.id}><span className="font-medium">{h.name}</span> <span style={muted}>{fmtDay(h.date)}</span></li>)}
              </ul>
            )}
          </section>
        </>
      )}
      {(q.data || noRecord) && <TeamAway today={today} />}
      {applying && <ApplyModal self={own} people={others} today={today} onClose={() => setApplying(false)} />}
    </div>
  );
}

function Approvals({ canWrite }: { canWrite: boolean }) {
  const q = useQuery({ queryKey: ["leave", "approvals"], queryFn: leave.approvals });
  const [open, setOpen] = useState<LeaveRequest | null>(null);
  const [compOff, setCompOff] = useState<CompOff | null>(null);
  if (q.isError) return <LoadError error={q.error} />;
  const { items = [], compOffs = [] } = q.data ?? {};
  if (!items.length && !compOffs.length) return null;
  return (
    <section aria-label="Waiting for your decision" className="space-y-3">
      <h2 className="text-sm font-semibold">Waiting for your decision ({items.length + compOffs.length})</h2>
      {items.length > 0 && compOffs.length > 0 && <h3 className="text-xs font-semibold uppercase tracking-wide" style={muted}>Leave</h3>}
      {items.length > 0 && <Table head={["Name", "Leave", "Dates", "Request", ""]}>
        {items.map((r) => (
          <Row key={r.id}>
            <td className="px-4 py-3 font-medium">{r.user.name}</td>
            <td className="px-4 py-3">{LEAVE_LABEL[r.leaveType]}, {dayCount(r.days)}</td>
            <td className="px-4 py-3">{leaveDates(r)}</td>
            <td className="px-4 py-3">{waitingRevocation(r) ? "Take back approved leave" : "New leave"}</td>
            <td className="px-4 py-3 text-right">{canWrite && <Button size="sm" aria-label={`Review ${r.user.name}'s request`} onClick={() => setOpen(r)}>Review</Button>}</td>
          </Row>
        ))}
      </Table>}
      {compOffs.length > 0 && (
        <>
        <h3 className="text-xs font-semibold uppercase tracking-wide" style={muted}>Comp-off claims</h3>
        <CompOffTable items={compOffs} showName action={(c) => canWrite && <Button size="sm" aria-label={`Review ${c.user.name}'s comp-off`} onClick={() => setCompOff(c)}>Review</Button>} />
        </>
      )}
      {compOff && <CompOffDecisionModal item={compOff} asAdmin={false} onClose={() => setCompOff(null)} />}
      {open && <DecisionModal request={open} asAdmin={false} onClose={() => setOpen(null)} />}
    </section>
  );
}

function MyRequests({ data, canWrite }: { data: MyLeave; canWrite: boolean }) {
  const [changing, setChanging] = useState<LeaveRequest | null>(null);
  return (
    <section aria-label="My requests" className="space-y-3">
      <h2 className="text-sm font-semibold">My requests</h2>
      {data.requests.length === 0 ? (
        <EmptyState Icon={CalendarDays} title={`No leave requests in ${data.year}`} description="Requests you send will appear here." />
      ) : (
        <Table head={["Leave", "Dates", "Status", ""]}>
          {data.requests.map((r) => (
            <Row key={r.id}>
              <td className="px-4 py-3">
                <div className="font-medium">{LEAVE_LABEL[r.leaveType]}, {dayCount(r.days)}</div>
                <div className="max-w-72 break-words text-xs" style={muted}>{r.reason}</div>
                {r.appliedForThem && <div className="text-xs" style={muted}>Applied for you</div>}
              </td>
              <td className="px-4 py-3">{leaveDates(r)}</td>
              <StatusCell request={r} />
              <td className="px-4 py-3 text-right">
                {canWrite && r.status === "pending" && <Button size="sm" variant="secondary" onClick={() => setChanging(r)}>Cancel</Button>}
                {canWrite && r.status === "approved" && !waitingRevocation(r) && <Button size="sm" variant="secondary" onClick={() => setChanging(r)}>Take back</Button>}
              </td>
            </Row>
          ))}
        </Table>
      )}
      {changing && <ChangeModal request={changing} onClose={() => setChanging(null)} />}
    </section>
  );
}

/** Cancel a waiting request, or ask to take back approved leave. */
function ChangeModal({ request, onClose }: { request: LeaveRequest; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({});
  const approved = request.status === "approved";
  const save = useMutation({
    mutationFn: () => (approved ? leave.takeBack(request.id, form.reason ?? "") : leave.cancel(request.id)),
    onSuccess: () => { toast({ title: approved ? "Sent for a decision" : "Request cancelled", tone: "success" }); onClose(); },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["leave"] }),
  });
  return (
    <Modal
      open onClose={onClose} title={approved ? "Take back this leave?" : "Cancel this request?"}
      description={`${leaveDates(request)}. ${approved ? "Your manager or an admin must agree. The leave stands until they do." : "The days go back to your balance."}`}
    >
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        {approved && <TextInput form={form} set={(key, value) => setForm({ [key]: value })} name="reason" label="Reason" required />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Keep it</Button>
          <Button type="submit" loading={save.isPending}>{approved ? "Send" : "Cancel request"}</Button>
        </div>
      </form>
    </Modal>
  );
}

function ApplyModal({ self, people, today, onClose }: { self: boolean; people: Named[]; today: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({});
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const userId = form.userId || undefined;
  const ready = self || !!userId;
  const startDate = form.startDate ?? "";
  const endDate = form.endDate || startDate;
  const oneDay = startDate !== "" && startDate === endDate;
  const halfDay = oneDay ? form.halfDay || undefined : undefined;

  // The balance of the chosen person, for the year being applied for.
  const thisYear = Number(today.slice(0, 4));
  const year = startDate ? Number(startDate.slice(0, 4)) : thisYear;
  const usable = year === thisYear || year === thisYear + 1;
  const sheet = useQuery<BalanceSheet>({
    queryKey: ["leave", "apply", userId ?? "self", year],
    queryFn: () => (userId ? leave.balancesOf(userId, year) : leave.mine(year)),
    enabled: usable && ready,
  });
  const types = (sheet.data?.balances ?? []).filter((b) => b.available && b.allowedNow);
  const chosen = types.find((b) => b.leaveType === form.leaveType);
  const preview = useQuery({
    queryKey: ["leave", "preview", userId ?? "self", startDate, endDate, halfDay ?? ""],
    queryFn: () => leave.preview({ startDate, endDate, halfDay, userId }),
    enabled: startDate !== "" && usable && ready,
    retry: false,
  });
  const save = useMutation({
    mutationFn: () => leave.apply({ leaveType: form.leaveType, startDate, endDate, halfDay: halfDay ?? null, reason: form.reason, userId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["leave"] });
      toast({ title: "Leave request sent", tone: "success" });
      onClose();
    },
  });
  const rules = chosen && [
    chosen.remaining === null ? null : `${dayCount(chosen.remaining)} left in ${year}`,
    chosen.minDays > 0.5 ? `at least ${dayCount(chosen.minDays)}` : null,
    chosen.maxDays === null ? null : `up to ${dayCount(chosen.maxDays)} at a time`,
    chosen.noticeDays ? `apply ${dayCount(chosen.noticeDays)} before` : null,
  ].filter(Boolean).join(", ");

  return (
    <Modal open onClose={onClose} title="Apply for leave" protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        {people.length > 0 && (
          <SelectInput
            form={form} set={(_, value) => setForm((f) => ({ ...f, userId: value, leaveType: "" }))} name="userId" label="Who is this for?" required={!self}
            empty={self ? "Myself" : "Choose a person"} options={people.map((p) => ({ value: p.id, label: p.name }))}
          />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput form={form} set={set} name="startDate" label="First day" type="date" required />
          <TextInput form={form} set={set} name="endDate" label="Last day" type="date" hint="Leave empty for one day" />
        </div>
        {oneDay && (
          <SelectInput form={form} set={set} name="halfDay" label="Length" empty="Full day" options={[{ value: "first_half", label: "First half" }, { value: "second_half", label: "Second half" }]} />
        )}
        {sheet.isError && <FormError message={errorText(sheet.error)} />}
        <SelectInput
          form={form} set={set} name="leaveType" label="Type of leave" required empty="Choose a type" hint={rules || undefined}
          options={types.map((b) => ({ value: b.leaveType, label: LEAVE_LABEL[b.leaveType] }))}
        />
        <TextInput form={form} set={set} name="reason" label="Reason" required hint="Only the employee, their manager and company admins can read this." />
        <p role="status" className="text-sm">
          {startDate !== "" && (!usable ? "You can apply for this year or next year." : preview.isError ? errorText(preview.error) : preview.data ? `This uses ${dayCount(preview.data.days)}. Weekly offs and holidays are not counted.` : "")}
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Send request</Button>
        </div>
      </form>
    </Modal>
  );
}

const TEAM_DAYS = 30;

function TeamAway({ today }: { today: string }) {
  const to = new Date(Date.parse(today) + TEAM_DAYS * 86_400_000).toISOString().slice(0, 10);
  const q = useQuery({ queryKey: ["leave", "team", today], queryFn: () => leave.team(today, to) });
  if (!q.data?.items.length) return null;
  return (
    <section aria-label="Team" className="space-y-3">
      <h2 className="text-sm font-semibold">Your team, next {TEAM_DAYS} days</h2>
      <Table head={["Name", "Away", "Status"]}>
        {q.data.items.map((r) => (
          <Row key={r.id}>
            <td className="px-4 py-3 font-medium">{r.user.name}</td>
            <td className="px-4 py-3">{leaveDates(r)}</td>
            <td className="px-4 py-3"><Badge tone={LEAVE_STATUS_TONE[r.status]}>{LEAVE_STATUS_LABEL[r.status]}</Badge></td>
          </Row>
        ))}
      </Table>
    </section>
  );
}
