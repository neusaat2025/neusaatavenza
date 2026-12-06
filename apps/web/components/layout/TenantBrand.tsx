"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";
import { cn } from "@/lib/utils";
import { PACKAGED_BRANDING } from "@/lib/branding";

/** The same branding query/cache used by the header, sidebar and mobile drawer. */
export function TenantBrand({ collapsed = false, compactOnMobile = false, className }: { collapsed?: boolean; compactOnMobile?: boolean; className?: string }) {
  const user = useAuthStore(s => s.user);
  const { data } = useQuery({
    queryKey: ["app", "branding"],
    queryFn: () => api<{ branding: { title?: string; subtitle?: string; iconUrl?: string; iconText?: string } }>("/users/branding"),
    enabled: !!user,
  });
  const branding = data?.branding;
  const title = branding?.title || PACKAGED_BRANDING.title;
  const iconUrl = branding?.iconUrl || PACKAGED_BRANDING.iconUrl;
  return (
    <Link href="/dashboard" title={title} aria-label={title} className={cn("flex min-w-0 items-center gap-2.5", className)}>
      <span aria-hidden className={cn("flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg text-xs font-semibold text-(--pr-brand-700)", iconUrl ? "border border-(--pr-border) bg-white p-1" : "bg-(--pr-brand-50)")}>
        {iconUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={iconUrl} alt="" className="h-full w-full object-contain" />
          : (branding?.iconText || PACKAGED_BRANDING.iconText).slice(0, 3).toUpperCase()}
      </span>
      {!collapsed && <span className={cn("min-w-0 leading-tight", compactOnMobile && "hidden sm:block")}>
        <span className="block truncate text-sm font-semibold text-(--pr-text-primary)">{title}</span>
        <span className="mt-1 block truncate text-xs text-(--pr-text-muted)">{branding?.subtitle || PACKAGED_BRANDING.subtitle}</span>
      </span>}
    </Link>
  );
}
