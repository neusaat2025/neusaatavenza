"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Building2, ClipboardList, Layers, LogOut, ShieldCheck, ToggleRight } from "lucide-react";
import { AvenzaLogo } from "@/components/brand/AvenzaLogo";
import { platformSession, type PlatformAdminInfo } from "@/lib/platform";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/platform/tenants", label: "Organisations", icon: Building2 },
  { href: "/platform/plans", label: "Plans", icon: Layers },
  { href: "/platform/features", label: "Feature catalogue", icon: ToggleRight },
  { href: "/platform/admins", label: "Platform admins", icon: ShieldCheck },
  { href: "/platform/audit", label: "Audit and requests", icon: ClipboardList },
];

export default function PlatformLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isLogin = pathname === "/platform/login";
  const [admin, setAdmin] = useState<PlatformAdminInfo | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const token = platformSession.token();
    if (!isLogin && !token) {
      router.replace("/platform/login");
      return;
    }
    setAdmin(platformSession.admin());
    setReady(true);
  }, [isLogin, router, pathname]);

  if (isLogin) return <>{children}</>;
  if (!ready) return null;

  return (
    <div className="min-h-screen md:flex" style={{ background: "var(--pr-surface-tint)" }}>
      <aside className="border-b md:min-h-screen md:w-64 md:border-b-0 md:border-r" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
        <div className="flex items-center gap-3 px-5 py-5">
          <AvenzaLogo size={40} />
          <div className="min-w-0">
            <div className="text-xs font-semibold uppercase tracking-[0.16em]" style={{ color: "var(--pr-text-muted)" }}>Neusaat Avenza</div>
            <div className="mt-1 text-lg font-semibold">Platform console</div>
          </div>
        </div>
        <nav aria-label="Platform" className="flex gap-1 overflow-x-auto px-3 pb-3 md:flex-col md:overflow-visible">
          {NAV.map(({ href, label, icon: Icon }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn("flex items-center gap-3 whitespace-nowrap rounded-(--pr-radius-sm) px-3 py-2 text-sm font-medium", active ? "bg-(--pr-brand-subtle) text-(--pr-brand-600)" : "hover:bg-(--pr-surface-raised)")}
              >
                <Icon size={16} aria-hidden /> {label}
              </Link>
            );
          })}
        </nav>
        <div className="hidden px-5 py-4 text-xs md:block" style={{ color: "var(--pr-text-secondary)" }}>
          {admin && (
            <>
              <div className="font-medium" style={{ color: "var(--pr-text-primary)" }}>{admin.name}</div>
              <div className="truncate">{admin.email}</div>
            </>
          )}
          <button
            type="button"
            className="mt-3 inline-flex items-center gap-2 text-sm font-medium hover:underline"
            onClick={() => { platformSession.clear(); router.replace("/platform/login"); }}
          >
            <LogOut size={14} aria-hidden /> Sign out
          </button>
        </div>
      </aside>
      <main id="main-content" className="min-w-0 flex-1 px-4 py-6 md:px-8">
        <div className="mx-auto max-w-6xl">{children}</div>
      </main>
    </div>
  );
}
