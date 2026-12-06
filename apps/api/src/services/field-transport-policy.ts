/** Transport is independent of the immutable distance/pricing policy. */
export const TRANSPORT_CAPABILITY = 'field_transport_v1';
export type FieldTransportPolicy = {
  version: 1; mode: 'legacy' | 'batch_15m'; routineSeconds: number;
  graceSeconds: number; stationaryPilot: boolean; optionalWorkPilot: boolean;
};
export function fieldTransportPolicy(settings: unknown, userId: string, capability?: string): FieldTransportPolicy | undefined {
  if (capability !== TRANSPORT_CAPABILITY) return undefined;
  const config = (settings as { fieldTransport?: Record<string, unknown> } | null)?.fieldTransport;
  const enabled = config?.enabled === true && Array.isArray(config.pilotUserIds) && config.pilotUserIds.includes(userId);
  return { version: 1, mode: enabled ? 'batch_15m' : 'legacy', routineSeconds: enabled ? 900 : 120,
    graceSeconds: 300, stationaryPilot: enabled && Array.isArray(config?.stationaryUserIds) && config.stationaryUserIds.includes(userId),
    optionalWorkPilot: enabled && Array.isArray(config?.stationaryUserIds) && config.stationaryUserIds.includes(userId) };
}
export function transportDeliveryWindow(snapshot: unknown): number {
  return (snapshot as FieldTransportPolicy | null)?.mode === 'batch_15m' ? 20 * 60_000 : 5 * 60_000;
}

export const TECHNICAL_FIELD_ALERTS = ['tracking_gap','weak_gps_interval','low_accuracy','upload_delayed','device_developer_mode'];
export function isTransportDiagnostic(snapshot: unknown, type: string): boolean {
  return (snapshot as FieldTransportPolicy | null)?.mode === 'batch_15m' && TECHNICAL_FIELD_ALERTS.includes(type);
}
