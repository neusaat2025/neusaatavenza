"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Plus, ShieldCheck } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { PersonPicker } from "@/components/people/offer";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import {
  VALIDITY, VALIDITY_LABEL, VALIDITY_TONE, certifications, expiryText, licences,
  type Certification, type Holder, type Licence,
} from "@/lib/licences";
import { usePermStore } from "@/stores/permStore";

const PAGE = 50;
const TABS = [{ id: "licences", label: "Licences" }, { id: "certifications", label: "Certifications" }];

export default function LicencesPage() {
  return <ModuleGuard module="hr_licences"><Body /></ModuleGuard>;
}

function Body() {
  const companyHr = useCompanyHr("hr_licences");
  const [tab, setTab] = useState("licences");
  if (!companyHr) return <EmptyState Icon={ShieldCheck} title="Company admins and HR only" description="Ask your company admin for a licences role." />;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Licences" description="Licences and certifications your people hold, and which need renewing." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Licence sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === "licences" ? <Licences /> : <Certifications />}
      </div>
    </div>
  );
}

const who = (h: Holder) => (
  <><div className="font-medium">{h.name}</div><div className="text-xs" style={muted}>{[h.employeeCode, h.department].filter(Boolean).join(" · ")}{h.employmentStatus && h.employmentStatus !== "active" && h.employmentStatus !== "on_leave" ? " · has left" : ""}</div></>
);

/* ---------------------------------------------------------------- licences */

