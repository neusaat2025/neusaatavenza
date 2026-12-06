"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Cake, LayoutDashboard } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { fmtDay } from "@/lib/hr";
import { hrDashboard, type Birthday, type DayCounts, type HrDashboard, type UpcomingHoliday } from "@/lib/hrTools";
import { LEAVE_LABEL, type LeaveType } from "@/lib/leave";

export default function HrDashboardPage() {
  return <ModuleGuard module="hr_self"><Dashboard /></ModuleGuard>;
}

const TYPE_LABEL: Record<string, string> = { full_time: "Full time", part_time: "Part time", contract: "Contract", intern: "Intern", wage: "Wage workers" };
const panel = "pr-panel space-y-3 p-4";
const monthOf = (today: string) => new Date(`${today}T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", timeZone: "UTC" });

function Dashboard() {
  const q = useQuery({ queryKey: ["hr", "dashboard"], queryFn: hrDashboard, refetchInterval: 60_000 });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { today, me, team, company, licencesToRenew } = q.data;
  if (!me && !team && !company && licencesToRenew === null) return <EmptyState Icon={LayoutDashboard} title="Nothing to show yet" description="Ask your HR team to add your employee record." />;
  return (
    <div className="space-y-8">
      <PageHeader eyebrow="People" title="HR dashboard" description={`${fmtDay(today)}. ${company ? "The whole company, your team and your own month." : team ? "Your team today and your own month." : "Your month at a glance."}`} />
      {company && <Company data={company} today={today} licences={licencesToRenew} />}
      {!company && licencesToRenew !== null && (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5" aria-label="Licences"><LicencesTile value={licencesToRenew} /></dl>
      )}
      {team && <Team data={team} />}
      {me && <Me data={me} today={today} shared={!company} />}
    </div>
  );
}

/* ---------------------------------------------------------------- pieces */

function Tile({ label, value, hint, href, tone }: { label: string; value: React.ReactNode; hint?: string; href?: string; tone?: "warning" }) {
  const body = (
    <>
      <dt className="text-xs" style={muted}>{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums" style={tone ? { color: "var(--pr-warning-600)" } : undefined}>{value}</dd>
      {hint && <dd className="text-xs" style={muted}>{hint}</dd>}
    </>
  );
  return href ? <Link href={href} className="pr-panel block px-4 py-3 hover:shadow-sm">{body}</Link> : <div className="pr-panel px-4 py-3">{body}</div>;
}

function Today({ counts, total }: { counts: DayCounts; total: number }) {
  const items: Array<[string, number, string?]> = [
    ["Present", counts.present + counts.halfDay, counts.halfDay ? `${counts.halfDay} half day` : undefined],
    ["Working from home", counts.workFromHome], ["On leave", counts.onLeave], ["Absent", counts.absent],
    ["Holiday or weekly off", counts.dayOff], ["Not marked yet", counts.notMarked],
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label={`Today, ${total} people`}>
      {items.map(([label, n, hint]) => <Tile key={label} label={label} value={n} hint={hint} tone={label === "Not marked yet" && n > 0 ? "warning" : undefined} />)}
    </dl>
  );
}

/** One series, one hue: a bar per item with its value written beside it, and the breakdown on hover. */
function Bars({ items, label }: { items: Array<{ key: string; label: string; value: number; detail?: string }>; label: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="space-y-2" aria-label={label}>
      {items.map((i) => (
        <li key={i.key} className="grid grid-cols-[9.5rem_1fr_2.5rem] items-center gap-2 text-sm" title={i.detail ?? i.label}>
          <span className="truncate" style={muted}>{i.label}</span>
          <span className="h-3 rounded-sm" style={{ background: "var(--pr-surface-raised)" }}>
            <span className="block h-3 rounded-sm" style={{ width: `${(i.value / max) * 100}%`, background: "var(--pr-brand-500)", minWidth: i.value ? 4 : 0 }} />
          </span>
          <span className="text-right tabular-nums">{i.value}</span>
        </li>
      ))}
    </ul>
  );
}

function Holidays({ items }: { items: UpcomingHoliday[] }) {
  return (
    <section className={panel} aria-label="Upcoming holidays">
      <h2 className="text-sm font-semibold">Upcoming holidays</h2>
      {items.length === 0 ? <p className="text-sm" style={muted}>None listed.</p> : (
        <ul className="space-y-1 text-sm">{items.map((h) => <li key={`${h.date}${h.name}`} className="flex justify-between gap-2"><span>{h.name}</span><span style={muted}>{fmtDay(h.date)}</span></li>)}</ul>
      )}
    </section>
  );
}

function Birthdays({ items, today }: { items: Birthday[]; today: string }) {
  const todayDay = Number(today.slice(8));
  return (
    <section className={panel} aria-label="Birthdays this month">
      <h2 className="flex items-center gap-1 text-sm font-semibold"><Cake size={14} aria-hidden /> Birthdays in {monthOf(today)}</h2>
      {items.length === 0 ? <p className="text-sm" style={muted}>None this month.</p> : (
        <ul className="space-y-1 text-sm">
          {items.map((b) => (
            <li key={b.id} className="flex justify-between gap-2">
              <span>{b.name} {b.day === todayDay && <Badge tone="success">Today</Badge>}</span>
              <span style={muted}>{b.day} {monthOf(today).slice(0, 3)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* --------------------------------------------------------------- company */

function LicencesTile({ value }: { value: number }) {
  return <Tile label="Licences to renew" value={value} hint="Expired or inside their warning days" href="/people/licences" tone={value ? "warning" : undefined} />;
}

function Company({ data, today, licences }: { data: NonNullable<HrDashboard["company"]>; today: string; licences: number | null }) {
  const weekday = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", timeZone: "UTC" });
  return (
    <section aria-label="Company" className="space-y-4">
      <h2 className="text-base font-semibold">Company</h2>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="People working" value={data.people} hint={data.byType ? Object.entries(data.byType).map(([k, n]) => `${n} ${TYPE_LABEL[k]?.toLowerCase() ?? k}`).join(", ") : undefined} href={data.byType ? "/people/employees" : undefined} />
        {data.joinedThisMonth !== undefined && <Tile label={`Joined in ${monthOf(today)}`} value={data.joinedThisMonth} />}
        {data.leftThisMonth !== undefined && <Tile label={`Left in ${monthOf(today)}`} value={data.leftThisMonth} />}
        {data.onLongLeave !== undefined && <Tile label="On long leave" value={data.onLongLeave} />}
      </dl>
      {data.today && (<><h3 className="text-sm font-semibold">Today</h3><Today counts={data.today} total={data.people} /></>)}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Waiting">
        {data.leaveWaiting !== undefined && <Tile label="Leave waiting" value={data.leaveWaiting} href="/people/leave-admin" tone={data.leaveWaiting ? "warning" : undefined} />}
        {data.compOffWaiting !== undefined && <Tile label="Comp-off waiting" value={data.compOffWaiting} href="/people/leave-admin" />}
        {data.waiting && <Tile label="Reactivations waiting" value={data.waiting.reactivations} href="/people/employees" />}
        {data.waiting && <Tile label="Documents to check" value={data.waiting.unverifiedDocuments} href="/people/employees" />}
        {data.waiting && <Tile label="Documents expiring" value={data.waiting.expiringDocuments} hint="Expired or within 30 days" href="/people/employees" tone={data.waiting.expiringDocuments ? "warning" : undefined} />}
        {licences !== null && <LicencesTile value={licences} />}
      </dl>
      <div className="grid gap-4 lg:grid-cols-2">
        {data.week && (
          <section className={panel} aria-label="Present in the last seven days">
            <h3 className="text-sm font-semibold">Present in the last seven days</h3>
            <Bars label="Present each day" items={data.week.map((d) => ({
              key: d.day, label: weekday(d.day), value: d.present + d.halfDay,
              detail: `${d.present} present, ${d.halfDay} half day, ${d.absent} absent, ${d.onLeave} on leave`,
            }))} />
            <p className="text-xs" style={muted}>Marked attendance only. Half days count as present. Hover for the breakdown.</p>
          </section>
        )}
        {data.departments && (
          <section className={panel} aria-label="People by department">
            <h3 className="text-sm font-semibold">People by department</h3>
            <Bars label="People by department" items={data.departments.map((d) => ({ key: d.name, label: d.name, value: d.count }))} />
          </section>
        )}
        {data.recentLeave && (
          <section className={panel} aria-label="Latest leave requests">
            <h3 className="text-sm font-semibold">Latest leave requests</h3>
            {data.recentLeave.length === 0 ? <p className="text-sm" style={muted}>None yet.</p> : (
              <ul className="space-y-1 text-sm">
                {data.recentLeave.map((r) => (
                  <li key={r.id} className="flex flex-wrap justify-between gap-2">
                    <span>{r.user.name} <span style={muted}>{LEAVE_LABEL[r.leaveType as LeaveType] ?? r.leaveType}, {r.days} {r.days === 1 ? "day" : "days"}</span></span>
                    <span style={muted}>{fmtDay(r.startDate)} · {r.status === "pending" ? "waiting" : r.status}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        <Holidays items={data.holidays} />
        {data.birthdays && <Birthdays items={data.birthdays} today={today} />}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ team */

function Team({ data }: { data: NonNullable<HrDashboard["team"]> }) {
  return (
    <section aria-label="Your team" className="space-y-3">
      <h2 className="text-base font-semibold">Your team <span className="text-sm font-normal" style={muted}>({data.people} {data.people === 1 ? "person" : "people"} below you)</span></h2>
      {data.today && <Today counts={data.today} total={data.people} />}
      {data.leaveWaiting > 0 && <p className="text-sm"><Link href="/people/leave" className="underline">{data.leaveWaiting} leave {data.leaveWaiting === 1 ? "request is" : "requests are"} waiting in your team</Link></p>}
    </section>
  );
}

/* -------------------------------------------------------------------- me */

function Me({ data, today, shared }: { data: NonNullable<HrDashboard["me"]>; today: string; shared: boolean }) {
  return (
    <section aria-label="You" className="space-y-4">
      <h2 className="text-base font-semibold">You</h2>
      <div className="grid gap-4 lg:grid-cols-3">
        {data.attendance && (
          <section className={panel} aria-label="Your attendance this month">
            <h3 className="text-sm font-semibold">Your attendance in {monthOf(today)}</h3>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              {([["Present", data.attendance.present], ["Half days", data.attendance.halfDays], ["Absent", data.attendance.absent], ["On leave", data.attendance.onLeave]] as const).map(([l, n]) => (
                <div key={l}><dt style={muted}>{l}</dt><dd className="text-lg font-semibold tabular-nums">{n}</dd></div>
              ))}
            </dl>
            <Link href="/people/my-attendance" className="text-xs underline">See every day</Link>
          </section>
        )}
        {data.leave && (
          <section className={panel} aria-label="Your leave">
            <h3 className="text-sm font-semibold">Your leave left</h3>
            {data.leave.balances.length === 0 ? <p className="text-sm" style={muted}>No leave types set up for you yet.</p> : (
              <ul className="space-y-1 text-sm">
                {data.leave.balances.map((b) => (
                  <li key={b.leaveType} className="flex justify-between gap-2"><span>{LEAVE_LABEL[b.leaveType as LeaveType] ?? b.leaveType}</span><span className="tabular-nums">{b.remaining ?? "—"}{b.entitlement !== null ? <span style={muted}> of {b.entitlement}</span> : null}</span></li>
                ))}
              </ul>
            )}
            {data.leave.waiting > 0 && <p className="text-xs" style={muted}>{data.leave.waiting} of your requests {data.leave.waiting === 1 ? "is" : "are"} waiting.</p>}
            <Link href="/people/leave" className="text-xs underline">Apply or see requests</Link>
          </section>
        )}
        <section className={panel} aria-label="Who you work with">
          <h3 className="text-sm font-semibold">Who you work with</h3>
          <p className="text-sm"><span style={muted}>Reports to </span>{data.manager ? data.manager.name : "nobody"}</p>
          {data.reports.length > 0 && <p className="text-sm"><span style={muted}>Reporting to you: </span>{data.reports.map((r) => r.name).join(", ")}</p>}
          <Link href="/people/org-chart" className="text-xs underline">Reporting lines</Link>
        </section>
        {shared && <Holidays items={data.holidays} />}
        {shared && <Birthdays items={data.birthdays} today={today} />}
      </div>
    </section>
  );
}
