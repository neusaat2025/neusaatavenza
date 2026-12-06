// Best-effort WhatsApp notifications for order status changes.
// Compliance: only fires when the tenant has WhatsApp configured and opted in
// (tenant.settings.whatsapp.notifyOrders === true). Never sends PHI — messages
// contain only order reference, party name, and status. All failures are swallowed
// so a messaging outage never blocks the order workflow.
import { prisma } from "../db.js";
import { WhatsAppService } from "./whatsapp.service.js";

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  submitted: "Submitted",
  confirmed: "Confirmed",
  booked: "Booked",
  invoiced: "Invoiced",
  billed: "Billed",
  dispatched: "Dispatched",
  in_transit: "In Transit",
  delivered: "Delivered",
  returned: "Returned",
  cancelled: "Cancelled",
};

/// Whether this tenant sends order notifications, and the name to sign them
/// with. Both come from the same row, so they are read in one query.
async function notifySettings(tenantId: string): Promise<{ enabled: boolean; company: string | null }> {
  const t = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { name: true, settings: true },
  });
  const settings = t?.settings as Record<string, unknown> | null;
  const s = settings?.whatsapp as Record<string, unknown> | undefined;
  // A custom branding title wins over the raw tenant name, matching what the
  // apps show and what the rep's own manual messages are signed with.
  const branding = settings?.branding as Record<string, unknown> | undefined;
  const title = typeof branding?.title === "string" ? branding.title.trim() : "";
  const company = title || t?.name?.trim() || null;
  return { enabled: Boolean(s?.notifyOrders), company };
}

export async function notifyOrderStatus(opts: {
  tenantId: string;
  to: string | null | undefined;
  partyName: string;
  orderRef: string;
  status: string;
  kind: "primary" | "secondary";
  /// True when a message actually went out.
  ///
  /// This returned `void`, so a caller could not tell "sent" from "skipped
  /// because the tenant has WhatsApp switched off". The order share ledger
  /// needs that distinction: recording a share that never happened would hide
  /// the order from the rep's own follow-up list.
}): Promise<boolean> {
  try {
    if (!opts.to) return false;
    const { enabled, company } = await notifySettings(opts.tenantId);
    if (!enabled) return false;
    const label = STATUS_LABEL[opts.status] ?? opts.status;
    const kindLabel = opts.kind === "primary" ? "Order" : "Secondary order";
    // Signed off the same way the rep's own message is, so a customer who gets
    // one of each does not have to work out that they came from one company.
    const body =
      `Hello ${opts.partyName}, your ${kindLabel} ${opts.orderRef} is now: ${label}.` +
      (company ? `\n\nThank you,\n${company}` : "");
    await WhatsAppService.sendText({ tenantId: opts.tenantId, to: opts.to, body });
    return true;
  } catch {
    // Best-effort only: a messaging outage must never block the order workflow,
    // and an unsent message must not be recorded as sent.
    return false;
  }
}
