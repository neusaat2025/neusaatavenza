"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Fingerprint, Plus, Upload } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { DayModal } from "@/components/people/attendance";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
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
import {
  BATCH_LABEL, BATCH_TONE, CONNECTION_LABEL, CONNECTION_TONE, CSV_HEADERS, DIRECTION_LABEL, biometric, dateTime, isQuiet, readMappingCsv,
  type Batch, type Connection, type ConnectionStatus, type Mapping, type MappingInput, type MappingResult, type Review, type SyncKey,
} from "@/lib/biometric";
import { errorText, fmtDay } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const TABS = [{ id: "connections", label: "Connections" }, { id: "codes", label: "Device codes" }, { id: "reviews", label: "Days to check" }, { id: "history", label: "Sync history" }];
const PAGE = 25;
const today = () => new Date().toLocaleDateString("en-CA");

export default function BiometricPage() {
  return <ModuleGuard module="hr_biometric"><Body /></ModuleGuard>;
}

function useAccess() {
  const can = usePermStore((s) => s.can);
  const me = useAuthStore((s) => s.user);
  const canFull = can("hr_biometric", "full");
  return {
    canWrite: can("hr_biometric", "write"), canFull,
    /** Whoever holds a key can send attendance for anybody, so HR roles cannot make them. */
    canKeys: canFull && (me?.role === "admin" || me?.role === "super_admin"),
    /** Nobody changes their own attendance or device code, except the company owner. */
    isSelf: (userId: string) => userId === me?.id && me?.role !== "super_admin",
  };
}

/** Saves, refreshes everything here and in attendance, and shows any error. */
function useSave<T, R>(fn: (value: T) => Promise<R>, options: { done?: (result: R) => void; inline?: boolean } = {}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: (result) => options.done?.(result),
    onError: (e) => { if (!options.inline) toast({ title: errorText(e), tone: "danger" }); },
    onSettled: () => { void qc.invalidateQueries({ queryKey: ["biometric"] }); void qc.invalidateQueries({ queryKey: ["attendance"] }); },
  });
}

function Body() {
  const companyHr = useCompanyHr("hr_biometric");
  const [tab, setTab] = useState("connections");
  const [connectionId, setConnectionId] = useState("");
  const connections = useQuery({ queryKey: ["biometric", "connections"], queryFn: biometric.connections, enabled: companyHr, refetchInterval: 60_000 });
  if (!companyHr) return <EmptyState Icon={Fingerprint} title="Company admins and HR only" description="Your own days are in My attendance." />;
  const items = connections.data?.items ?? [];
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Biometric devices" description="Attendance from eSSL devices. Only codes and times are received, never fingerprints or faces. Days entered by HR are never changed." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} aria-label="Biometric sections" />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {connections.isError ? <LoadError error={connections.error} /> : !connections.data ? <Loading /> : (
          <>
            {tab === "connections" && <Connections items={items} onCodes={(id) => { setConnectionId(id); setTab("codes"); }} />}
            {tab === "codes" && <Codes connections={items.filter((c) => c.status !== "revoked")} selected={connectionId} onSelect={setConnectionId} />}
            {tab === "reviews" && <Reviews />}
            {tab === "history" && <History />}
          </>
        )}
      </div>
    </div>
  );
}

function Confirm({ title, description, action, pending, onConfirm, onClose }: {
  title: string; description: string; action: string; pending: boolean; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Modal open onClose={onClose} title={title} description={description}>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" data-modal-close>Cancel</Button>
        <Button variant="destructive" loading={pending} onClick={onConfirm}>{action}</Button>
      </div>
    </Modal>
  );
}

function FormButtons({ label, pending }: { label: string; pending: boolean }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
      <Button type="submit" loading={pending}>{label}</Button>
    </div>
  );
}

/* ------------------------------------------------------------ connections */

