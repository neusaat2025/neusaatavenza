"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { mergeRouteSelection } from "@/lib/tourPlanRouteSelection";
import { useQuery } from "@tanstack/react-query";
import { MapPinOff, Search, Signpost } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  fetchTourPlanOrgRoutes,
  fetchTourPlanRouteClients,
  type TourPlanClientType,
  type TourPlanRouteClient,
} from "@/lib/api";

type Selection = Record<TourPlanClientType, Set<string>>;

export function OrgRoutePlanner({
  territoryId,
  selected,
  onApply,
  renderPlanningActions,
}: {
  territoryId: string;
  selected: Selection;
  onApply: (next: Selection) => void;
  renderPlanningActions?: (client: TourPlanRouteClient) => ReactNode;
}) {
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [reviewing, setReviewing] = useState(false);
  const [reviewRoutes,setReviewRoutes]=useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [routeSearch, setRouteSearch] = useState("");
  useEffect(() => setRouteSearch(""), [territoryId]);
  const initialized = useRef<string | null>(null);

  const catalogue = useQuery({
    queryKey: ["tour-plan", "org-routes", territoryId],
    enabled: !!territoryId,
    queryFn: async () => {
      const routes = await fetchTourPlanOrgRoutes(territoryId);
      const lists = await Promise.all(routes.map((route) => fetchTourPlanRouteClients(territoryId, route.id)));
      return { routes, clients: new Map(routes.map((route, index) => [route.id, lists[index] ?? []])) };
    },
  });

  useEffect(() => {
    if (!catalogue.data) return;
    const next = new Set<string>();
    for (const clients of catalogue.data.clients.values()) {
      for (const client of clients) {
        if (selected[client.type].has(client.id)) next.add(`${client.type}:${client.id}`);
      }
    }
    setDraft(previous => previous.size===next.size && [...previous].every(key=>next.has(key)) ? previous : next);
    if(initialized.current!==territoryId) {
      setReviewing(false);
      setReviewRoutes(new Set([...catalogue.data.clients.values()].flat().filter(client=>next.has(`${client.type}:${client.id}`)).map(client=>client.route.id)));
      initialized.current=territoryId;
    }
  }, [catalogue.data, selected, territoryId]);

  const clientsFor = (routeId: string) => catalogue.data?.clients.get(routeId) ?? [];
  const countFor = (routeId: string) => clientsFor(routeId).filter((client) => draft.has(`${client.type}:${client.id}`)).length;

  function toggleRoute(routeId: string) {
    const clients = clientsFor(routeId);
    const all = clients.length > 0 && countFor(routeId) === clients.length;
    const next=new Set(draft);
    for(const client of clients){const key=`${client.type}:${client.id}`;all?next.delete(key):next.add(key);}
    setDraft(next);
    setReviewRoutes(previous=>{const routes=new Set(previous);all?routes.delete(routeId):routes.add(routeId);return routes;});
    onApply(mergeRouteSelection(selected,[...catalogue.data!.clients.values()].flat(),next,new Set([routeId])));
  }

  function toggleClient(client:TourPlanRouteClient){
    const next=new Set(draft),key=`${client.type}:${client.id}`;
    next.has(key)?next.delete(key):next.add(key);
    setDraft(next);
    onApply(mergeRouteSelection(selected,clientsFor(client.route.id),next,new Set([client.route.id])));
  }

  const reviewClients = useMemo(() => {
    if (!catalogue.data) return [];
    const term = search.trim().toLowerCase();
    return [...catalogue.data.clients.values()].flat()
      .filter((client) => {
        const routeHasSelection = reviewRoutes.has(client.route.id);
        if (!routeHasSelection) return false;
        if (!term) return true;
        return client.name.toLowerCase().includes(term)
          || (client.area?.name ?? "").toLowerCase().includes(term)
          || (client.city ?? "").toLowerCase().includes(term);
      })
      .sort((a, b) => a.route.name.localeCompare(b.route.name)
        || (a.area?.name ?? "").localeCompare(b.area?.name ?? "")
        || a.name.localeCompare(b.name));
  // Keep reviewed groups visible when the final client is unchecked, so it can be restored.
  }, [catalogue.data, reviewRoutes, search]); // eslint-disable-line react-hooks/exhaustive-deps


  if (catalogue.isLoading) {
    return <div className="py-8 text-center text-sm" style={{ color: "var(--pr-text-muted)" }}>Loading Routes and clients…</div>;
  }
  if (catalogue.isError) {
    return (
      <div className="rounded-(--pr-radius-md) border p-4 text-sm" style={{ borderColor: "var(--pr-danger-500)", color: "var(--pr-danger-500)" }}>
        Could not load Routes for this Headquarter. <button className="underline" onClick={() => catalogue.refetch()}>Retry</button>
      </div>
    );
  }
  if (!catalogue.data?.routes.length) {
    return <div className="rounded-(--pr-radius-md) border p-4 text-sm" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}>No Routes are configured under this Headquarter. Use Browse or Map instead.</div>;
  }

  return (
    <div className="space-y-3">
      <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
        Select Routes to include their mapped clients automatically. Review the list to remove exceptions.
      </p>
      <input aria-label="Search Routes" className="pr-input" placeholder="Search Routes…" value={routeSearch} onChange={event => setRouteSearch(event.target.value)} />
      {routeSearch && <button type="button" onClick={() => setRouteSearch("")}>Clear Route search</button>}
      {!catalogue.data.routes.some(route => route.name.toLowerCase().includes(routeSearch.trim().toLowerCase())) && <p>No matching Routes.</p>}
      <div className="max-h-64 overflow-auto rounded-(--pr-radius-md) border" style={{ borderColor: "var(--pr-border)" }}>
        {catalogue.data.routes.filter(route => route.name.toLowerCase().includes(routeSearch.trim().toLowerCase())).map((route) => {
          const clients = clientsFor(route.id);
          const count = countFor(route.id);
          const checked = clients.length > 0 && count === clients.length;
          const partial = count > 0 && !checked;
          return (
            <label key={route.id} className="flex cursor-pointer items-center gap-3 border-b px-3 py-2.5 last:border-b-0" style={{ borderColor: "var(--pr-border)" }}>
              <input
                type="checkbox"
                checked={checked}
                ref={(node) => { if (node) node.indeterminate = partial; }}
                disabled={clients.length === 0}
                onChange={() => toggleRoute(route.id)}
              />
              <Signpost size={16} style={{ color: "var(--pr-brand-600)" }} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>{route.name}</span>
                <span className="block truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>
                  {route.counts.total === 0 ? "No mapped clients" : `${route.counts.total} clients · ${route.counts.doctor} doctors · ${route.counts.chemist} chemists · ${route.counts.stockist} stockists · ${route.counts.farm} farms`}
                </span>
              </span>
              {count > 0 && <Badge tone="brand">{count}/{clients.length}</Badge>}
            </label>
          );
        })}
      </div>
      <p className="text-sm font-semibold">{draft.size} calls selected from Routes</p>
      <Button variant="secondary" disabled={draft.size === 0 && !reviewing} onClick={() => setReviewing((value) => !value)}>
        {reviewing ? "Hide client review" : `Review ${draft.size} clients`}
      </Button>
      {reviewing && (
        <div className="space-y-2">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--pr-text-muted)" }} />
            <input className="pr-input w-full pl-9" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search selected Route clients…" />
          </div>
          <div className="max-h-72 overflow-auto rounded-(--pr-radius-md) border" style={{ borderColor: "var(--pr-border)" }}>
            {reviewClients.map((client) => (
              <div key={`${client.type}:${client.id}`}><label className="flex cursor-pointer items-center gap-2 border-b px-3 py-2 last:border-b-0" style={{ borderColor: "var(--pr-border)" }}>
                <input type="checkbox" checked={draft.has(`${client.type}:${client.id}`)} onChange={() => toggleClient(client)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>{client.name}</span>
                  <span className="block truncate text-xs" style={{ color: "var(--pr-text-muted)" }}>{client.route.name} · {client.area?.name ?? "Route level"}</span>
                </span>
                <Badge tone={client.type === "doctor" ? "brand" : client.type === "chemist" ? "info" : client.type === "stockist" ? "warning" : "success"}>{client.type}</Badge>
                {!client.hasCoordinates && <MapPinOff size={14} aria-label="No map location" style={{ color: "var(--pr-text-muted)" }} />}
              </label>
              {draft.has(`${client.type}:${client.id}`) && renderPlanningActions && <div className="px-3 pb-3">{renderPlanningActions(client)}</div>}
              </div>
            ))}
          </div>
          <Button onClick={()=>setReviewing(false)}>Done reviewing</Button>
        </div>
      )}
    </div>
  );
}
