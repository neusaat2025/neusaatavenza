"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PackagePlus, Settings } from "lucide-react";
import { api } from "@/lib/apiClient";
import { unitLabel, packContents, unitsToForm, unitFormPayload, validUnitForm } from '@/lib/product-units';
import { ProductUnitFields } from '@/components/inventory/ProductUnitFields';
import { stockLabel, stockState, historyText, type ProposedProduct, type StockRequest, type StockOptions } from "@/lib/stockRequests";
import { usePermStore } from "@/stores/permStore";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Skeleton } from "@/components/ui/Skeleton";

const num = (s: string) => Math.max(0, Number.parseInt(s, 10) || 0);
const date = (s?: string | null) => s ? new Date(s).toLocaleDateString("en-IN") : "—";
const isoDate = (s: string) => s ? new Date(`${s}T00:00:00.000Z`).toISOString() : null;
const proposedMrp = (product?: ProposedProduct | null) =>
  product?.mrp == null ? "MRP not provided" : `MRP ${product.mrp}`;
function ErrorMessage({ error }: { error: Error | null }) { return error ? <FormError message={error.message} /> : null; }

function Requests() {
  const query = useSearchParams();
  const can = usePermStore(s => s.can);
  const enabled = can("stock_requests");
  const qc = useQueryClient();
  const [selected, setSelected] = useState(query.get("request") ?? "");
  const [view, setView] = useState(query.get("view") ?? "mine");
  const [purpose, setPurpose] = useState(query.get("purpose") ?? "");
  const [territory, setTerritory] = useState("");
  const [status, setStatus] = useState(query.get("status") ?? "");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"newest" | "oldest">("newest");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ initial?: StockRequest; copy?: boolean } | null>(null);
  const [config, setConfig] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => { setSelected(query.get("request") ?? ""); }, [query]);
  const options = useQuery({ queryKey: ["stock-request-options"], queryFn: () => api<StockOptions>("/stock-requests/options"), enabled });
  const list = useQuery({ queryKey: ["stock-requests", view, purpose, territory, status, search, sort, page], queryFn: () => api<{ items: StockRequest[]; total: number; counts: Record<string, number> }>("/stock-requests", { query: { view, purpose: purpose || undefined, territoryId: territory || undefined, status: status || undefined, q: search || undefined, sort, page } }), enabled, refetchInterval: 60000 });
  const detail = useQuery({ queryKey: ["stock-request", selected], queryFn: () => api<StockRequest>(`/stock-requests/${encodeURIComponent(selected)}`), enabled: enabled && !!selected });
  function choose(id: string) { setSelected(id); window.history.replaceState(null, "", `/stock-requests${id ? `?request=${encodeURIComponent(id)}` : ""}`); }
  function refresh() { for (const key of ["stock-requests", "stock-request", "stock-request-options", "samples", "inventory", "alerts"]) void qc.invalidateQueries({ queryKey: [key] }); }
  const columns: Column<StockRequest>[] = [
    { id: "reference", header: "Request", accessor: r => <Button variant="ghost" onClick={() => choose(r.id)}>{r.reference}</Button> },
    { id: "purpose", header: "Purpose / territory", accessor: r => <div>{stockLabel(r.purpose)}<div className="text-xs">{r.territoryName}</div></div> },
    { id: "products", header: "Products", accessor: r => r.lines.map(l => l.name).join(", ") },
    { id: "status", header: "Status", accessor: r => <Badge tone={r.status === "rejected" ? "danger" : r.fulfilmentStatus === "received" ? "success" : "info"}>{stockState(r)}</Badge> },
    { id: "owner", header: "Pending with", accessor: r => r.workflow?.holder?.name ?? "Completed" },
    { id: "due", header: "Needed by", accessor: r => <span>{date(r.neededBy)}{r.priority === "urgent" ? " · Urgent" : ""}</span> },
    { id: "progress", header: "Received / approved", accessor: r => `${r.lines.reduce((n, l) => n + l.received, 0)} / ${r.lines.reduce((n, l) => n + l.approved, 0)}` },
  ];
  if (!enabled) return <p>Stock Requests access is required. Ask your administrator to review your permissions.</p>;
  return <main className="space-y-5">
    <PageHeader eyebrow="Inventory" title="Stock Requests" description="Request supplies, follow reviews and track stock through receipt." actions={<>
      {options.data?.canConfigure && <Button variant="secondary" onClick={() => setConfig(true)}><Settings size={16} /> Routing settings</Button>}
      {options.data?.canWrite && <Button onClick={() => setForm({})}><PackagePlus size={16} /> Request stock</Button>}
    </>} />
    {message && <p role="status" className="pr-alert">{message}</p>}
    <nav aria-label="Request queues" className="flex flex-wrap gap-2">{["mine", "assigned", "fulfilment", ...(options.data?.canFulfil ? ["catalogue"] : []), "history", ...(options.data?.canConfigure ? ["resolution"] : [])].map(v => <Button key={v} variant={view === v ? "primary" : "secondary"} onClick={() => { setView(v); setPage(1); }}>{stockLabel(v)} ({list.data?.counts[v] ?? 0})</Button>)}</nav>
    <div className="grid gap-3 sm:grid-cols-5">
      <Field label="Search reference" htmlFor="sr-search"><input id="sr-search" className="pr-input" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} /></Field>
      <Field label="Purpose" htmlFor="sr-purpose"><select id="sr-purpose" className="pr-input" value={purpose} onChange={e => { setPurpose(e.target.value); setPage(1); }}><option value="">All purposes</option>{["sample", "company"].map(v => <option key={v} value={v}>{stockLabel(v)}</option>)}</select></Field>
      <Field label="Headquarter" htmlFor="sr-territory"><select id="sr-territory" className="pr-input" value={territory} onChange={e => { setTerritory(e.target.value); setPage(1); }}><option value="">All mapped Headquarters</option>{options.data?.territories.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
      <Field label="Status" htmlFor="sr-status"><select id="sr-status" className="pr-input" value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{["draft", "pending", "returned", "rejected", "withdrawn", "approved", "waiting_for_stock", "allocated", "dispatched", "partially_received", "received", "discrepancy", "closed_with_shortfall"].map(v => <option key={v} value={v}>{stockLabel(v)}</option>)}</select></Field>
      <Field label="Sort" htmlFor="sr-sort"><select id="sr-sort" className="pr-input" value={sort} onChange={e => { setSort(e.target.value as "newest" | "oldest"); setPage(1); }}><option value="newest">Newest First</option><option value="oldest">Oldest First</option></select></Field>
    </div>
    <ErrorMessage error={options.error} /><ErrorMessage error={list.error} />
    {list.isLoading ? <Skeleton className="h-48 w-full" /> : <DataTable columns={columns} data={list.data?.items ?? []} rowKey={r => r.id} emptyIcon={PackagePlus} emptyTitle="No stock requests" emptyDescription="Requests matching this queue will appear here. Use Request stock to raise a shortage." />}
    <div className="flex items-center justify-between"><Button variant="ghost" disabled={page === 1} onClick={() => setPage(p => p - 1)}>Previous</Button><span>Page {page} · {list.data?.total ?? 0} requests</span><Button variant="ghost" disabled={page * 30 >= (list.data?.total ?? 0)} onClick={() => setPage(p => p + 1)}>Next</Button></div>
    <RightDrawer open={!!selected && !form && !config} onClose={() => choose("")} title={detail.data?.reference ?? "Stock request"} description={detail.data ? stockState(detail.data) : "Loading request"} width={860}>
      <ErrorMessage error={detail.error} />
      {detail.isLoading && <Skeleton className="h-40 w-full" />}
      {detail.data && options.data && <RequestDetail key={`${detail.data.id}:${detail.data.version}`} r={detail.data} options={options.data} onSaved={refresh} onEdit={copy => setForm({ initial: detail.data, copy })} />}
    </RightDrawer>
    {form && options.data && <RequestForm options={options.data} initial={form.initial} copy={form.copy} defaultPurpose={purpose || "sample"} productId={query.get("productId")} territoryId={query.get("territoryId")} onClose={() => setForm(null)} onSaved={id => { setForm(null); choose(id); refresh(); setMessage("Request saved. Follow its status and responsible person here."); }} />}
    {config && options.data && <RoutingSettings options={options.data} onClose={() => setConfig(false)} onSaved={() => { refresh(); setConfig(false); setMessage("Routing settings saved."); }} />}
  </main>;
}

