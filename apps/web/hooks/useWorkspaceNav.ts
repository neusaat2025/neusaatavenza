"use client";
import { useMemo } from "react";
import { Receipt, Warehouse } from "lucide-react";
import { navSections, type NavSection } from "@/lib/nav";
import { usePermStore } from "@/stores/permStore";
import { useAuthStore } from "@/stores/authStore";
import { useQuery } from '@tanstack/react-query';
import { updateFeed } from '@/lib/companyUpdates';

export function useWorkspaceNav(): NavSection[] {
  const can = usePermStore(s => s.can);
  const canAi = usePermStore(s => s.canAi);
  const workspace = usePermStore(s => s.workspace);
  const role = useAuthStore(s => s.user?.role);
  const userId = useAuthStore(s => s.user?.id);
  const unread = useQuery({queryKey:['company-updates-count',userId],queryFn:()=>updateFeed({limit:1}),enabled:!!userId,refetchInterval:60000});
  const count = unread.data?.unreadCount ?? 0;
  return useMemo(() => {
    const sections = navSections.map(s=>({...s,items:s.items.map(i=>i.href==='/notices'?{...i,label:`Company Updates${count?` (${count})`:''}`}:i)}));
    const isVisible = (item: typeof sections[number]["items"][number]) =>
      (item.href === '/notices' || can(item.module) || (item.href==='/expenses'&&['manager','admin','super_admin'].includes(role??''))) &&
      (!item.requiresAi || canAi()) &&
      (!item.allowedRoles || (!!role && item.allowedRoles.includes(role))) &&
      !(item.href === "/field-days" && role === "mr");
    if (workspace !== "warehouse") return sections.map(s => ({
      ...s,
      items: s.items.filter(isVisible),
    })).filter(s => s.items.length);
    const all = sections.flatMap(s => s.items);
    return [
      // Each section names its own icon. Deriving one from the first surviving
      // item made the warehouse workspace show Order Fulfilment's lorry as the
      // heading for everything, because permission filtering decides which item
      // survives first.
      { id: "inventory", label: "Warehouse", icon: Warehouse, items: ["/warehouse", "/inventory", "/samples", "/stock-requests", "/order-fulfilment", "/batches", "/warehouse-reports"].flatMap(path => all.filter(i => i.href === path && isVisible(i))) },
      { id: "personal", label: "Personal", icon: Receipt, items: all.filter(i => ["/expenses", "/payroll-status", "/notices", "/people/dashboard", "/people/leave", "/people/my-attendance", "/people/overtime", "/people/payslips", "/people/my-tax", "/people/my-appraisal", "/people/org-chart", "/people/me"].includes(i.href) && isVisible(i)) },
    ];
  }, [can, canAi, role, workspace, count]);
}
