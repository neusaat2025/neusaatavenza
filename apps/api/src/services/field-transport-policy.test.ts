import { describe, expect, it } from 'vitest';
import { fieldTransportPolicy, TRANSPORT_CAPABILITY, transportDeliveryWindow } from './field-transport-policy.js';
describe('scoped field transport', () => {
  const settings = {fieldTransport:{enabled:true,pilotUserIds:['a'],stationaryUserIds:['b']}};
  it('leaves old clients unchanged and excludes non-pilot employees', () => {
    expect(fieldTransportPolicy(settings,'a')).toBeUndefined();
    expect(fieldTransportPolicy(settings,'b',TRANSPORT_CAPABILITY)?.mode).toBe('legacy');
  });
  it('keeps stationary tuning separate and defaults dormant', () => {
    expect(fieldTransportPolicy(settings,'a',TRANSPORT_CAPABILITY)).toMatchObject({mode:'batch_15m',routineSeconds:900,stationaryPilot:false});
    expect(fieldTransportPolicy({},'a',TRANSPORT_CAPABILITY)?.mode).toBe('legacy');
    expect(fieldTransportPolicy({fieldTransport:{...settings.fieldTransport,enabled:false}},'a',TRANSPORT_CAPABILITY)?.mode).toBe('legacy');
  });
  it('allows delivery grace only for adopted sessions', () => {
    expect(transportDeliveryWindow(null)).toBe(300000);
    expect(transportDeliveryWindow({mode:'batch_15m'})).toBe(1200000);
  });
});
