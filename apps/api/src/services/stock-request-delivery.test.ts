import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db, pool, push, notify, history } = vi.hoisted(() => ({
  pool: vi.fn(), push: vi.fn(), notify: vi.fn(), history: vi.fn(),
  db: { $transaction: vi.fn(), $queryRaw: vi.fn(), stockRequest: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() }, stockRequestEvent: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() }, user: { findFirst: vi.fn() } },
}));
vi.mock('../db.js', () => ({ prisma: db }));
vi.mock('./inventory-custody.service.js', () => ({ custodianIds: pool }));
vi.mock('./push.service.js', () => ({ sendPushToUser: push }));
vi.mock('./client-change-delivery.service.js', () => ({ clientEventDeliveryUpdate: () => ({ deliveredAt: new Date() }) }));
vi.mock('./stock-requests.service.js', () => ({ eligible: vi.fn(async () => true), event: notify, routingNotice: notify, history, transaction: (work: any) => work(db) }));
import { processStockRequestEvents } from './stock-request-delivery.service.js';

let request: any;
let event: any;
beforeEach(() => {
  vi.clearAllMocks();
  request = { id: 'r1', tenantId: 't1', purpose: 'sample', status: 'approved', fulfilmentStatus: 'waiting_for_stock', createdById: 'rep', requestedForUserId: 'rep', receiverId: 'rep', currentApproverId: null, route: ['manager', 'final'], updatedAt: new Date(), resolutionReason: null };
  event = { id: 'event1', requestId: 'r1', tenantId: 't1', userId: 'store', actionable: true, eventKey: 'r1:2:awaiting_action', title: 'Stock request', body: 'SR1', attempts: 0 };
  db.$transaction.mockImplementation(async cb => cb(db));
  db.$queryRaw.mockResolvedValue([{ locked: true }]);
  db.stockRequest.findMany.mockResolvedValue([]);
  db.stockRequest.findUnique.mockImplementation(async () => request);
  db.stockRequest.update.mockImplementation(async ({ data }) => { request = { ...request, ...data }; return request; });
  db.stockRequestEvent.findMany.mockImplementation(async () => [event]);
  db.stockRequestEvent.findUnique.mockImplementation(async () => event);
  db.user.findFirst.mockResolvedValue({ role: 'mr' });
  pool.mockResolvedValue(['store']);
  push.mockResolvedValue({});
});
describe('warehouse delivery membership and recovery', () => {
  it('delivers actionable fulfilment alerts to a current MR-role store member', async () => {
    await processStockRequestEvents();
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ userId: 'store', eventId: 'event1', route: '/stock-requests?view=fulfilment&purpose=sample&request=r1' }));
  });
  it('suppresses delivery after the member leaves the department', async () => {
    pool.mockResolvedValue([]);
    await processStockRequestEvents();
    expect(push).not.toHaveBeenCalled();
    expect(db.stockRequestEvent.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ lastError: 'Action superseded' }) }));
  });
  it('does not replay an already delivered event', async () => {
    event.deliveredAt = new Date();
    await processStockRequestEvents();
    expect(push).not.toHaveBeenCalled();
  });
  it('does not deliver pending approval alerts to store members without an assignment', async () => {
    request.status = 'pending'; request.currentApproverId = 'final';
    await processStockRequestEvents();
    expect(push).not.toHaveBeenCalled();
  });
  it('delivers product setup only while setup is still needed', async () => {
    request.status = 'pending'; request.stage = 'central'; request.currentApproverId = 'final'; request.lines = [{ productId: null }];
    event.eventKey = 'r1:2:product_setup_required';
    await processStockRequestEvents();
    expect(push).toHaveBeenCalledTimes(1);
    request.lines = [{ productId: 'p1' }];
    await processStockRequestEvents();
    expect(push).toHaveBeenCalledTimes(1);
  });
  it('raises one missing-store incident and announces recovery', async () => {
    db.stockRequest.findMany.mockResolvedValue([{ id: 'r1' }]);
    db.stockRequestEvent.findMany.mockResolvedValue([]);
    pool.mockResolvedValue([]);
    await processStockRequestEvents();
    await processStockRequestEvents();
    expect(history).toHaveBeenCalledTimes(1);
    expect(request.resolutionReason).toContain('Fulfilment unavailable');
    pool.mockResolvedValue(['new-store']);
    await processStockRequestEvents();
    expect(request.resolutionReason).toBeNull();
    expect(notify).toHaveBeenCalledWith(db, expect.anything(), 'fulfilment_available', ['new-store', 'rep', 'rep']);
  });
});
