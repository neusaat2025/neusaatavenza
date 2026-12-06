"use client";

import { QueryClient } from "@tanstack/react-query";

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000, // 60s default for lists
        refetchOnWindowFocus: false,
        retry: (failureCount, error: unknown) => {
          if (failureCount >= 2) return false;
          const status = (error as { status?: number })?.status;
          if (typeof status === "number" && status >= 400 && status < 500) return false;
          return true;
        },
      },
    },
  });
}

/** Per-query overrides used on the dashboard surfaces. */
export const dashboardQueryConfig = {
  staleTime: 30_000,
  refetchOnWindowFocus: true,
} as const;
