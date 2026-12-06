import type { ClientOrgPlacement } from "./api";

export function clientPlacementPath(
  headquarter: { name: string } | null | undefined,
  placement: ClientOrgPlacement | null | undefined,
  legacyHeadquarter?: string | null,
) {
  return [
    headquarter?.name ?? legacyHeadquarter,
    placement?.route?.name,
    placement?.area?.name,
  ].filter((value): value is string => Boolean(value?.trim())).join(" · ");
}