function Licences() {
  const qc = useQueryClient();
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_licences", "write");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Licence | "new" | null>(null);
  const list = useQuery({
    queryKey: ["licences", status, search, page],
    queryFn: () => licences.list({ status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  return (
    <div className="space-y-5">
      {list.data && list.data.attention.length > 0 && (
        <section className="pr-panel space-y-2 p-4" style={{ borderColor: "var(--pr-warning-500)" }} aria-label="To renew">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><AlertTriangle size={16} aria-hidden style={{ color: "var(--pr-warning-600)" }} /> To renew</h2>
          <ul className="space-y-1 text-sm">
            {list.data.attention.map((l) => (
              <li key={l.id}>
                <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => setEditing(l)}>
                  <strong>{l.holder.name}</strong>: {l.licenceName}{l.licenceNumber ? ` (${l.licenceNumber})` : ""}, {expiryText(l.daysLeft).toLowerCase()} ({fmtDay(l.expiryDate)})
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {list.data && (
        <div className="flex flex-wrap gap-2 text-xs" aria-label="Licences by state">
          {VALIDITY.map((v) => <Badge key={v} tone={VALIDITY_TONE[v]}>{VALIDITY_LABEL[v]}: {list.data.byValidity[v]}</Badge>)}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <select aria-label="State" className="pr-select max-w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All licences</option>
          {VALIDITY.map((v) => <option key={v} value={v}>{VALIDITY_LABEL[v]}</option>)}
        </select>
        <input type="search" aria-label="Search licences" placeholder="Name or employee ID" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {canWrite && <Button variant="secondary" onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> Add a licence</Button>}
      </div>
      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : list.data.items.length === 0 ? (
        <EmptyState Icon={ShieldCheck} title="No licences" description={status || search ? "Nothing matches these filters." : "Add the licences your people must keep valid, such as drug or driving licences."} />
      ) : (
        <>
          <Table head={["Employee", "Licence", "Number", "Authority", "Issued", "Expires", "State", ""]}>
            {list.data.items.map((l) => (
              <Row key={l.id}>
                <td className="px-4 py-3">{who(l.holder)}</td>
                <td className="px-4 py-3 font-medium">{l.licenceName}</td>
                <td className="px-4 py-3 font-mono text-xs">{l.licenceNumber ?? "—"}</td>
                <td className="px-4 py-3">{l.issuingAuthority ?? "—"}</td>
                <td className="px-4 py-3 tabular-nums">{l.issueDate ? fmtDay(l.issueDate) : "—"}</td>
                <td className="px-4 py-3 tabular-nums">{fmtDay(l.expiryDate)}<div className="text-xs" style={muted}>{l.isActive ? expiryText(l.daysLeft) : ""}</div></td>
                <td className="px-4 py-3"><Badge tone={VALIDITY_TONE[l.validity]} withIcon>{VALIDITY_LABEL[l.validity]}</Badge></td>
                <td className="px-4 py-3 text-right"><Button size="sm" variant="secondary" aria-label={`Open ${l.holder.name}'s ${l.licenceName}`} onClick={() => setEditing(l)}>{canWrite ? "Edit" : "View"}</Button></td>
              </Row>
            ))}
          </Table>
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={setPage} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}
      {editing && <LicenceModal licence={editing === "new" ? null : editing} onClose={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ["licences"] }); }} />}
    </div>
  );
}

function LicenceModal({ licence: l, onClose }: { licence: Licence | null; onClose: () => void }) {
  const { toast } = useToast();
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_licences", "write"), canFull = can("hr_licences", "full");
  const [f, setF] = useState({
    userId: l?.holder.id ?? "", licenceName: l?.licenceName ?? "", licenceNumber: l?.licenceNumber ?? "", issuingAuthority: l?.issuingAuthority ?? "",
    issueDate: l?.issueDate ?? "", expiryDate: l?.expiryDate ?? "", alertBeforeDays: String(l?.alertBeforeDays ?? 30), isActive: l?.isActive ?? true,
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => licences.save(l?.id ?? null, {
      ...(l ? { isActive: f.isActive } : { userId: f.userId }),
      licenceName: f.licenceName.trim(), licenceNumber: f.licenceNumber, issuingAuthority: f.issuingAuthority,
      issueDate: f.issueDate || null, expiryDate: f.expiryDate, alertBeforeDays: Number(f.alertBeforeDays || 0),
    }),
    onSuccess: ({ licence: saved }) => { toast({ title: `${saved.licenceName}: ${VALIDITY_LABEL[saved.validity].toLowerCase()}`, tone: "success" }); onClose(); },
  });
  const remove = useMutation({ mutationFn: () => licences.remove(l!.id), onSuccess: () => { toast({ title: "Licence deleted", tone: "success" }); onClose(); } });
  const err = save.error ?? remove.error;
  return (
    <Modal open onClose={onClose} title={l ? `${l.holder.name} · ${l.licenceName}` : "Add a licence"} maxWidth={680} protectUnsaved={canWrite}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={err ? errorText(err) : null} />
        <fieldset disabled={!canWrite} className="space-y-4">
          {!l && <PersonPicker module="hr-licences" id="lic-user" label="Employee" value={f.userId} onChange={(v) => setF((x) => ({ ...x, userId: v }))} empty="Choose somebody" employed />}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Licence" htmlFor="lic-name" required><input id="lic-name" required maxLength={255} className="pr-input" placeholder="Drug licence, driving licence…" value={f.licenceName} onChange={set("licenceName")} /></Field>
            <Field label="Number" htmlFor="lic-number"><input id="lic-number" maxLength={100} className="pr-input" value={f.licenceNumber} onChange={set("licenceNumber")} /></Field>
            <Field label="Issued by" htmlFor="lic-authority"><input id="lic-authority" maxLength={255} className="pr-input" value={f.issuingAuthority} onChange={set("issuingAuthority")} /></Field>
            <Field label="Issued on" htmlFor="lic-issued"><input id="lic-issued" type="date" max={f.expiryDate || undefined} className="pr-input" value={f.issueDate} onChange={set("issueDate")} /></Field>
            <Field label="Expires on" htmlFor="lic-expiry" required><input id="lic-expiry" type="date" required min={f.issueDate || undefined} className="pr-input" value={f.expiryDate} onChange={set("expiryDate")} /></Field>
            <Field label="Warn this many days before" htmlFor="lic-alert" hint="0 to 365"><input id="lic-alert" type="number" min={0} max={365} className="pr-input" value={f.alertBeforeDays} onChange={set("alertBeforeDays")} /></Field>
          </div>
          {l && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={f.isActive} onChange={(e) => setF((x) => ({ ...x, isActive: e.target.checked }))} /> Still needed
              <span className="text-xs" style={muted}>(untick when it no longer has to be kept valid; it stays on record)</span>
            </label>
          )}
        </fieldset>
        <div className="flex flex-wrap justify-between gap-2">
          <span>{l && canFull && <Button type="button" variant="ghost" loading={remove.isPending} onClick={() => { if (window.confirm(`Delete ${l.holder.name}'s ${l.licenceName}? Use this only for a record added by mistake.`)) remove.mutate(); }}>Delete</Button>}</span>
          <span className="flex gap-2">
            <Button type="button" variant="secondary" data-modal-close>{canWrite ? "Cancel" : "Close"}</Button>
            {canWrite && <Button type="submit" loading={save.isPending} disabled={!l && !f.userId}>{l ? "Save" : "Add licence"}</Button>}
          </span>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------- certifications */

function Certifications() {
  const qc = useQueryClient();
  const canWrite = usePermStore((s) => s.can("hr_licences", "write"));
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Certification | "new" | null>(null);
  const list = useQuery({
    queryKey: ["certifications", status, search, page],
    queryFn: () => certifications.list({ status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <select aria-label="State" className="pr-select max-w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All certifications</option><option value="valid">Valid</option><option value="expired">Expired</option>
        </select>
        <input type="search" aria-label="Search certifications" placeholder="Name or employee ID" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {canWrite && <Button variant="secondary" onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> Add a certification</Button>}
      </div>
      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : list.data.items.length === 0 ? (
        <EmptyState Icon={ShieldCheck} title="No certifications" description={status || search ? "Nothing matches these filters." : "Add courses and qualifications your people hold."} />
      ) : (
        <>
          <Table head={["Employee", "Certification", "Issued by", "Credential ID", "Issued", "Expires", ""]}>
            {list.data.items.map((c) => (
              <Row key={c.id}>
                <td className="px-4 py-3">{who(c.holder)}</td>
                <td className="px-4 py-3 font-medium">{c.certificationName}</td>
                <td className="px-4 py-3">{c.certificationBody ?? "—"}</td>
                <td className="px-4 py-3 font-mono text-xs">{c.credentialId ?? "—"}</td>
                <td className="px-4 py-3 tabular-nums">{c.issueDate ? fmtDay(c.issueDate) : "—"}</td>
                <td className="px-4 py-3">{c.expiryDate ? (<span className="tabular-nums">{fmtDay(c.expiryDate)} {c.expired && <Badge tone="danger">Expired</Badge>}</span>) : <Badge tone="success">No expiry</Badge>}</td>
                <td className="px-4 py-3 text-right"><Button size="sm" variant="secondary" aria-label={`Open ${c.holder.name}'s ${c.certificationName}`} onClick={() => setEditing(c)}>{canWrite ? "Edit" : "View"}</Button></td>
              </Row>
            ))}
          </Table>
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={setPage} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}
      {editing && <CertificationModal certification={editing === "new" ? null : editing} onClose={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ["certifications"] }); }} />}
    </div>
  );
}

function CertificationModal({ certification: c, onClose }: { certification: Certification | null; onClose: () => void }) {
  const { toast } = useToast();
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_licences", "write"), canFull = can("hr_licences", "full");
  const [f, setF] = useState({
    userId: c?.holder.id ?? "", certificationName: c?.certificationName ?? "", certificationBody: c?.certificationBody ?? "",
    credentialId: c?.credentialId ?? "", issueDate: c?.issueDate ?? "", expiryDate: c?.expiryDate ?? "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => certifications.save(c?.id ?? null, {
      ...(c ? {} : { userId: f.userId }), certificationName: f.certificationName.trim(), certificationBody: f.certificationBody, credentialId: f.credentialId,
      issueDate: f.issueDate || null, expiryDate: f.expiryDate || null,
    }),
    onSuccess: () => { toast({ title: "Certification saved", tone: "success" }); onClose(); },
  });
  const remove = useMutation({ mutationFn: () => certifications.remove(c!.id), onSuccess: () => { toast({ title: "Certification deleted", tone: "success" }); onClose(); } });
  const err = save.error ?? remove.error;
  return (
    <Modal open onClose={onClose} title={c ? `${c.holder.name} · ${c.certificationName}` : "Add a certification"} maxWidth={680} protectUnsaved={canWrite}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={err ? errorText(err) : null} />
        <fieldset disabled={!canWrite} className="space-y-4">
          {!c && <PersonPicker module="hr-licences" id="cert-user" label="Employee" value={f.userId} onChange={(v) => setF((x) => ({ ...x, userId: v }))} empty="Choose somebody" employed />}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Certification" htmlFor="cert-name" required><input id="cert-name" required maxLength={255} className="pr-input" value={f.certificationName} onChange={set("certificationName")} /></Field>
            <Field label="Issued by" htmlFor="cert-body"><input id="cert-body" maxLength={255} className="pr-input" value={f.certificationBody} onChange={set("certificationBody")} /></Field>
            <Field label="Credential ID" htmlFor="cert-credential"><input id="cert-credential" maxLength={100} className="pr-input" value={f.credentialId} onChange={set("credentialId")} /></Field>
            <Field label="Issued on" htmlFor="cert-issued"><input id="cert-issued" type="date" max={f.expiryDate || undefined} className="pr-input" value={f.issueDate} onChange={set("issueDate")} /></Field>
            <Field label="Expires on" htmlFor="cert-expiry" hint="Leave empty if it never expires"><input id="cert-expiry" type="date" min={f.issueDate || undefined} className="pr-input" value={f.expiryDate} onChange={set("expiryDate")} /></Field>
          </div>
        </fieldset>
        <div className="flex flex-wrap justify-between gap-2">
          <span>{c && canFull && <Button type="button" variant="ghost" loading={remove.isPending} onClick={() => { if (window.confirm(`Delete ${c.holder.name}'s ${c.certificationName}?`)) remove.mutate(); }}>Delete</Button>}</span>
          <span className="flex gap-2">
            <Button type="button" variant="secondary" data-modal-close>{canWrite ? "Cancel" : "Close"}</Button>
            {canWrite && <Button type="submit" loading={save.isPending} disabled={!c && !f.userId}>{c ? "Save" : "Add certification"}</Button>}
          </span>
        </div>
      </form>
    </Modal>
  );
}
