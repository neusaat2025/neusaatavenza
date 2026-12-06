"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronUp, Network } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { SearchInput } from "@/components/ui/SearchInput";
import { Tabs } from "@/components/ui/Tabs";
import { orgChart, type ChartPerson } from "@/lib/hrTools";

const TABS = [{ id: "lines", label: "Reporting lines" }, { id: "departments", label: "By department" }];

export default function OrgChartPage() {
  return <ModuleGuard module="hr_self"><OrgChart /></ModuleGuard>;
}

function matches(p: ChartPerson, q: string) {
  const s = q.trim().toLowerCase();
  return !s || [p.name, p.designation, p.employeeCode, p.department?.name, p.email].some((v) => v?.toLowerCase().includes(s));
}

function OrgChart() {
  const q = useQuery({ queryKey: ["hr", "org-chart"], queryFn: orgChart });
  const [tab, setTab] = useState("lines");
  const [search, setSearch] = useState("");
  const [focus, setFocus] = useState<string | null>(null);

  const people = q.data?.people ?? [];
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const reportsOf = useMemo(() => {
    const m = new Map<string | null, ChartPerson[]>();
    for (const p of people) m.set(p.managerId, [...(m.get(p.managerId) ?? []), p]);
    return m;
  }, [people]);

  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  if (!people.length) return <EmptyState Icon={Network} title="Nobody to show yet" description="People appear here once they have an employee record." />;

  const current = byId.get(focus ?? q.data.me ?? "") ?? null;
  const chain: ChartPerson[] = [];
  for (let p = current; p?.managerId && chain.length < 30; ) { p = byId.get(p.managerId) ?? null; if (p) chain.unshift(p); }
  const found = search.trim() ? people.filter((p) => matches(p, search)).slice(0, 20) : [];
  const go = (id: string) => { setFocus(id); setSearch(""); setTab("lines"); };

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Reporting lines" description={`Who reports to whom. ${people.length} people working now.`} />
      <div className="flex flex-wrap items-start gap-3">
        <div className="w-full max-w-sm">
          <SearchInput aria-label="Find a person" placeholder="Name, designation, department or code" value={search} onChange={(e) => setSearch(e.target.value)} />
          {found.length > 0 && tab === "lines" && (
            <ul className="pr-panel mt-1 max-h-72 divide-y overflow-y-auto text-sm" style={{ borderColor: "var(--pr-border)" }}>
              {found.map((p) => <li key={p.id}><button type="button" className="w-full px-3 py-2 text-left" onClick={() => go(p.id)}>{p.name} <span style={muted}>{p.designation ?? p.employeeCode}</span></button></li>)}
            </ul>
          )}
        </div>
      </div>
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Views" />
      {tab === "lines" ? (
        current ? (
          <div className="space-y-4" role="tabpanel" aria-label="Reporting lines">
            {chain.length > 0 && (
              <ol className="flex flex-wrap items-center gap-2" aria-label="Managers above">
                {chain.map((p) => (
                  <li key={p.id} className="flex items-center gap-2">
                    <PersonCard person={p} small onClick={() => setFocus(p.id)} />
                    <ChevronUp size={14} className="rotate-90" aria-hidden style={muted} />
                  </li>
                ))}
              </ol>
            )}
            <div className="max-w-md"><PersonCard person={current} highlight reports={reportsOf.get(current.id)?.length ?? 0} /></div>
            <div>
              <h2 className="mb-2 text-sm font-semibold">{(reportsOf.get(current.id) ?? []).length ? `Reports to ${current.name.split(" ")[0]}` : `Nobody reports to ${current.name.split(" ")[0]}`}</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {(reportsOf.get(current.id) ?? []).map((p) => <PersonCard key={p.id} person={p} reports={reportsOf.get(p.id)?.length ?? 0} onClick={() => setFocus(p.id)} />)}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-2" role="tabpanel" aria-label="Reporting lines">
            <p className="text-sm" style={muted}>The top of each reporting line. Choose a person to see their team.</p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(reportsOf.get(null) ?? []).map((p) => <PersonCard key={p.id} person={p} reports={reportsOf.get(p.id)?.length ?? 0} onClick={() => setFocus(p.id)} />)}
            </div>
          </div>
        )
      ) : (
        <Departments people={people.filter((p) => matches(p, search))} onPick={go} />
      )}
    </div>
  );
}

function Departments({ people, onPick }: { people: ChartPerson[]; onPick: (id: string) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, ChartPerson[]>();
    for (const p of people) { const k = p.department?.name ?? "No department"; m.set(k, [...(m.get(k) ?? []), p]); }
    return [...m.entries()].sort(([a], [b]) => (a === "No department" ? 1 : b === "No department" ? -1 : a.localeCompare(b)));
  }, [people]);
  if (!groups.length) return <p className="text-sm" style={muted}>Nobody matches that search.</p>;
  return (
    <div className="space-y-5" role="tabpanel" aria-label="By department">
      {groups.map(([name, list]) => (
        <section key={name} aria-label={name}>
          <h2 className="mb-2 text-sm font-semibold">{name} <span className="font-normal" style={muted}>({list.length})</span></h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{list.map((p) => <PersonCard key={p.id} person={p} onClick={() => onPick(p.id)} />)}</div>
        </section>
      ))}
    </div>
  );
}

function PersonCard({ person, highlight, small, reports, onClick }: { person: ChartPerson; highlight?: boolean; small?: boolean; reports?: number; onClick?: () => void }) {
  const initials = person.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  const body = (
    <>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold" style={{ background: "var(--pr-brand-subtle)", color: "var(--pr-brand-600)" }} aria-hidden>{initials}</span>
      <span className="min-w-0 text-left">
        <span className="block truncate font-medium">{person.name} {person.onLeave && <Badge tone="info">On leave</Badge>}</span>
        {!small && <span className="block truncate text-xs" style={muted}>{[person.designation, person.department?.name].filter(Boolean).join(" · ") || person.employeeCode}</span>}
        {!small && reports !== undefined && reports > 0 && <span className="block text-xs" style={muted}>{reports} {reports === 1 ? "report" : "reports"}</span>}
        {highlight && <span className="block truncate text-xs" style={muted}>{person.email}</span>}
      </span>
    </>
  );
  const cls = `pr-panel flex w-full items-center gap-3 ${small ? "px-3 py-2 text-xs" : "px-4 py-3 text-sm"}`;
  const style = highlight ? { outline: "2px solid var(--pr-brand-500)" } : undefined;
  return onClick
    ? <button type="button" className={`${cls} hover:shadow-sm`} style={style} onClick={onClick} aria-label={`Show ${person.name}'s team`}>{body}</button>
    : <div className={cls} style={style}>{body}</div>;
}
