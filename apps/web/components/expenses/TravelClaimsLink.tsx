"use client";
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/apiClient';
export function TravelClaimsLink() {
  const {data}=useQuery({queryKey:['travel-claims','availability'],queryFn:()=>api<{enabled:boolean}>('/travel-claims/availability'),retry:false,staleTime:60000});
  if(!data?.enabled)return null;
  return <Link href="/expenses/travel" className="rounded-lg border px-3 py-2 text-sm font-medium">Travel by payroll period</Link>;
}
