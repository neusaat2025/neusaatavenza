"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchAssignableTerritories, fetchOrgPlacementOptions } from "@/lib/api";

export type PlacementFilterValue = { headquarterId: string; routeId: string; areaId: string };

export function ClientPlacementFilters({ value, onChange }: {
  value: PlacementFilterValue;
  onChange: (value: PlacementFilterValue) => void;
}) {
  const headquarters = useQuery({
    queryKey: ["territories", "assignable"],
    queryFn: fetchAssignableTerritories,
    staleTime: 5 * 60_000,
  });
  const routes = useQuery({
    queryKey: ["org-placement-filter", "route", value.headquarterId],
    queryFn: () => fetchOrgPlacementOptions({ territoryId: value.headquarterId, level: "route" }),
    enabled: !!value.headquarterId,
  });
  const areas = useQuery({
    queryKey: ["org-placement-filter", "area", value.headquarterId, value.routeId],
    queryFn: () => fetchOrgPlacementOptions({ territoryId: value.headquarterId, level: "area", routeId: value.routeId }),
    enabled: !!value.headquarterId && !!value.routeId,
  });
  return (
    <div className="flex flex-wrap gap-2">
      <select className="pr-input min-w-44" aria-label="Filter by Headquarter" value={value.headquarterId}
        onChange={(event) => onChange({ headquarterId: event.target.value, routeId: "", areaId: "" })}>
        <option value="">All Headquarters</option>
        {(headquarters.data ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <select className="pr-input min-w-40" aria-label="Filter by Route" value={value.routeId} disabled={!value.headquarterId}
        onChange={(event) => onChange({ ...value, routeId: event.target.value, areaId: "" })}>
        <option value="">All Routes</option>
        {(routes.data?.items ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <select className="pr-input min-w-40" aria-label="Filter by Area" value={value.areaId} disabled={!value.routeId}
        onChange={(event) => onChange({ ...value, areaId: event.target.value })}>
        <option value="">All Areas</option>
        {(areas.data?.items ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </div>
  );
}
