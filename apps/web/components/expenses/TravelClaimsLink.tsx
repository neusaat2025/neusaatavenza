"use client";
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/apiClient';
import { useAuthStore } from '@/stores/authStore';
import { usePermStore } from '@/stores/permStore';
const style='rounded-lg border px-3 py-2 text-sm font-medium';
export function TravelClaimsLink() {
  const {data}=useQuery({queryKey:['travel-claims','availability'],queryFn:()=>api<{enabled:boolean}>('/travel-claims/availability'),retry:false,staleTime:60000});
  const role=useAuthStore(s=>s.user?.role),can=usePermStore(s=>s.can);
  // Settings must stay reachable while travel claims are off: that page turns them on.
  const admin=(role==='admin'||role==='super_admin')&&can('integrations','full');
  return <>
    {admin&&<Link href="/settings/expenses" className={style}>Expense settings</Link>}
    {data?.enabled&&<Link href="/expenses/travel" className={style}>Travel by payroll period</Link>}
  </>;
}
