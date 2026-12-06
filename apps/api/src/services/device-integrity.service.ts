import { prisma } from "../db.js";
import { createInboxNotification } from "./notification-inbox.service.js";
import { resolveNotificationRecipients } from "./notification-recipients.service.js";

export type DeviceIntegrityEvidence = {
  isMocked?: boolean;
  vpnActive?: boolean;
  vpnDetectionSupported?: boolean;
  devModeEnabled?: boolean;
  mockPackageInstalled?: boolean;
  rootDetected?: boolean;
  emulatorDetected?: boolean;
  appAttestationAvailable?: boolean;
  appAttestationPassed?: boolean;
  deviceEvidence?: Record<string, unknown> | null;
};

export class DeviceIntegrityDenied extends Error {
  constructor(public readonly code: "VPN_ACTIVE" | "MOCK_LOCATION", message: string) {
    super(message);
    this.name = "DeviceIntegrityDenied";
  }
  readonly statusCode = 422;
}

function vpnActive(evidence: DeviceIntegrityEvidence): boolean {
  return evidence.vpnActive === true || evidence.deviceEvidence?.vpnActive === true;
}

/** Persistent, deduplicated manager incident for a blocked VPN action. */
async function recordVpnIncident(input: {
  tenantId: string;
  userId: string;
  action: string;
  entityId?: string;
}) {
  const day = new Date().toISOString().slice(0, 10);
  const entityId = input.entityId ?? `vpn:${input.userId}:${day}`;
  const recipients = await resolveNotificationRecipients({
    tenantId: input.tenantId,
    subjectUserId: input.userId,
    includeDirectManager: true,
    administrators: "fallback",
  });
  for (const recipientId of recipients) {
    const dedupeKey = `vpn-active:${input.userId}:${day}:${input.action}:${recipientId}`;
    const existing = await prisma.notification.findUnique({
      where: { tenantId_userId_dedupeKey: { tenantId: input.tenantId, userId: recipientId, dedupeKey } },
      select: { id: true },
    });
    if (existing) continue;
    const alert = await prisma.alert.create({
      data: {
        tenantId: input.tenantId,
        userId: recipientId,
        type: "vpn_active",
        severity: "critical",
        title: "Field action blocked: VPN active",
        body: `A representative attempted ${input.action} while Android reported an active VPN.`,
        entityId,
      },
    });
    await createInboxNotification({
      tenantId: input.tenantId,
      userId: recipientId,
      type: "vpn_active",
      category: "manager",
      severity: "critical",
      title: "Field action blocked: VPN active",
      body: `A representative attempted ${input.action} while Android reported an active VPN.`,
      deepLink: input.entityId ? `/field-days?session=${encodeURIComponent(input.entityId)}` : "/field-days",
      sourceType: "alert",
      sourceEntityId: alert.id,
      dedupeKey,
      pushRequired: true,
      subjectUserId: input.userId,
      recipientBasis: "device_integrity",
    });
  }
}

async function recordReviewSignals(input: {
  tenantId: string;
  userId: string;
  evidence: DeviceIntegrityEvidence;
  entityId?: string;
}) {
  const nested = input.evidence.deviceEvidence ?? {};
  const enabled = (key: keyof DeviceIntegrityEvidence) =>
    input.evidence[key] === true || nested[key] === true;
  const disabled = (key: keyof DeviceIntegrityEvidence) =>
    input.evidence[key] === false || nested[key] === false;
  const signals = [
    enabled("devModeEnabled") ? "developer_options" : null,
    enabled("mockPackageInstalled") ? "mock_location_app_installed" : null,
    enabled("rootDetected") ? "root_detected" : null,
    enabled("emulatorDetected") ? "emulator_detected" : null,
    disabled("appAttestationAvailable") ? "app_attestation_unavailable" : null,
    disabled("appAttestationPassed") ? "app_attestation_failed" : null,
  ].filter((signal): signal is string => signal !== null);
  if (!signals.length) return;
  const day = new Date().toISOString().slice(0, 10);
  const recipients = await resolveNotificationRecipients({
    tenantId: input.tenantId, subjectUserId: input.userId,
    includeDirectManager: true, administrators: "fallback",
  });
  for (const recipientId of recipients) {
    const dedupeKey = `device-review:${input.userId}:${day}:${signals.sort().join(",")}:${recipientId}`;
    const existing = await prisma.notification.findUnique({
      where: { tenantId_userId_dedupeKey: { tenantId: input.tenantId, userId: recipientId, dedupeKey } },
      select: { id: true },
    });
    if (existing) continue;
    const title = "Device integrity needs review";
    const body = `Review-only signals: ${signals.join(", ").replaceAll("_", " ")}. No action was blocked by these signals alone.`;
    const alert = await prisma.alert.create({
      data: { tenantId: input.tenantId, userId: recipientId, type: "device_integrity_review",
        severity: "warning", title, body, entityId: input.userId },
    });
    await createInboxNotification({
      tenantId: input.tenantId, userId: recipientId, type: "device_integrity_review",
      category: "manager", severity: "warning", title, body,
      deepLink: input.entityId
        ? `/field-days?session=${encodeURIComponent(input.entityId)}`
        : "/field-days",
      sourceType: "alert", sourceEntityId: alert.id, dedupeKey, pushRequired: false,
      subjectUserId: input.userId, recipientBasis: "device_integrity",
    });
  }
}

/**
 * One server-side preflight used by online requests and offline replay. The
 * evidence is captured at the action boundary, so a queued mutation cannot
 * bypass a denial by reaching a different route later.
 */
export async function assertDeviceIntegrity(input: {
  tenantId: string;
  userId: string;
  action: string;
  evidence: DeviceIntegrityEvidence;
  entityId?: string;
}) {
  await recordReviewSignals(input).catch(() => {});
  if (vpnActive(input.evidence)) {
    await recordVpnIncident(input).catch(() => {});
    throw new DeviceIntegrityDenied("VPN_ACTIVE", "VPN is active. Turn it off and retry this action.");
  }
  if (input.evidence.isMocked === true) {
    throw new DeviceIntegrityDenied("MOCK_LOCATION", "Location could not be verified. Disable mock location and retry.");
  }
}