function Connections({ items, onCodes }: { items: Connection[]; onCodes: (id: string) => void }) {
  const { canFull, canKeys } = useAccess();
  const [adding, setAdding] = useState(false);
  const [keyFor, setKeyFor] = useState<Connection | null>(null);
  const [revoking, setRevoking] = useState<{ connection: Connection } | { key: SyncKey } | null>(null);
  const status = useSave(({ id, to }: { id: string; to: ConnectionStatus }) => biometric.setStatus(id, to), { done: () => setRevoking(null) });
  const revokeKey = useSave((id: string) => biometric.revokeKey(id), { done: () => setRevoking(null) });
  return (
    <div className="space-y-4">
      <ol className="list-inside list-decimal space-y-1 text-sm" style={muted} aria-label="How to connect">
        <li>Add a connection for each PC that runs the eSSL software.</li>
        <li>Add its device codes: which employee each code on the device belongs to.</li>
        <li>Switch the connection on and make a key.</li>
        <li>Install the sync agent on that PC, using the connection code and the key.</li>
      </ol>
      {canFull && <Button onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add connection</Button>}
      {items.length === 0 ? <EmptyState Icon={Fingerprint} title="No connections yet" description="Add one for each PC that runs the eSSL software." /> : items.map((c) => (
        <section key={c.id} aria-label={c.name} className="pr-panel space-y-4 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex flex-wrap items-center gap-2 font-semibold">{c.name} <Badge tone={CONNECTION_TONE[c.status]}>{CONNECTION_LABEL[c.status]}</Badge></h2>
              <p className="text-xs" style={muted}>Connection code: <span className="font-mono">{c.code}</span>{c.location ? `, ${c.location}` : ""}</p>
            </div>
            {c.status !== "revoked" && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => onCodes(c.id)}>Device codes</Button>
                {canFull && c.status !== "active" && <Button size="sm" loading={status.isPending} onClick={() => status.mutate({ id: c.id, to: "active" })}>Switch on</Button>}
                {canFull && c.status === "active" && <Button size="sm" variant="secondary" loading={status.isPending} onClick={() => status.mutate({ id: c.id, to: "paused" })}>Pause</Button>}
                {canFull && <Button size="sm" variant="ghost" onClick={() => setRevoking({ connection: c })}>Revoke</Button>}
              </div>
            )}
          </div>
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div><dt className="text-xs" style={muted}>Device codes</dt><dd>{c.mappings}</dd></div>
            <div><dt className="text-xs" style={muted}>Unknown codes</dt><dd style={c.unmappedCodes ? { color: "var(--pr-warning-600)", fontWeight: 600 } : undefined}>{c.unmappedCodes}</dd></div>
            <div><dt className="text-xs" style={muted}>Last contact</dt><dd>{dateTime(c.lastSeenAt)}{c.hostName && <div className="text-xs" style={muted}>{c.hostName}</div>}</dd></div>
            <div><dt className="text-xs" style={muted}>Newest punch</dt><dd>{dateTime(c.lastPunchAt)}</dd></div>
          </dl>
          {isQuiet(c) && <p role="status" className="text-sm" style={{ color: "var(--pr-warning-600)" }}>{c.lastSeenAt ? "Nothing has been received for over an hour. Check the PC and its scheduled task." : "Waiting for the sync agent to connect for the first time."}</p>}
          {(c.keys.length > 0 || (canKeys && c.status === "active")) && (
            <div className="space-y-2 border-t pt-3" style={{ borderColor: "var(--pr-border)" }}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">Keys</h3>
                {canKeys && c.status === "active" && <Button size="sm" variant="secondary" aria-label={`Make a key for ${c.name}`} onClick={() => setKeyFor(c)}>Make a key</Button>}
              </div>
              <ul className="space-y-2 text-sm">
                {c.keys.map((k) => {
                  const ended = k.revokedAt ? "Revoked" : k.expiresAt && Date.parse(k.expiresAt) <= Date.now() ? "Expired" : null;
                  return (
                    <li key={k.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {k.name} <span className="font-mono text-xs" style={muted}>{k.prefix}…</span> {ended && <Badge tone="neutral">{ended}</Badge>}
                        <span className="block text-xs" style={muted}>Last used: {dateTime(k.lastUsedAt)}{k.expiresAt ? `. Expires: ${fmtDay(k.expiresAt.slice(0, 10))}` : ""}</span>
                      </span>
                      {canKeys && !k.revokedAt && <Button size="sm" variant="ghost" aria-label={`Revoke the key ${k.name}`} onClick={() => setRevoking({ key: k })}>Revoke</Button>}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>
      ))}
      {adding && <AddConnection onClose={() => setAdding(false)} />}
      {keyFor && <AddKey connection={keyFor} onClose={() => setKeyFor(null)} />}
      {revoking && ("key" in revoking
        ? <Confirm title={`Revoke the key ${revoking.key.name}?`} description="A PC using this key stops syncing at once. This cannot be undone." action="Revoke key"
          pending={revokeKey.isPending} onConfirm={() => revokeKey.mutate(revoking.key.id)} onClose={() => setRevoking(null)} />
        : <Confirm title={`Revoke ${revoking.connection.name}?`} description="Its keys stop working for good and it cannot be switched on again. Saved attendance stays. To stop for a while, use Pause." action="Revoke connection"
          pending={status.isPending} onConfirm={() => status.mutate({ id: revoking.connection.id, to: "revoked" })} onClose={() => setRevoking(null)} />)}
    </div>
  );
}

function AddConnection({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState<FormValues>({});
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useSave(() => biometric.addConnection({ name: form.name, code: form.code, location: form.location || null }), { done: onClose, inline: true });
  return (
    <Modal open onClose={onClose} title="Add connection" protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <TextInput form={form} set={set} name="name" label="Name" required placeholder="Head office" />
        <TextInput form={form} set={set} name="code" label="Connection code" required placeholder="HQ-1" hint="You enter the same code in the sync agent. It cannot be changed later." />
        <TextInput form={form} set={set} name="location" label="Location" />
        <FormButtons label="Add" pending={save.isPending} />
      </form>
    </Modal>
  );
}

function AddKey({ connection, onClose }: { connection: Connection; onClose: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({});
  const [key, setKey] = useState<string | null>(null);
  const set = (name: string, value: string) => setForm((f) => ({ ...f, [name]: value }));
  const save = useSave(() => biometric.addKey(connection.id, { name: form.name, expiresOn: form.expiresOn || null }), { done: (r) => setKey(r.key), inline: true });
  const copy = () => navigator.clipboard.writeText(key!).then(() => toast({ title: "Key copied", tone: "success" }), () => toast({ title: "Select the key and copy it by hand", tone: "danger" }));
  if (key) {
    return (
      <Modal open onClose={onClose} title="Copy this key now" description="It is shown only once. Paste it when you set up the sync agent, and do not send it by email or chat. If it is lost, revoke it and make another.">
        <div className="space-y-4">
          <code className="block select-all break-all rounded border p-3 text-xs" style={{ borderColor: "var(--pr-border)" }} data-testid="new-key">{key}</code>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => void copy()}><Copy size={16} aria-hidden /> Copy</Button>
            <Button onClick={onClose}>Done</Button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal open onClose={onClose} title={`Make a key for ${connection.name}`} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <TextInput form={form} set={set} name="name" label="Name" required placeholder="Reception PC" />
        <TextInput form={form} set={set} name="expiresOn" label="Expires on" type="date" hint="Leave empty for no expiry" />
        <FormButtons label="Make key" pending={save.isPending} />
      </form>
    </Modal>
  );
}

/* ----------------------------------------------------------- device codes */

function Codes({ connections, selected, onSelect }: { connections: Connection[]; selected: string; onSelect: (id: string) => void }) {
  const { canWrite, canFull, isSelf } = useAccess();
  const id = connections.some((c) => c.id === selected) ? selected : connections[0]?.id ?? "";
  const q = useQuery({ queryKey: ["biometric", "mappings", id], queryFn: () => biometric.mappings(id), enabled: !!id });
  const [adding, setAdding] = useState<{ code: string; fromDate: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [ending, setEnding] = useState<Mapping | null>(null);
  const [removing, setRemoving] = useState<Mapping | null>(null);
  const remove = useSave((m: Mapping) => biometric.deleteMapping(m.id), { done: () => setRemoving(null) });
  if (!id) return <EmptyState Icon={Fingerprint} title="No connections yet" description="Add a connection first." />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <select aria-label="Connection" className="pr-select max-w-64" value={id} onChange={(e) => onSelect(e.target.value)}>
          {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setImporting(true)}><Upload size={16} aria-hidden /> Import CSV</Button>
            <Button onClick={() => setAdding({ code: "", fromDate: today() })}><Plus size={16} aria-hidden /> Add device code</Button>
          </div>
        )}
      </div>
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : (
        <>
          {q.data.unmapped.length > 0 && (
            <section aria-label="Unknown codes" className="pr-panel space-y-2 px-4 py-3 text-sm">
              <h2 className="font-medium">These codes have punches but no employee</h2>
              <p className="text-xs" style={muted}>Their punches are kept. They become attendance once you choose who the code belongs to.</p>
              <ul className="max-h-72 space-y-2 overflow-y-auto">
                {q.data.unmapped.map((u) => (
                  <li key={u.code} className="flex flex-wrap items-center justify-between gap-2">
                    <span><span className="font-mono">{u.code}</span> <span style={muted}>{u.punches} {u.punches === 1 ? "punch" : "punches"}, {fmtDay(u.firstDay)}{u.lastDay !== u.firstDay ? ` to ${fmtDay(u.lastDay)}` : ""}</span></span>
                    {canWrite && <Button size="sm" aria-label={`Choose who ${u.code} is`} onClick={() => setAdding({ code: u.code, fromDate: u.firstDay })}>Choose employee</Button>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {q.data.items.length === 0 ? <EmptyState Icon={Fingerprint} title="No device codes yet" description="Add who each code on the device belongs to." /> : (
            <Table head={["Device code", "Employee", "From", "To", ""]}>
              {q.data.items.map((m) => (
                <Row key={m.id}>
                  <td className="px-4 py-3 font-mono">{m.code}</td>
                  <td className="px-4 py-3"><div className="font-medium">{m.user.name}</div><div className="text-xs" style={muted}>{m.user.employeeCode}</div></td>
                  <td className="px-4 py-3">{fmtDay(m.fromDate)}</td>
                  <td className="px-4 py-3">{m.toDate ? fmtDay(m.toDate) : "Still in use"}</td>
                  <td className="space-x-2 whitespace-nowrap px-4 py-3 text-right">
                    {isSelf(m.user.id) ? <span className="text-xs" style={muted}>Your own code</span> : (
                      <>
                        {canWrite && !m.toDate && <Button size="sm" variant="secondary" aria-label={`End ${m.code} for ${m.user.name}`} onClick={() => setEnding(m)}>End</Button>}
                        {canFull && <Button size="sm" variant="ghost" aria-label={`Delete ${m.code} for ${m.user.name}`} onClick={() => setRemoving(m)}>Delete</Button>}
                      </>
                    )}
                  </td>
                </Row>
              ))}
            </Table>
          )}
        </>
      )}
      {adding && <AddCode connectionId={id} initial={adding} onClose={() => setAdding(null)} />}
      {importing && <ImportCodes connectionId={id} onClose={() => setImporting(false)} />}
      {ending && <EndCode mapping={ending} onClose={() => setEnding(null)} />}
      {removing && (
        <Confirm title={`Delete ${removing.code} for ${removing.user.name}?`} description="Only for a mistake. Attendance made from these punches is taken back, except days HR entered. If the code was theirs until now, use End instead."
          action="Delete" pending={remove.isPending} onConfirm={() => remove.mutate(removing)} onClose={() => setRemoving(null)} />
      )}
    </div>
  );
}

function appliedText(r: MappingResult) {
  const a = r.applied;
  if (!a?.punches) return `${r.saved} ${r.saved === 1 ? "code" : "codes"} saved`;
  return `Saved. ${a.daysSaved} ${a.daysSaved === 1 ? "day" : "days"} of attendance updated`
    + `${a.daysKept ? `, ${a.daysKept} left as HR entered ${a.daysKept === 1 ? "it" : "them"}` : ""}${a.daysForReview ? `, ${a.daysForReview} to check` : ""}`;
}

function usePeople() {
  const { isSelf } = useAccess();
  const people = useQuery({ queryKey: ["biometric", "people"], queryFn: biometric.people });
  return { error: people.error, options: (people.data?.items ?? []).filter((p) => !isSelf(p.id)).map((p) => ({ value: p.id, label: `${p.name} (${p.employeeCode})` })) };
}

function AddCode({ connectionId, initial, onClose }: { connectionId: string; initial: { code: string; fromDate: string }; onClose: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>(initial);
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const people = usePeople();
  const save = useSave(() => biometric.saveMappings(connectionId, [{ code: form.code!, userId: form.userId, fromDate: form.fromDate! }], false), {
    done: (r) => { toast({ title: appliedText(r), tone: "success" }); onClose(); }, inline: true,
  });
  return (
    <Modal open onClose={onClose} title="Add device code" protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : people.error ? errorText(people.error) : null} />
        <TextInput form={form} set={set} name="code" label="Device code" required hint="Exactly as on the device. 0007 and 7 are different." />
        <SelectInput form={form} set={set} name="userId" label="Employee" required empty="Choose" options={people.options} />
        <TextInput form={form} set={set} name="fromDate" label="First day" type="date" required hint="Punches already received from this day on become attendance" />
        <FormButtons label="Save" pending={save.isPending} />
      </form>
    </Modal>
  );
}

function EndCode({ mapping, onClose }: { mapping: Mapping; onClose: () => void }) {
  const [form, setForm] = useState<FormValues>({ toDate: today() });
  const save = useSave(() => biometric.endMapping(mapping.id, form.toDate!), { done: onClose, inline: true });
  return (
    <Modal open onClose={onClose} title={`End ${mapping.code} for ${mapping.user.name}`} description="From the next day, the code can belong to somebody else." protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <TextInput form={form} set={(k, v) => setForm({ [k]: v })} name="toDate" label="Last day" type="date" required hint="Attendance from punches after this day is taken back, except days HR entered." />
        <FormButtons label="Save" pending={save.isPending} />
      </form>
    </Modal>
  );
}

function ImportCodes({ connectionId, onClose }: { connectionId: string; onClose: () => void }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<MappingInput[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const check = useMutation({ mutationFn: (list: MappingInput[]) => biometric.saveMappings(connectionId, list, true) });
  const save = useSave(() => biometric.saveMappings(connectionId, rows, false), { done: (r) => { toast({ title: appliedText(r), tone: "success" }); onClose(); }, inline: true });
  const choose = async (file: File | undefined) => {
    check.reset();
    save.reset();
    setRows([]);
    setFileError(null);
    if (!file) return;
    try {
      const list = readMappingCsv(await file.text());
      setRows(list);
      check.mutate(list);
    } catch (e) {
      setFileError(e instanceof Error ? e.message : "That file could not be read.");
    }
  };
  const result = check.data;
  const ready = !!result && result.problems.length === 0;
  return (
    <Modal open onClose={onClose} title="Import device codes" protectUnsaved dirty={rows.length > 0}>
      <div className="space-y-4 text-sm">
        <p style={muted}>Use a CSV file with the headings <b>{CSV_HEADERS.join(", ")}</b>, and dates like 2026-12-01. If you edit it in Excel, first set the code columns to Text so zeroes at the start are kept. Nothing is saved unless every row is right.</p>
        <Field label="CSV file" htmlFor="codes-file"><input id="codes-file" type="file" accept=".csv,text/csv" className="pr-input" onChange={(e) => void choose(e.target.files?.[0])} /></Field>
        <FormError message={fileError ?? (check.isError ? errorText(check.error) : save.isError ? errorText(save.error) : null)} />
        {check.isPending && <Loading />}
        {result && !ready && (
          <ul className="max-h-60 space-y-1 overflow-y-auto" aria-label="Rows to fix">
            {result.problems.map((p) => <li key={p.row}>Row {p.row + 2}: {p.message}</li>)}
          </ul>
        )}
        {ready && <p role="status">{result.ready} {result.ready === 1 ? "row is" : "rows are"} ready.</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" data-modal-close>Cancel</Button>
          <Button disabled={!ready} loading={save.isPending} onClick={() => save.mutate(undefined)}>Import</Button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------------------------------------------------------------- reviews */

function Reviews() {
  const { canFull, isSelf } = useAccess();
  const canMark = usePermStore((s) => s.can)("hr_attendance", "write");
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Review | null>(null);
  const [using, setUsing] = useState(false);
  const q = useQuery({ queryKey: ["biometric", "reviews", page], queryFn: () => biometric.reviews(page), placeholderData: (prev) => prev });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { items, total } = q.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm" style={muted}>The punches on these days were not clear enough for attendance. Check with the employee, then enter the day. If the punches are corrected in eSSL, the day is filled in for you.</p>
        {canFull && <Button variant="secondary" onClick={() => setUsing(true)}>Use device times for a day</Button>}
      </div>
      {items.length === 0 ? <EmptyState Icon={Fingerprint} title="Nothing to check" description={total ? "Go back to the first page." : "Every day with punches was clear."} /> : (
        <Table head={["Employee", "Day", "Punches", "Why", ""]}>
          {items.map((r) => (
            <Row key={r.id}>
              <td className="px-4 py-3"><div className="font-medium">{r.user.name}</div><div className="text-xs" style={muted}>{r.user.employeeCode}</div></td>
              <td className="whitespace-nowrap px-4 py-3">{fmtDay(r.date)}</td>
              <td className="px-4 py-3 tabular-nums">
                {r.punches.map((p, i) => <div key={i}>{p.time}{p.direction !== "unknown" ? ` ${DIRECTION_LABEL[p.direction]}` : ""}{p.date !== r.date ? ` (${fmtDay(p.date)})` : ""}</div>)}
              </td>
              <td className="max-w-80 px-4 py-3">{r.reason}</td>
              <td className="px-4 py-3 text-right">
                {isSelf(r.user.id) ? <span className="text-xs" style={muted}>Somebody else must enter it</span>
                  : canMark && <Button size="sm" aria-label={`Enter ${fmtDay(r.date)} for ${r.user.name}`} onClick={() => setOpen(r)}>Enter day</Button>}
              </td>
            </Row>
          ))}
        </Table>
      )}
      {(total > PAGE || page > 1) && <Pagination page={page} pageCount={Math.max(1, Math.ceil(total / PAGE))} onPageChange={setPage} totalItems={total} pageSize={PAGE} />}
      {open && <DayModal person={open.user} date={open.date} record={null} onClose={() => { setOpen(null); void qc.invalidateQueries({ queryKey: ["biometric"] }); }} />}
      {using && <UseDeviceTimes onClose={() => setUsing(false)} />}
    </div>
  );
}

function UseDeviceTimes({ onClose }: { onClose: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({});
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const people = usePeople();
  const save = useSave(() => biometric.usePunches(form.userId!, form.date!), { done: () => { toast({ title: "Device times used", tone: "success" }); onClose(); }, inline: true });
  return (
    <Modal open onClose={onClose} title="Use device times for a day" description="This replaces whatever is saved for that day, including what HR entered." protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : people.error ? errorText(people.error) : null} />
        <SelectInput form={form} set={set} name="userId" label="Employee" required empty="Choose" options={people.options} />
        <TextInput form={form} set={set} name="date" label="Day" type="date" required />
        <FormButtons label="Replace" pending={save.isPending} />
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- history */

function History() {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Batch | null>(null);
  const q = useQuery({
    queryKey: ["biometric", "batches", status, page], queryFn: () => biometric.batches({ status: status || undefined, page }),
    placeholderData: (prev) => prev, refetchInterval: 30_000,
  });
  if (q.isError) return <LoadError error={q.error} />;
  if (!q.data) return <Loading />;
  const { items, total, last30Days } = q.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <select aria-label="Result" className="pr-select max-w-56" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All results</option>
          {(["success", "partial", "failed"] as const).map((s) => <option key={s} value={s}>{BATCH_LABEL[s]}</option>)}
        </select>
        <p className="text-sm" style={muted}>Last 30 days: {last30Days.success} saved, {last30Days.partial} need attention, {last30Days.failed} failed. Syncs with nothing new are not listed.</p>
      </div>
      {items.length === 0 ? <EmptyState Icon={Fingerprint} title="No syncs" description="Nothing to show yet." /> : (
        <Table head={["When", "Connection", "Result", "New", "Corrected", "Days saved", ""]}>
          {items.map((b) => (
            <Row key={b.id}>
              <td className="whitespace-nowrap px-4 py-3">{dateTime(b.createdAt)}</td>
              <td className="px-4 py-3"><div className="font-medium">{b.connectionName}</div><div className="text-xs" style={muted}>{b.hostName}</div></td>
              <td className="px-4 py-3"><Badge tone={BATCH_TONE[b.status]}>{BATCH_LABEL[b.status]}</Badge></td>
              <td className="px-4 py-3 tabular-nums">{b.added}</td>
              <td className="px-4 py-3 tabular-nums">{b.updated}</td>
              <td className="px-4 py-3 tabular-nums">{b.daysSaved}</td>
              <td className="px-4 py-3 text-right"><Button size="sm" variant="secondary" aria-label={`Details of the sync on ${dateTime(b.createdAt)}`} onClick={() => setOpen(b)}>Details</Button></td>
            </Row>
          ))}
        </Table>
      )}
      {total > PAGE && <Pagination page={page} pageCount={Math.ceil(total / PAGE)} onPageChange={setPage} totalItems={total} pageSize={PAGE} />}
      {open && <BatchModal batch={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function BatchModal({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const q = useQuery({ queryKey: ["biometric", "batch", batch.id], queryFn: () => biometric.batch(batch.id) });
  const facts = [
    `${batch.received} received: ${batch.added} new, ${batch.updated} corrected, ${batch.unchanged} already saved, ${batch.rejected.length} not accepted.`,
    `${batch.daysSaved} days saved, ${batch.daysForReview} to check, ${batch.daysKept} left as HR entered them.`,
  ];
  return (
    <Modal open onClose={onClose} title={`${batch.connectionName}, ${dateTime(batch.createdAt)}`} maxWidth={760}>
      <div className="space-y-4 text-sm">
        {batch.error ? <FormError message={batch.error} /> : facts.map((f) => <p key={f}>{f}</p>)}
        {batch.unmappedCodes.length > 0 && <p>Unknown codes at the time: <span className="font-mono">{batch.unmappedCodes.join(", ")}</span></p>}
        {batch.rejected.length > 0 && (
          <div>
            <h3 className="font-medium">Not accepted</h3>
            <ul className="max-h-40 overflow-y-auto">{batch.rejected.map((r, i) => <li key={i}><span className="font-mono text-xs">{r.sourceRecordId ?? "No record ID"}</span>: {r.reason}</li>)}</ul>
          </div>
        )}
        {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : q.data.punches.length > 0 && (
          <div className="max-h-96 overflow-y-auto">
            <Table head={["Code", "Employee", "Punch", "In or out", "Counted on"]}>
              {q.data.punches.map((p) => (
                <Row key={p.id}>
                  <td className="px-4 py-2 font-mono">{p.code}</td>
                  <td className="px-4 py-2">{p.person ?? <span style={muted}>Unknown</span>}</td>
                  <td className="px-4 py-2">{fmtDay(p.date)}, {p.time}{p.corrections > 0 && <div className="text-xs" style={muted}>Corrected {p.corrections} {p.corrections === 1 ? "time" : "times"}</div>}</td>
                  <td className="px-4 py-2">{DIRECTION_LABEL[p.direction]}</td>
                  <td className="px-4 py-2">{p.person ? fmtDay(p.day) : "—"}</td>
                </Row>
              ))}
            </Table>
          </div>
        )}
      </div>
    </Modal>
  );
}
