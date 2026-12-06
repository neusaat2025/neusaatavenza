"use client";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/apiClient";
type Party = { id: string; name: string; city?: string; address?: string; phone?: string | null; stockistId?: string | null; stockistName?: string | null; territoryId?: string | null; territoryName?: string | null };
export function OrderPartyPicker({ kind, value, onChange, territoryId, primary = false, selectedName }: { kind: string; value: string; onChange: (id: string, party?: Party) => void; territoryId?: string; primary?: boolean; selectedName?: string }) {
  const [search, setSearch] = useState(""); const [page, setPage] = useState(1); const [items, setItems] = useState<Party[]>([]);
  const query = useQuery({ queryKey: ["order-party-options", primary, kind, search, page, territoryId], queryFn: () => api<{ items: Party[]; hasMore: boolean; reason?: string }>(primary ? "/orders/options" : "/secondary-orders/options", { query: { kind, q: search, page, territoryId } }) });
  useEffect(() => { setItems([]); setPage(1); }, [kind, search, territoryId]);
  useEffect(() => { if (query.data) setItems(previous => page === 1 ? query.data.items : [...previous.filter(p => !query.data.items.some(n => n.id === p.id)), ...query.data.items]); }, [query.data, page]);
  const selected = items.find(p => p.id === value);
  return <div className="space-y-2"><input aria-label={`Search ${kind}`} className="pr-input" placeholder={`Search ${kind}…`} value={search} onChange={e => setSearch(e.target.value)} />
    <select className="pr-input" aria-label={`Select ${kind}`} value={value} onChange={e => onChange(e.target.value, items.find(p => p.id === e.target.value))}><option value="">Choose {kind}</option>{value && !items.some(p => p.id === value) && <option value={value}>{selectedName || `Selected ${kind}`}</option>}{items.map(p => <option key={p.id} value={p.id}>{p.name} · {p.city}</option>)}</select>
    {value && <div className="rounded-lg border p-3 text-sm" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}><div className="font-semibold">{selected?.name ?? selectedName ?? `Selected ${kind}`}</div><div className="mt-1 text-xs" style={{ color: "var(--pr-text-muted)" }}>{[selected?.territoryName, selected?.address || selected?.city, selected?.phone].filter(Boolean).join(" · ") || "Selection will be validated when the order is saved."}</div>{selected?.stockistName && kind !== "stockist" && <div className="mt-2 text-xs"><span style={{ color: "var(--pr-text-muted)" }}>Linked Stockist:</span> {selected.stockistName}</div>}</div>}
    {query.isLoading && <small>Loading…</small>}{query.error && <p role="alert">{query.error.message}</p>}{query.data?.reason && <p>No territory assigned. Ask your administrator to update your mapping.</p>}
    {query.data?.hasMore && <button type="button" onClick={() => setPage(p => p + 1)}>Load more</button>}
  </div>;
}
