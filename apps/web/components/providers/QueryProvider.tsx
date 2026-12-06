"use client";

import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from '@/lib/apiClient';
import { useAuthStore } from '@/stores/authStore';
import { makeQueryClient } from "@/lib/queryClient";
import { subscribeAccessRefresh } from "@/lib/accessRefresh";

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [client] = useState(() => makeQueryClient());
  const identity = useAuthStore(state => state.user ? `${state.user.tenantId}:${state.user.id}` : null);
  useEffect(() => {
    if (!identity) return;
    let alive = true, revision: string | undefined;
    async function refresh() {
      if (!alive) return;
      try {
        const response = await api<{user?:{accessScopeRevision?:string; designation?:string|null; departmentName?:string|null; roleDashboardEnabled?:boolean}}>('/users/me');
        if (!alive) return;
        const current = useAuthStore.getState();
        if (current.user && `${current.user.tenantId}:${current.user.id}` === identity && response.user) {
          const nextUser = { ...current.user, ...response.user };
          if (JSON.stringify(current.user) !== JSON.stringify(nextUser)) useAuthStore.setState({ user: nextUser });
        }
        const next = response.user?.accessScopeRevision;
        if (typeof next === 'string') {
          if (revision !== undefined && revision !== next) { await client.cancelQueries(); await client.resetQueries(); }
          revision = next;
        }
      } catch { /* Ordinary connection failures retain displayed data. */ }
    }
    const unsubscribe = subscribeAccessRefresh(refresh);
    return () => { alive = false; unsubscribe(); };
  }, [client, identity]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
