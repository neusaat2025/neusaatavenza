"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { SalaryPanel } from "@/components/people/salary";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs } from "@/components/ui/Tabs";
import { useCompanyHr } from "@/lib/hrTools";
import { money, rupees, salary, type CompensationRow } from "@/lib/payroll";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

type Filter = "all" | "set" | "missing";

export default function CompensationPage() {
  return <ModuleGuard module="hr_compensation"><Body /></ModuleGuard>;
}

function Body() {
  const companyHr = useCompanyHr("hr_compensation");
  const me = useAuthStore((s) => s.user);
  const canWrite = usePermStore((s) => s.can("hr_compensation", "write"));
  const q = useQuery({ queryKey: ["compensation"], queryFn: salary.overview, enabled: companyHr });
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<CompensationRow | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const openId = open?.user.id;
  useEffect(() => { if (openId) panel.current?.scrollIntoView({ block: "start", behavior: "smooth" }); }, [openId]);

  if (!companyHr) return <EmptyState Icon={Users} title="Company admins and HR only" description="Ask your company admin for access." />;
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const people = q.data.items;
  const withSalary = people.filter((p) => p.componentCount > 0);
  const monthly = withSalary.reduce((sum, p) => sum + p.grossSalary, 0);
  const yearlyCtc = withSalary.reduce((sum, p) => sum + p.annualCtc, 0);
  const term = search.trim().toLowerCase();
  const shown = (filter === "set" ? withSalary : filter === "missing" ? people.filter((p) => p.componentCount === 0) : people)
    .filter((p) => !term || [p.user.name, p.user.employeeCode, p.department ?? ""].some((v) => v.toLowerCase().includes(term)));
  // Nobody sets their own salary, except the company owner, as the API says.
  const mayEdit = (p: CompensationRow) => canWrite && (p.user.id !== me?.id || me?.role === "super_admin");

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Compensation" description="Everyone working now, and their salary. Open a person to set or change it." />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {([
          ["Active employees", String(people.length), null], ["Salary set", String(withSalary.length), null], ["Salary missing", String(people.length - withSalary.length), null],
          ["Gross pay a year", rupees(monthly * 12), `${rupees(monthly)} a month`], ["Average yearly CTC", rupees(withSalary.length ? yearlyCtc / withSalary.length : 0), null],
        ] as const).map(([label, value, hint]) => (
          <div key={label} className="pr-panel p-4">
            <div className="text-xs" style={muted}>{label}</div>
            <div className="text-xl font-semibold tabular-nums">{value}</div>
            {hint && <div className="text-xs" style={muted}>{hint}</div>}
          </div>
        ))}
      </div>
      {open && (
        <div ref={panel} className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">
              {open.user.name} <span className="text-sm font-normal" style={muted}>{[open.user.employeeCode, open.designation, open.department].filter(Boolean).join(" · ")}</span>
            </h2>
            <Button size="sm" variant="ghost" onClick={() => setOpen(null)}>Close</Button>
          </div>
          <SalaryPanel key={open.user.id} userId={open.user.id} canEdit={mayEdit(open)} />
          {open.user.id === me?.id && me?.role !== "super_admin" && <p className="text-xs" style={muted}>Your own salary is set by the company owner.</p>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Tabs
          tabs={[{ id: "all", label: `All (${people.length})` }, { id: "set", label: `Salary set (${withSalary.length})` }, { id: "missing", label: `Salary missing (${people.length - withSalary.length})` }]}
          value={filter} onChange={(v) => setFilter(v as Filter)} aria-label="Which people"
        />
        <input type="search" aria-label="Search by name, employee ID or department" placeholder="Search by name, ID or department" className="pr-input max-w-xs" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {shown.length === 0 ? <EmptyState Icon={Users} title="Nobody found" description={term ? "Try another search." : "Nobody matches this filter."} /> : (
        <Table head={["Employee", "Department", "Designation", "Gross a month", "Deductions a month", "Take-home a month", "Yearly CTC", "Salary", ""]}>
          {shown.map((p) => {
            const has = p.componentCount > 0;
            return (
              <Row key={p.user.id}>
                <td className="px-4 py-3"><div className="font-medium">{p.user.name}</div><div className="font-mono text-xs" style={muted}>{p.user.employeeCode}</div></td>
                <td className="px-4 py-3">{p.department ?? "—"}</td>
                <td className="px-4 py-3">{p.designation ?? "—"}</td>
                <td className="px-4 py-3 tabular-nums">{has ? money(p.grossSalary) : "—"}</td>
                <td className="px-4 py-3 tabular-nums">{has ? money(p.totalDeductions) : "—"}</td>
                <td className="px-4 py-3 tabular-nums">{has ? money(p.netSalary) : "—"}</td>
                <td className="px-4 py-3 font-semibold tabular-nums">{has ? rupees(p.annualCtc) : "—"}</td>
                <td className="px-4 py-3"><Badge tone={has ? "success" : "warning"} withIcon>{has ? "Set" : "Missing"}</Badge></td>
                <td className="px-4 py-3 text-right">
                  <Button size="sm" variant="secondary" aria-label={`${has || !mayEdit(p) ? "View" : "Set"} salary of ${p.user.name}`} onClick={() => setOpen(p)}>
                    {has || !mayEdit(p) ? "View" : "Set salary"}
                  </Button>
                </td>
              </Row>
            );
          })}
        </Table>
      )}
    </div>
  );
}
