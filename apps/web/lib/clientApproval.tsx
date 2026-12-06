"use client";
import { usePermStore } from "@/stores/permStore";

export interface PendingClientChange {
  outcome: "pending_approval";
  requestId: string;
  reference: string;
  status: string;
  currentApproverId: string | null;
  resolutionReason: string | null;
  amended?: boolean;
}
export function trackClientSubmission(value: unknown): value is PendingClientChange {
  if (!value || typeof value !== "object" || !("outcome" in value) || value.outcome !== "pending_approval") return false;
  const pending = value as PendingClientChange;
  window.location.assign(`/client-approvals?request=${encodeURIComponent(pending.requestId)}`);
  return true;
}
export function ClientSaveLabel({ module }: { module: string }) {
  const can = usePermStore(s => s.can);
  return <>{can(module, "full") ? "Save" : "Submit for approval"}</>;
}
