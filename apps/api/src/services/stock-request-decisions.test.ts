import { beforeEach, describe, expect, it, vi } from "vitest";
const { db, access, pool } = vi.hoisted(() => ({
  access: vi.fn(), pool: vi.fn(),
  db: { $transaction: vi.fn(), user: { findFirst: vi.fn(), findMany: vi.fn() }, tenant: { findUnique: vi.fn() }, hrmsIntegration: { findUnique: vi.fn() },
    stockRequest: { findFirst: vi.fn(), update: vi.fn() }, stockRequestMutation: { findUnique: vi.fn(), create: vi.fn() },
    stockRequestMovement: { findMany: vi.fn(), create: vi.fn() }, approvalStep: { create: vi.fn() },
    stockRequestEvent: { upsert: vi.fn() }, alert: { upsert: vi.fn() }, notification: { upsert: vi.fn() },
    product: { create: vi.fn(), findFirst: vi.fn() } },
}));
vi.mock('../db.js', () => ({ prisma: db }));
vi.mock('../routes/rbac.js', () => ({ permissionForUser: access, permissionFor: vi.fn(async () => 'none'), accessAtLeast: (a: string) => a !== 'none' }));
vi.mock('../lib/access-control.js', () => ({ writableTerritoryIds: vi.fn(async () => []), visibleRepIds: vi.fn(async () => []) }));
vi.mock('./inventory-custody.service.js', () => ({ custodianIds: pool, isCustodian: vi.fn(async () => false) }));
import { act, actionSchema } from './stock-requests.service.js';

const reviewer = { tenantId: 't1', sub: 'reviewer', role: 'mr' as const };
let request: any;
beforeEach(() => {
  vi.clearAllMocks();
  request = { id: 'r1', tenantId: 't1', reference: 'SR-1', createdById: 'creator', requestedForUserId: 'rep', receiverId: 'rep', status: 'pending', stage: 'central', currentApproverId: 'reviewer', version: 1, revision: 1, fulfilmentStatus: 'not_started', resolutionReason: null,
    lines: [{ lineId: 'l1', productId: 'p1', name: 'Sample', unit: 'unit', requested: 10, approved: 0, cancelled: 0 }], route: ['manager', 'reviewer'] };
  access.mockResolvedValue('write'); pool.mockResolvedValue(['store-a', 'store-b']);
  db.$transaction.mockImplementation(async cb => cb(db));
  db.user.findFirst.mockResolvedValue({ id: 'reviewer', role: 'mr', accountStatus: 'ACTIVE', departmentId: null });
  db.user.findMany.mockResolvedValue([]);
  db.tenant.findUnique.mockResolvedValue({ settings: { timezone: 'Asia/Kolkata' } });
  db.hrmsIntegration.findUnique.mockResolvedValue({ custodyDepartmentIds: ['store'] });
  db.stockRequest.findFirst.mockImplementation(async () => request);
  db.stockRequest.update.mockImplementation(async ({ data }) => { request = { ...request, ...data, version: request.version + 1 }; return request; });
  db.stockRequestMutation.findUnique.mockResolvedValue(null);
  db.stockRequestMovement.findMany.mockResolvedValue([]);
  db.stockRequestEvent.upsert.mockImplementation(async ({ create }) => create);
  db.alert.upsert.mockImplementation(async ({ create }) => create);
  db.notification.upsert.mockImplementation(async ({ create }) => create);
});
const input = (extra = {}) => actionSchema.parse({ version: 1, mutationId: 'mutation-12345', comment: 'Reviewed request', ...extra });