function RequestForm({ options, initial, copy, defaultPurpose, productId, territoryId, onClose, onSaved }: { options: StockOptions; initial?: StockRequest; copy?: boolean; defaultPurpose: string; productId: string | null; territoryId: string | null; onClose: () => void; onSaved: (id: string) => void }) {
  const [purpose, setPurpose] = useState(initial?.purpose ?? defaultPurpose);
  const [territory, setTerritory] = useState(initial?.territoryId ?? territoryId ?? options.territories[0]?.id ?? "");
  const [beneficiary, setBeneficiary] = useState(initial?.requestedForUserId ?? options.currentUserId);
  const [reason, setReason] = useState(initial?.reason ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [priority, setPriority] = useState(initial?.priority ?? "normal");
  const [neededBy, setNeededBy] = useState(initial?.neededBy?.slice(0, 10) ?? "");
  const [search, setSearch] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>(Object.fromEntries(initial?.lines.flatMap(l => l.productId ? [[l.productId, String(l.requested)]] : []) ?? (productId ? [[productId, "1"]] : [])));
  const [requestedProducts, setRequestedProducts] = useState<Array<ProposedProduct & { lineId: string; quantity: string }>>(
    initial?.lines.flatMap(line => !line.productId && line.requestedProduct ? [{ ...line.requestedProduct, lineId: line.lineId, quantity: String(line.requested) }] : []) ?? [],
  );
  const attempt = useRef({ body: "", key: "" });
  const preview = useQuery({ queryKey: ["stock-route-preview", purpose, territory, beneficiary], queryFn: () => api<{ resolutionReason: string | null; people: { name: string }[] }>("/stock-requests/preview", { method: "POST", body: { purpose, territoryId: territory || null, requestedForUserId: beneficiary } }), enabled: !!territory || purpose === "company" });
  const open = useQuery({ queryKey: ["stock-open-demand", purpose, territory], queryFn: () => api<{ items: StockRequest[] }>("/stock-requests", { query: { view: "history", purpose, territoryId: territory || undefined, limit: 100 } }) });
  const mutation = useMutation({ mutationFn: async (submit: boolean) => {
    const draft = { purpose, territoryId: territory || null, requestedForUserId: beneficiary, reason, notes, priority, neededBy: neededBy || null, lines: [
      ...Object.entries(quantities).map(([id, q]) => ({ productId: id, quantity: num(q), unitVersion: options.products.find(product => product.id === id)?.unitVersion })),
      ...requestedProducts.map(({ lineId, quantity, ...requestedProduct }) => ({ lineId, requestedProduct, quantity: num(quantity) })),
    ] };
    const body = initial && !copy ? { version: initial.version, draft } : { ...draft, submit };
    const fingerprint = JSON.stringify({ body, submit });
    if (attempt.current.body !== fingerprint) attempt.current = { body: fingerprint, key: crypto.randomUUID() };
    return api<{ id: string }>(initial && !copy ? `/stock-requests/${initial.id}/${submit ? "submit" : "edit"}` : "/stock-requests", { method: "POST", body: { ...body, mutationId: attempt.current.key } });
  }, onSuccess: result => onSaved(result.id) });
  const visible = options.products.filter(p => `${p.name} ${p.category}`.toLowerCase().includes(search.toLowerCase()));
  const selected = options.products.filter(p => p.id in quantities);
  const requestedValid = requestedProducts.every(p => p.name.trim().length >= 2 && p.category.trim().length > 0 && (p.mrp == null || p.mrp > 0) && validUnitForm(unitsToForm(p)) && num(p.quantity) > 0);
  const valid = reason.trim().length >= 5 && selected.length + requestedProducts.length > 0 && Object.values(quantities).every(q => num(q) > 0) && requestedValid && (!!territory || purpose === "company");
  return <Modal open onClose={onClose} title={initial && !copy ? `Edit ${initial.reference}` : "Request stock"} maxWidth={900}>
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Purpose" htmlFor="rf-purpose"><select id="rf-purpose" className="pr-input" value={purpose} onChange={e => setPurpose(e.target.value)}>{options.purposes.map(p => <option key={p} value={p}>{stockLabel(p)}</option>)}</select></Field>
        <Field label="Headquarter" htmlFor="rf-territory"><select id="rf-territory" className="pr-input" value={territory} onChange={e => setTerritory(e.target.value)}><option value="">{purpose === "company" && options.canConfigure ? "Company warehouse" : "Select Headquarter"}</option>{options.territories.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <Field label="Requested for" htmlFor="rf-user"><select id="rf-user" className="pr-input" value={beneficiary} onChange={e => setBeneficiary(e.target.value)}>{options.users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Needed by" htmlFor="rf-date"><input id="rf-date" className="pr-input" type="date" value={neededBy} onChange={e => setNeededBy(e.target.value)} /></Field>
        <Field label="Priority" htmlFor="rf-priority"><select id="rf-priority" className="pr-input" value={priority} onChange={e => setPriority(e.target.value)}><option value="normal">Normal</option><option value="urgent">Urgent</option></select></Field>
        <Field label="Reason for the request" htmlFor="rf-reason" required hint="Required · enter at least 5 characters."><textarea id="rf-reason" className="pr-input" value={reason} onChange={e => setReason(e.target.value)} minLength={5} maxLength={1500} /></Field>
      </div>
      <Field label="Select products" htmlFor="rf-search"><input id="rf-search" className="pr-input" placeholder="Search product or category" value={search} onChange={e => setSearch(e.target.value)} /></Field>
      <Button variant="secondary" onClick={() => setQuantities(q => { const all = visible.every(p => p.id in q); const next = { ...q }; for (const p of visible) { if (all) delete next[p.id]; else next[p.id] ??= "1"; } return next; })}>{visible.length > 0 && visible.every(p => p.id in quantities) ? "Clear filtered" : "Select all filtered"}</Button>
      <div className="max-h-48 overflow-y-auto rounded-(--pr-radius-md) border p-2" style={{ borderColor: "var(--pr-border)" }}>{visible.map(p => <label key={p.id} className="flex items-center gap-3 p-2"><input type="checkbox" checked={p.id in quantities} onChange={e => setQuantities(q => { const next = { ...q }; if (e.target.checked) next[p.id] = "1"; else delete next[p.id]; return next; })} /><span>{p.name} <span className="text-xs">· {p.category} · warehouse free {p.stock}</span></span></label>)}</div>
      {selected.map(p => <Field key={p.id} label={`${p.name} · Quantity (${unitLabel(p, true)})${packContents(p) ? ` · ${packContents(p)}` : ''}`} htmlFor={`qty-${p.id}`}><input id={`qty-${p.id}`} className="pr-input" inputMode="numeric" value={quantities[p.id]} onChange={e => setQuantities(q => ({ ...q, [p.id]: e.target.value.replace(/\D/g, "") }))} /></Field>)}
      <div className="rounded-(--pr-radius-md) border p-4" style={{ borderColor: "var(--pr-border)" }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h3 className="font-semibold">Product not listed?</h3><p className="text-sm">Request Product Master setup without adding usable stock.</p></div>
          <Button variant="secondary" onClick={() => setRequestedProducts(items => [...items, { lineId: crypto.randomUUID(), name: search.trim(), category: "", mrp: null, packSize: 1, principalId: null, principalName: null, brand: "", strength: "", dosageForm: "", quantity: "1" }])}>Request new product</Button>
        </div>
        <div className="mt-4 space-y-4">{requestedProducts.map((product, index) => {
          const update = (change: Partial<typeof product>) => setRequestedProducts(items => items.map(item => item.lineId === product.lineId ? { ...item, ...change } : item));
          return <div key={product.lineId} className="grid gap-3 rounded-(--pr-radius-md) border p-3 sm:grid-cols-2" style={{ borderColor: "var(--pr-border)" }}>
            <Field label="Proposed product name" htmlFor={`new-name-${index}`} required><input id={`new-name-${index}`} className="pr-input" value={product.name} onChange={e => update({ name: e.target.value })} /></Field>
            <Field label="Category" htmlFor={`new-category-${index}`} required><input id={`new-category-${index}`} className="pr-input" value={product.category} onChange={e => update({ category: e.target.value })} /></Field>
            <Field label="Principal / manufacturer" htmlFor={`new-principal-${index}`}><input id={`new-principal-${index}`} className="pr-input" list={`principal-options-${index}`} value={product.principalName ?? ""} onChange={e => { const match = (options.principals ?? []).find(p => p.name.toLowerCase() === e.target.value.trim().toLowerCase()); update({ principalName: e.target.value || null, principalId: match?.id ?? null }); }} /><datalist id={`principal-options-${index}`}>{(options.principals ?? []).map(p => <option key={p.id} value={p.name} />)}</datalist></Field>
            <Field label="Brand" htmlFor={`new-brand-${index}`}><input id={`new-brand-${index}`} className="pr-input" value={product.brand ?? ""} onChange={e => update({ brand: e.target.value })} /></Field>
            <Field label="Strength" htmlFor={`new-strength-${index}`}><input id={`new-strength-${index}`} className="pr-input" value={product.strength ?? ""} onChange={e => update({ strength: e.target.value })} /></Field>
            <Field label="Dosage form" htmlFor={`new-form-${index}`}><input id={`new-form-${index}`} className="pr-input" value={product.dosageForm ?? ""} onChange={e => update({ dosageForm: e.target.value })} /></Field>
            <Field label="MRP (optional until Product setup)" htmlFor={`new-mrp-${index}`}><input id={`new-mrp-${index}`} className="pr-input" type="number" min={0.01} step="0.01" value={product.mrp ?? ""} onChange={e => update({ mrp: e.target.value ? Number(e.target.value) : null })} /></Field>
            <ProductUnitFields form={unitsToForm(product)} set={(key, value) => update(unitFormPayload({ ...unitsToForm(product), [key]: value }))} />
            <Field label="Requested quantity" htmlFor={`new-qty-${index}`} required><input id={`new-qty-${index}`} className="pr-input" type="number" min={1} value={product.quantity} onChange={e => update({ quantity: e.target.value.replace(/\D/g, "") })} /></Field>
            <div className="flex items-end"><Button variant="ghost" onClick={() => setRequestedProducts(items => items.filter(item => item.lineId !== product.lineId))}>Remove</Button></div>
          </div>;
        })}</div>
      </div>
      {open.data?.items.some(r => ["pending", "approved"].includes(r.status) && r.lines.some(l => l.productId != null && l.productId in quantities)) && <p className="pr-alert">There are open requests for selected products in this territory. Check History to avoid duplicate demand; explain any additional need in the reason.</p>}
      <Field label="Additional notes / related visit reference" htmlFor="rf-notes"><textarea id="rf-notes" className="pr-input" value={notes} onChange={e => setNotes(e.target.value)} /></Field>
      <div className="pr-alert">{preview.data?.resolutionReason ?? (preview.data?.people.map(p => p.name).join(" → ") || "Resolving review route…")}</div>
      <ErrorMessage error={preview.error} /><ErrorMessage error={mutation.error} />
      <div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="secondary" disabled={!valid || mutation.isPending} onClick={() => mutation.mutate(false)}>Save draft</Button><Button disabled={!valid || mutation.isPending} onClick={() => mutation.mutate(true)}>{mutation.isPending ? "Saving…" : "Submit request"}</Button></div>
    </div>
  </Modal>;
}

function RequestDetail({ r, options, onSaved, onEdit }: { r: StockRequest; options: StockOptions; onSaved: () => void; onEdit: (copy: boolean) => void }) {
  const [action, setAction] = useState("");
  const [comment, setComment] = useState("");
  const [productId, setProduct] = useState(r.lines.find(line => line.productId)?.productId ?? "");
  const [batchId, setBatch] = useState("");
  const [overrideFefo, setOverrideFefo] = useState(false);
  const [quantity, setQuantity] = useState("1");
  const [movementId, setMovement] = useState("");
  const [userId, setUser] = useState("");
  const [stage, setStage] = useState(r.stage);
  const [resolution, setResolution] = useState("return");
  const [tracking, setTracking] = useState("");
  const [batchNo, setBatchNo] = useState("");
  const [expiry, setExpiry] = useState("");
  const [expected, setExpected] = useState(r.expectedAt?.slice(0, 10) ?? "");
  const [approved, setApproved] = useState<Record<string, number>>(Object.fromEntries(r.lines.map(l => [l.lineId, l.requested])));
  const unresolved = r.lines.filter(line => !line.productId);
  const [lineId, setLineId] = useState(unresolved[0]?.lineId ?? "");
  const [catalogMode, setCatalogMode] = useState<"create" | "link">(options.canManageProducts ? "create" : "link");
  const [existingProductId, setExistingProductId] = useState("");
  const [setupMrp, setSetupMrp] = useState("");
  const [setupPrincipal, setSetupPrincipal] = useState("");
  const attempt = useRef({ body: "", key: "" });
  const commentRequired = ["forward", "approve", "return", "reject", "resolve_product", "assign", "reset_all", "wait", "close", "reconcile", "release"].includes(action)
    || (action === "allocate" && overrideFefo);
  const commentValid = !commentRequired || comment.trim().length >= 2;
  const batches = useQuery({ queryKey: ["stock-batches", productId], queryFn: () => api<{ items: { id: string; batchNo: string; availableQty: number; expiryDate: string; fefoPosition: number; recommended: boolean }[] }>("/stock-requests/batches", { query: { productId } }), enabled: action === "allocate" });
  const mutation = useMutation({ mutationFn: () => {
    if (!commentValid) throw new Error("Comment / reason is required (at least 2 characters).");
    if (action === "wait" && !expected) throw new Error("Date required");
    if (action === "wait" && expected <= new Date().toISOString().slice(0, 10)) throw new Error("Choose a future date");
    const payload = { version: r.version, comment, productId: productId || undefined, batchId: batchId || undefined, overrideFefo: action === "allocate" ? overrideFefo : undefined, quantity: num(quantity) || undefined, movementId: movementId || undefined, acceptedQty: action === "receive" ? num(quantity) : undefined, userId: userId || undefined, stage, resolution, tracking, batchNo: batchNo || undefined, expiryDate: expiry ? isoDate(expiry) : undefined, expectedAt: action === "wait" ? expected : undefined,
      ...(action === "approve" ? { quantities: Object.entries(approved).map(([id, q]) => ({ lineId: id, quantity: q })) } : {}),
      ...(action === "resolve_product" ? { lineId, ...(catalogMode === "link" ? { existingProductId } : { createProduct: true, productDetails: { mrp: setupMrp ? Number(setupMrp) : undefined, principalName: setupPrincipal || undefined } }) } : {}),
    };
    const fingerprint = JSON.stringify({ action, payload });
    if (attempt.current.body !== fingerprint) attempt.current = { body: fingerprint, key: crypto.randomUUID() };
    return api(`/stock-requests/${r.id}/${action}`, { method: "POST", body: { ...payload, mutationId: attempt.current.key } });
  }, onSuccess: onSaved });
  const name = (id: string | null) => r.users.find(u => u.id === id)?.name ?? "Awaiting assignment";
  const movements = r.movements.filter(m => ["release", "dispatch"].includes(action) ? m.state === "reserved" : action === "receive" ? m.state === "dispatched" : m.state === "discrepancy");
  return <div className="space-y-5">
    <p>{stockLabel(r.purpose)} · {r.territoryName} · {stockLabel(r.priority)}</p>
    <p>Requested by {name(r.createdById)} for {name(r.requestedForUserId)}. Needed {date(r.neededBy)}.</p>
    <p>Pending with: {r.workflow?.holder?.name ?? "Completed"} · Stage: {r.workflow?.stage ? stockLabel(r.workflow.stage) : stockLabel(r.stage)}</p>
    {r.workflow?.nextHolder && <p className="text-xs">Next reviewer: {r.workflow.nextHolder.name}</p>}
    {r.fulfilmentOwnerId && <p className="text-xs">Legacy fulfilment owner: {name(r.fulfilmentOwnerId)} (historical only)</p>}
    <p>{r.reason}</p>{r.notes && <p>{r.notes}</p>}
    {r.resolutionReason && <FormError message={r.resolutionReason} />}
    {!!r.workflow?.steps?.length && <ol aria-label="Request progress" className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">{r.workflow.steps.map((step, index) => <li key={step.key} className="rounded-lg border p-3" style={{ borderColor: step.state === "blocked" ? "var(--pr-danger)" : step.state === "current" ? "var(--pr-brand-500)" : "var(--pr-border)", background: step.state === "current" ? "var(--pr-brand-subtle)" : "var(--pr-surface)" }}><div className="flex items-center gap-2"><span className="grid size-5 place-items-center rounded-full text-[11px]" style={{ background: step.state === "completed" ? "var(--pr-success)" : step.state === "current" ? "var(--pr-brand-600)" : step.state === "blocked" ? "var(--pr-danger)" : "var(--pr-surface-raised)", color: ["completed", "current", "blocked"].includes(step.state) ? "white" : "var(--pr-text-muted)" }}>{step.state === "completed" ? "✓" : step.state === "blocked" ? "!" : index + 1}</span><b className="text-sm">{step.label}</b></div><p className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>{step.state === "completed" ? "Completed" : step.reason ?? stockLabel(step.state)}</p></li>)}</ol>}
    <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{["Product", "Requested", "Approved", "Reserved", "Dispatched", "Received", "Closed"].map(h => <th className="pr-th" key={h}>{h}</th>)}</tr></thead><tbody>{r.lines.map(l => <tr key={l.lineId}><td className="pr-td">{l.name}<div className="text-xs">{l.unit}</div>{l.requestedProduct && <div className="text-xs">{[l.requestedProduct.principalName, l.requestedProduct.brand, l.requestedProduct.strength, l.requestedProduct.dosageForm, proposedMrp(l.requestedProduct)].filter(Boolean).join(" · ")}</div>}{!l.productId && <Badge tone="warning">Awaiting Product Master</Badge>}</td>{[l.requested, l.approved, l.reserved, l.dispatched, l.received, l.cancelled].map((n, i) => <td className="pr-td" key={i}>{n}</td>)}</tr>)}</tbody></table></div>
    {r.movements.map(m => <div className="rounded-(--pr-radius-md) border p-3 text-sm" style={{ borderColor: "var(--pr-border)" }} key={m.id}>{r.lines.find(l => l.productId === m.productId)?.name} · Batch {m.batch?.batchNo} · {m.quantity} {r.lines.find(l=>l.productId===m.productId)?.unit ?? "units"} · {stockLabel(m.state)}{m.tracking && ` · ${m.tracking}`}</div>)}
    <div className="flex flex-wrap gap-2">{r.allowedActions.map(a => <Button key={a} variant={action === a ? "primary" : "secondary"} onClick={() => { if (a === "edit" || a === "copy") onEdit(a === "copy"); else { setAction(a); setMovement(""); mutation.reset(); } }}>{a === "forward" && r.stage === "head" ? "Endorse and send to final approver" : stockLabel(a)}</Button>)}</div>
    {action && <div className="space-y-3 rounded-(--pr-radius-md) border p-4" style={{ borderColor: "var(--pr-border)" }}>
      <h3>{stockLabel(action)}</h3>
      {action === "approve" && r.lines.map(l => <Field key={l.lineId} label={`${l.name} · requested ${l.requested}`} htmlFor={`approve-${l.lineId}`}><input id={`approve-${l.lineId}`} className="pr-input" type="number" min={0} max={l.requested} value={approved[l.lineId]} onChange={e => setApproved(q => ({ ...q, [l.lineId]: num(e.target.value) }))} /></Field>)}
      {action === "resolve_product" && <>
        <Field label="Requested product" htmlFor="resolve-line"><select id="resolve-line" className="pr-input" value={lineId} onChange={e => setLineId(e.target.value)}>{unresolved.map(line => <option key={line.lineId} value={line.lineId}>{line.name} · {line.requestedProduct?.category} · {unitLabel(line.requestedProduct)} {packContents(line.requestedProduct)} · {proposedMrp(line.requestedProduct)}</option>)}</select></Field>
        <Field label="Product Master action" htmlFor="resolve-mode"><select id="resolve-mode" className="pr-input" value={catalogMode} onChange={e => setCatalogMode(e.target.value as "create" | "link")}>{options.canManageProducts && <option value="create">Create Product Master record</option>}<option value="link">Link an existing product</option></select></Field>
        {catalogMode === "link" ? <Field label="Existing product" htmlFor="resolve-existing"><select id="resolve-existing" className="pr-input" value={existingProductId} onChange={e => setExistingProductId(e.target.value)}><option value="">Select matching product</option>{options.products.map(product => <option key={product.id} value={product.id}>{product.name} · {product.category} · {unitLabel(product)} {packContents(product)}</option>)}</select></Field> : <><Field label="Confirmed MRP" required htmlFor="resolve-mrp"><input id="resolve-mrp" className="pr-input" type="number" min={0.01} step="0.01" value={setupMrp} onChange={e => setSetupMrp(e.target.value)} /></Field><Field label="Confirmed principal / manufacturer" htmlFor="resolve-principal"><input id="resolve-principal" className="pr-input" value={setupPrincipal} onChange={e => setSetupPrincipal(e.target.value)} /></Field><p className="pr-alert">MRP must be confirmed before Product Master is created.</p></>}
      </>}
      {["allocate", "warehouse_receive"].includes(action) && <Field label="Product" htmlFor="act-product"><select id="act-product" className="pr-input" value={productId} onChange={e => { setProduct(e.target.value); setBatch(""); }}>{r.lines.flatMap(l => l.productId ? [<option key={l.lineId} value={l.productId}>{l.name}</option>] : [])}</select></Field>}
      {action === "allocate" && <>
        <Field label="Batch allocation" htmlFor="act-batch"><select id="act-batch" className="pr-input" value={batchId} onChange={e => { setBatch(e.target.value); setOverrideFefo(false); }}><option value="">Automatic FEFO — split if required</option>{batches.data?.items.map(b => <option key={b.id} value={b.id}>{b.recommended ? "Use first · " : ""}{b.batchNo} · {b.availableQty} free · expires {date(b.expiryDate)}</option>)}</select><ErrorMessage error={batches.error} /></Field>
        {batchId && !batches.data?.items.find(b => b.id === batchId)?.recommended && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={overrideFefo} onChange={e => setOverrideFefo(e.target.checked)} />Override FEFO (Full Batch Tracking access and a comment are required)</label>}
      </>}
      {["release", "dispatch", "receive", "reconcile"].includes(action) && <Field label="Shipment / reservation" htmlFor="act-movement"><select id="act-movement" className="pr-input" value={movementId} onChange={e => { setMovement(e.target.value); setQuantity(String(movements.find(m => m.id === e.target.value)?.quantity ?? 0)); }}><option value="">Select movement</option>{movements.map(m => <option key={m.id} value={m.id}>{r.lines.find(l => l.productId === m.productId)?.name} · {m.batch?.batchNo} · {m.quantity} {r.lines.find(l=>l.productId===m.productId)?.unit ?? "units"}</option>)}</select></Field>}
      {["allocate", "warehouse_receive", "receive"].includes(action) && <Field label={action === "receive" ? "Quantity accepted (zero for a complete discrepancy)" : `Quantity (${r.lines.find(l=>l.productId===productId)?.unit ?? "units"})`} htmlFor="act-qty"><input id="act-qty" className="pr-input" type="number" min={action === "receive" ? 0 : 1} value={quantity} onChange={e => setQuantity(e.target.value)} /></Field>}
      {action === "warehouse_receive" && <><Field label="Batch number" htmlFor="act-batch-no"><input id="act-batch-no" className="pr-input" value={batchNo} onChange={e => setBatchNo(e.target.value)} /></Field><Field label="Expiry date" htmlFor="act-expiry"><input id="act-expiry" className="pr-input" type="date" value={expiry} onChange={e => setExpiry(e.target.value)} /></Field><p className="text-xs">For samples, warehouse receipt is followed by allocation and dispatch to the territory.</p></>}
      {["dispatch", "warehouse_receive"].includes(action) && <Field label="Delivery / goods receipt reference" htmlFor="act-tracking"><input id="act-tracking" className="pr-input" value={tracking} onChange={e => setTracking(e.target.value)} /></Field>}
      {action === "wait" && <Field label="Expected supply date" htmlFor="act-expected" required><input id="act-expected" className="pr-input" type="date" required min={new Date(Date.now() + 86400000).toISOString().slice(0, 10)} value={expected} onChange={e => { setExpected(e.target.value); mutation.reset(); }} /></Field>}
      {action === "reconcile" && <Field label="Resolve unaccepted stock" htmlFor="act-resolution"><select id="act-resolution" className="pr-input" value={resolution} onChange={e => setResolution(e.target.value)}><option value="return">Physically returned to warehouse</option><option value="write_off">Write off lost/damaged units</option></select></Field>}
      {action === "assign" && <><Field label="New responsible person" htmlFor="act-user"><select id="act-user" className="pr-input" value={userId} onChange={e => setUser(e.target.value)}><option value="">Choose owner</option>{options.users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>{r.status === "pending" && <Field label="Review stage (override is audited)" htmlFor="act-stage"><select id="act-stage" className="pr-input" value={stage} onChange={e => setStage(e.target.value)}>{["manager", "head", "central"].map(v => <option key={v} value={v}>{stockLabel(v)}</option>)}</select></Field>}</>}
      <Field label={commentRequired ? "Comment / reason *" : "Comment / reason (optional)"} htmlFor="act-comment" required={commentRequired}><textarea id="act-comment" className="pr-input" value={comment} onChange={e => setComment(e.target.value)} />{commentRequired && <p className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>Required · minimum 2 characters</p>}</Field>
      <ErrorMessage error={mutation.error} /><Button disabled={mutation.isPending || !commentValid} onClick={() => mutation.mutate()}>{mutation.isPending ? "Saving…" : `Confirm: ${stockLabel(action)}`}</Button>
    </div>}
    <h3 className="font-semibold">Request history · revision {r.revision}</h3>
    <ol className="space-y-3">{r.history.map(h => <li key={h.id} className="border-l-2 pl-3" style={{ borderColor: "var(--pr-border)" }}><div className="text-sm font-medium">{stockLabel(h.action)} · {h.actorName}</div><time className="text-xs">{new Date(h.createdAt).toLocaleString("en-IN")}</time><p className="text-sm">{historyText(h.detail.text)}</p></li>)}</ol>
  </div>;
}

function FulfilmentDepartmentStatus({ options }: { options: StockOptions }) {
  const departments = options.fulfilmentDepartments ?? [];
  return <section className="rounded-xl border p-3 space-y-1">
    <h3 className="font-semibold">Fulfilment department</h3>
    {departments.map(d => <div key={d.id}>
      <p>{d.name} · {d.activeMembers} active Avenza {d.activeMembers === 1 ? "member" : "members"}</p>
      {d.hrmsActiveEmployees != null && <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{d.hrmsActiveEmployees} active {d.hrmsActiveEmployees === 1 ? "employee" : "employees"} in HRMS</p>}
      {d.syncRequired && <p role="alert" className="text-sm" style={{ color: "var(--pr-warning-600)" }}>Employee sync required. Save the HRMS selection, then run “Sync employees now”.</p>}
      {(d.inactiveMembers ?? 0) > 0 && <p role="alert" className="text-sm" style={{ color: "var(--pr-warning-600)" }}>{d.inactiveMembers} synchronized {d.inactiveMembers === 1 ? "member is" : "members are"} locked/inactive in Avenza. Check the latest sync result and HRMS status mapping.</p>}
    </div>)}
    {!departments.length && <p role="alert">No warehouse staff yet. Add people in Settings, Warehouse staff.</p>}
    {departments.some(d => d.activeMembers === 0 && !d.syncRequired && !(d.inactiveMembers ?? 0)) && <p role="alert">No active synchronized member is available. Check the last HRMS sync result.</p>}
    {options.fulfilmentDepartmentStatus?.lastSyncAt && <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>Last employee sync: {new Date(options.fulfilmentDepartmentStatus.lastSyncAt).toLocaleString()}</p>}
    {options.fulfilmentDepartmentStatus?.lastSyncStatus && options.fulfilmentDepartmentStatus.lastSyncStatus !== "ok" && <p role="alert" className="text-sm" style={{ color: "var(--pr-danger)" }}>Last sync {options.fulfilmentDepartmentStatus.lastSyncStatus}: {options.fulfilmentDepartmentStatus.lastSyncError ?? "review the HRMS integration log"}</p>}
    <a className="underline" href="/settings/integrations">HRMS integration settings</a>
  </section>;
}

function RoutingSettings({ options, onClose, onSaved }: { options: StockOptions; onClose: () => void; onSaved: () => void }) {
  const [purpose, setPurpose] = useState("sample");
  const [territory, setTerritory] = useState(options.territories[0]?.id ?? "");
  const [head, setHead] = useState(""); const [central, setCentral] = useState("");
  const [enabled, setEnabled] = useState(false); const [comment, setComment] = useState("");
  const policy = options.policies.find(p => p.scopeKey === `${purpose}:${territory || "company"}`);
  useEffect(() => { setHead(policy?.headId ?? options.territories.find(t => t.id === territory)?.managerId ?? ""); setCentral(policy?.centralId ?? ""); setEnabled(policy?.enabled ?? false); }, [policy, territory, options.territories]);
  const mut = useMutation({ mutationFn: () => api("/stock-requests/policy", { method: "PUT", body: { purpose, territoryId: territory || null, headId: head || null, centralId: central, enabled, version: policy?.version ?? 0, comment } }), onSuccess: onSaved });
  return <Modal open onClose={onClose} title="Stock request routing" maxWidth={680}><div className="space-y-4">
    <p>Requests follow the reporting chain to this head, then the named final approver. A missing or disconnected reporting link goes to Admin resolution.</p>
    <Field label="Purpose" htmlFor="policy-purpose"><select id="policy-purpose" className="pr-input" value={purpose} onChange={e => setPurpose(e.target.value)}><option value="sample">Sample replenishment</option><option value="company">Company inventory</option></select></Field>
    <Field label="Headquarter" htmlFor="policy-territory"><select id="policy-territory" className="pr-input" value={territory} onChange={e => setTerritory(e.target.value)}><option value="">Company-wide (company inventory only)</option>{options.territories.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
    {[{ label: "Headquarter head", value: head, set: setHead }, { label: "Final approver *", value: central, set: setCentral }].map((f, i) => <Field key={f.label} label={f.label} htmlFor={`policy-user-${i}`}><select id={`policy-user-${i}`} className="pr-input" value={f.value} onChange={e => f.set(e.target.value)}><option value="">Choose person</option>{options.users.map(u => <option key={u.id} value={u.id}>{u.name} · {u.role}</option>)}</select></Field>)}
    <p className="text-sm">Review route: immediate manager(s) → {options.users.find(u => u.id === head)?.name ?? "head"} → {options.users.find(u => u.id === central)?.name ?? "final approver"}. Fulfilment: shared store department.</p>
    <FulfilmentDepartmentStatus options={options} />
    <label className="flex gap-2"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />Enable this route</label>
    <Field label="Reason for configuration change *" htmlFor="policy-comment" required><textarea id="policy-comment" className="pr-input" value={comment} onChange={e => setComment(e.target.value)} /><p className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>Required · minimum 2 characters</p></Field>
    <ErrorMessage error={mut.error} /><Button disabled={mut.isPending || comment.trim().length < 2} onClick={() => mut.mutate()}>{mut.isPending ? "Saving…" : "Save routing"}</Button>
  </div></Modal>;
}

export default function StockRequestsPage() { return <Suspense fallback={<Skeleton className="h-48 w-full" />}><Requests /></Suspense>; }
