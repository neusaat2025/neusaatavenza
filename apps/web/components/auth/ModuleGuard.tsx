"use client";

import type { ReactNode } from "react";
import { ShieldOff } from "lucide-react";
import { usePermStore } from "@/stores/permStore";
import { EmptyState } from "@/components/ui/EmptyState";
import type { AccessLevel } from "@/lib/api";

/**
 * Page-level RBAC guard. Renders children only when the current user has at
 * least `level` access to `module` (resolved from the server permission
 * matrix via permStore). Until permissions load it shows a spinner so we
 * never flash a "No access" screen at an authorized user.
 *
 * This is defense-in-depth for the UX layer — the API's requireRole guards
 * remain the security source of truth. Wrapping a page here means its
 * data-fetching hooks never run for an unauthorized role, so we avoid the
 * broken/blank screen produced by a flurry of 403 responses.
 */
export function ModuleGuard({
  module,
  level = "read",
  children,
}: {
  module: string;
  level?: AccessLevel;
  children: ReactNode;
}) {
  const loaded = usePermStore((s) => s.loaded);
  const can = usePermStore((s) => s.can);

  if (!loaded) {
    return (
      <div
        className="min-h-[50vh] flex flex-col items-center justify-center gap-4"
        role="status"
        aria-live="polite"
        aria-label="Checking access"
      >
        <span
          className="h-9 w-9 rounded-full animate-spin"
          style={{
            border: "3px solid color-mix(in srgb, var(--pr-brand-500) 25%, transparent)",
            borderTopColor: "var(--pr-brand-500)",
          }}
        />
        <span className="text-sm" style={{ color: "var(--pr-text-muted)" }}>
          Checking access…
        </span>
      </div>
    );
  }

  if (!can(module, level)) {
    return (
      <EmptyState
        Icon={ShieldOff}
        title="No access"
        description="You don't have permission to view this page. Contact your administrator if you need access."
      />
    );
  }

  return <>{children}</>;
}
