"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";
import { PACKAGED_BRANDING } from "@/lib/branding";

interface Branding {
  browserTitle: string;
  iconUrl?: string;
}

export function AppBrandingTitle() {
  const user = useAuthStore((s) => s.user);
  const pathname = usePathname();

  const { data } = useQuery({
    queryKey: ["app", "branding"],
    queryFn: () => api<{ branding: Branding }>("/users/branding"),
    enabled: !!user,
  });

  useEffect(() => {
    const title = data?.branding?.browserTitle || PACKAGED_BRANDING.browserTitle;
    document.title = title;

    const iconUrl = data?.branding?.iconUrl || PACKAGED_BRANDING.iconUrl;
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = iconUrl;
  // pathname: Next.js resets document.title on every client-side navigation
  // via its metadata system. Re-applying here keeps the custom title in sync
  // without a hard refresh.
  }, [data?.branding?.browserTitle, data?.branding?.iconUrl, pathname]);

  return null;
}
