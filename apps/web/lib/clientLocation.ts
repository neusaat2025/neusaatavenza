import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/apiClient";

export type ClientKind = "doctor" | "chemist" | "stockist" | "farm";

/** A company's rules for client pins and check-ins (API: services/client-location-policy.ts). */
export interface ClientLocationPolicy {
  radiusEditBy: "everyone" | "managers";
  defaultRadius: Record<ClientKind, number>;
  outsideRadius: "warn" | "block";
  blockMaxAccuracy: number;
}

export interface ClientLocationView {
  clientLocation: ClientLocationPolicy;
  /** Clients whose saved radius is wider than the company default, by type. */
  aboveDefault: Record<ClientKind, number>;
}

/** What the signed-in person may do, from `GET /field-days/config`. */
export interface MyClientLocation {
  radiusEditable: boolean;
  defaultRadius: Record<ClientKind, number>;
  outsideRadius: "warn" | "block";
  blockMaxAccuracy: number;
}

export const RADIUS_MIN = 25;
export const RADIUS_MAX = 5000;

export const fetchClientLocation = () => api<ClientLocationView>("/admin/client-location");
export const saveClientLocation = (policy: ClientLocationPolicy, reason: string) =>
  api<ClientLocationView>("/admin/client-location", { method: "PUT", body: { policy, reason } });
export const resetWideRadiuses = (reason: string) =>
  api<ClientLocationView & { reset: Record<ClientKind, number> }>("/admin/client-location/reset-radius", { method: "POST", body: { reason } });

/**
 * Whether this person may set a client's radius, and the company default for
 * the type. While loading, the slider stays available as it always was; the
 * server applies the rule on save either way.
 */
export function useClientRadiusRule(kind: ClientKind | null): { editable: boolean; defaultRadius: number | null } {
  const q = useQuery({
    queryKey: ["field-days", "config", "client-location"],
    queryFn: () => api<{ clientLocation?: MyClientLocation }>("/field-days/config"),
    staleTime: 5 * 60_000,
    enabled: kind !== null,
  });
  const rule = kind ? q.data?.clientLocation : undefined;
  return { editable: rule?.radiusEditable ?? true, defaultRadius: kind && rule ? rule.defaultRadius[kind] : null };
}