describe('transactional assigned stock authority', () => {
  it('lets a limited-role named final approver decide without inventory authority', async () => {
    await act(reviewer, 'r1', 'approve', input());
    expect(request.status).toBe('approved');
    expect(request.lines[0].approved).toBe(10);
    expect(db.approvalStep.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorId: 'reviewer', action: 'approve' }) }));
    const recipients = db.stockRequestEvent.upsert.mock.calls.map(([args]) => args.create.userId);
    expect(recipients).toEqual(expect.arrayContaining(['store-a', 'store-b', 'creator', 'rep']));
  });
  it('accepts a two-character approval comment but rejects one character', async () => {
    await expect(act(reviewer, 'r1', 'approve', input({ comment: 'O' })))
      .rejects.toMatchObject({ statusCode: 400 });
    await act(reviewer, 'r1', 'approve', input({ comment: 'OK' }));
    expect(request.status).toBe('approved');
  });
  it('holds fulfilment when no active store members exist', async () => {
    pool.mockResolvedValue([]);
    await act(reviewer, 'r1', 'approve', input());
    expect(request.status).toBe('approved');
    expect(request.resolutionReason).toContain('Fulfilment unavailable');
    expect(request.fulfilmentStatus).toBe('waiting_for_stock');
  });
  it.each(['creator', 'rep'])('blocks self approval for %s even when assigned', async sub => {
    request.currentApproverId = sub;
    await expect(act({ ...reviewer, sub }, 'r1', 'approve', input())).rejects.toMatchObject({ statusCode: 403 });
    expect(db.stockRequest.update).not.toHaveBeenCalled();
  });
  it('does not let a store member approve someone else’s assignment', async () => {
    db.user.findFirst.mockResolvedValue({ role: 'mr', departmentId: 'store', accountStatus: 'ACTIVE' });
    await expect(act({ ...reviewer, sub: 'store-a' }, 'r1', 'approve', input())).rejects.toMatchObject({ statusCode: 403 });
  });
  it('allows any current store member to record a supply update and audits the actual employee', async () => {
    request.status = 'approved'; request.currentApproverId = null;
    request.lines[0].approved = 10;
    db.user.findFirst.mockResolvedValue({ role: 'mr', departmentId: 'store', accountStatus: 'ACTIVE' });
    await act({ ...reviewer, sub: 'store-b' }, 'r1', 'wait', input({ expectedAt: '2099-01-01' }));
    expect(db.approvalStep.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ actorId: 'store-b' }) }));
  });
  it('rechecks department membership before a stock action despite cached module access', async () => {
    request.status = 'approved'; request.fulfilmentOwnerId = 'reviewer';
    access.mockResolvedValue('full');
    await expect(act(reviewer, 'r1', 'wait', input())).rejects.toMatchObject({ statusCode: 403 });
  });
  it('prevents excessive approval quantities', async () => {
    await expect(act(reviewer, 'r1', 'approve', input({ quantities: [{ lineId: 'l1', quantity: 11 }] }))).rejects.toMatchObject({ statusCode: 400 });
    expect(db.stockRequest.update).not.toHaveBeenCalled();
  });
  it('refuses a stale second decision', async () => {
    await act(reviewer, 'r1', 'approve', input());
    await expect(act(reviewer, 'r1', 'reject', input({ mutationId: 'another-123' }))).rejects.toMatchObject({ statusCode: 409 });
    expect(db.stockRequest.update).toHaveBeenCalledTimes(1);
  });
  it('returns the previous receipt for identical retries without repeating decisions or events', async () => {
    const result = await act(reviewer, 'r1', 'approve', input());
    db.stockRequestMutation.findUnique.mockResolvedValue(db.stockRequestMutation.create.mock.calls[0]![0].data);
    expect(await act(reviewer, 'r1', 'approve', input())).toEqual(result);
    expect(db.stockRequest.update).toHaveBeenCalledTimes(1);
  });
  it('upserts workflow, compatibility and canonical notifications so delivery retries cannot fail submission', async () => {
    await act(reviewer, 'r1', 'approve', input());
    expect(db.stockRequestEvent.upsert).toHaveBeenCalled();
    expect(db.alert.upsert).toHaveBeenCalled();
    expect(db.notification.upsert).toHaveBeenCalled();
    expect(db.stockRequestEvent.upsert.mock.calls.every(([args]) =>
      args.where.tenantId_eventKey_userId.userId === args.create.userId)).toBe(true);
  });
  it('does not let final-approver assignment create Product Master entries', async () => {
    request.lines[0].productId = null;
    await expect(act(reviewer, 'r1', 'resolve_product', input({ lineId: 'l1', createProduct: true }))).rejects.toMatchObject({ statusCode: 403 });
    expect(db.product.create).not.toHaveBeenCalled();
  });
  it.each(['allocate', 'warehouse_receive'])('prevents store %s beyond approved quantities', async action => {
    request.status = 'approved'; request.purpose = 'sample'; request.currentApproverId = null;
    request.lines[0].approved = 5;
    db.user.findFirst.mockResolvedValue({ role: 'mr', departmentId: 'store', accountStatus: 'ACTIVE' });
    await expect(act({ ...reviewer, sub: 'store-a' }, 'r1', action, input({ productId: 'p1', quantity: 6 }))).rejects.toMatchObject({ statusCode: 400 });
    expect(db.stockRequestMovement.create).not.toHaveBeenCalled();
  });
  it('does not permit fulfilment before final approval', async () => {
    db.user.findFirst.mockResolvedValue({ role: 'mr', departmentId: 'store', accountStatus: 'ACTIVE' });
    await expect(act({ ...reviewer, sub: 'store-a' }, 'r1', 'allocate', input({ productId: 'p1', quantity: 1 }))).rejects.toMatchObject({ statusCode: 403 });
    expect(db.stockRequestMovement.create).not.toHaveBeenCalled();
  });
  it('permits linking an existing tenant product without Product Master edit access', async () => {
    request.lines[0].productId = null;
    db.product.findFirst.mockResolvedValue({ id: 'p1', name: 'Sample', packSize: 1 });
    await act(reviewer, 'r1', 'resolve_product', input({ lineId: 'l1', existingProductId: 'p1' }));
    expect(db.product.findFirst).toHaveBeenCalledWith({ where: { tenantId: 't1', id: 'p1' } });
    expect(request.lines[0].productId).toBe('p1');
  });
});
