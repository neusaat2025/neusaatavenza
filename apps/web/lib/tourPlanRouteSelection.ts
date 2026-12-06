export type RouteClientType = "doctor" | "chemist" | "stockist" | "farm";
export type RouteSelection = Record<RouteClientType,Set<string>>;
export function mergeRouteSelection(current:RouteSelection, clients:{id:string;type:RouteClientType;route:{id:string}}[], keys:Set<string>, touched:Set<string>):RouteSelection {
  const next:RouteSelection={doctor:new Set(current.doctor),chemist:new Set(current.chemist),stockist:new Set(current.stockist),farm:new Set(current.farm)};
  for(const client of clients){if(!touched.has(client.route.id))continue;next[client.type].delete(client.id);if(keys.has(`${client.type}:${client.id}`))next[client.type].add(client.id);}
  return next;
}
