import type { ProductUnits } from './product-units';
export type ProposedProduct = ProductUnits & { name: string; category: string; mrp?: number | null; packSize: number; principalId?: string | null; principalName?: string | null; brand?: string; strength?: string; dosageForm?: string };
export type StockLine = { lineId: string; productId: string | null; catalogStatus: "linked" | "awaiting_product_setup"; requestedProduct?: ProposedProduct; name: string; unit: string; requested: number; approved: number; cancelled: number; available: number; reserved: number; dispatched: number; received: number };
export type StockMovement = { id: string; productId: string; quantity: number; receivedQty: number; state: string; tracking: string; batch?: { batchNo: string; expiryDate: string } };
export type WorkflowPosition = { phase: "approval" | "admin_resolution" | "fulfilment" | "complete"; stage: string | null; holder: { kind: string; id: string | null; name: string } | null; nextHolder: { kind: string; id: string; name: string } | null; reason: string | null; currentStep?: string | null; steps?: { key: string; label: string; state: "pending" | "current" | "completed" | "blocked"; reason?: string | null; completedAt?: string | null }[] };
export type StockRequest = { id: string; reference: string; purpose: string; territoryId: string | null; territoryName: string; requestedForUserId: string; createdById: string; currentApproverId: string | null; fulfilmentOwnerId: string | null; stage: string; status: string; fulfilmentStatus: string; priority: string; reason: string; notes: string; neededBy: string | null; expectedAt: string | null; revision: number; version: number; resolutionReason: string | null; createdAt: string; lines: StockLine[]; movements: StockMovement[]; users: { id: string; name: string }[]; workflow: WorkflowPosition; allowedActions: string[]; history: { id: string; action: string; actorName: string; createdAt: string; detail: { text: string } }[] };
export type StockOptions = {
  fulfilmentDepartments?: { id: string; name: string; activeMembers: number; syncedMembers?: number; inactiveMembers?: number; hrmsActiveEmployees?: number | null; syncRequired?: boolean }[];
  fulfilmentDepartmentStatus?: { lastSyncAt: string | null; lastSyncStatus: string | null; lastSyncError: string | null; hrmsAvailable: boolean };
  canManageProducts?: boolean;
  products: ({ id: string; name: string; category: string | null; packSize: number; stock: number } & ProductUnits)[];
  principals?: { id: string; name: string }[];
  territories: { id: string; name: string; managerId: string | null }[];
  users: { id: string; name: string; role: string }[];
  policies: { scopeKey: string; headId: string | null; centralId: string; fulfilmentOwnerId: string | null; enabled: boolean; version: number }[];
  purposes: string[];
  canWrite: boolean;
  canConfigure: boolean;
  canFulfil: boolean;
  currentUserId: string;
};
const labels: Record<string, string> = { catalogue: "Product setup", central: "Final approver", mine: "My requests", assigned: "Needs my action", fulfilment: "Fulfilment", history: "History", resolution: "Admin resolution", sample: "Sample replenishment", company: "Company inventory", pending: "Awaiting review", returned: "Returned for changes", forward: "Endorse and forward", resolve_product: "Set up requested product", awaiting_product_setup: "Awaiting product setup", approve: "Approve stock release", return: "Return for changes", wait: "Update expected supply", warehouse_receive: "Record warehouse receipt", allocate: "Allocate stock", release: "Release reservation", dispatch: "Release to territory", dispatched: "Released to territory", released: "Released to territory", receive: "Confirm receipt", reconcile: "Resolve discrepancy", close: "Close remaining quantity", assign: "Assign owner", copy: "Copy to new request", edit: "Edit request", submit: "Submit request" };
export const stockLabel = (s: string) => labels[s] ?? s.replaceAll("_", " ").replace(/^./, c => c.toUpperCase());
export const stockState = (r: StockRequest) => r.resolutionReason ? "Admin resolution" : r.status === "pending" && r.stage === "central" && r.lines.some(line => !line.productId) ? "Awaiting product setup" : stockLabel(r.status === "approved" ? r.fulfilmentStatus : r.status);
export function historyText(text: string) { try { return (JSON.parse(text) as { text?: string }).text ?? text; } catch { return text; } }
