import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), update: vi.fn(), audit: vi.fn() }));
vi.mock('../db.js', () => {
  const db = { tenant: mocks, $queryRaw: vi.fn(), $executeRaw: vi.fn() };
  return { prisma: { ...db, $transaction: (fn: any) => fn(db) } };
});
vi.mock('../queues.js', () => ({ enqueueAudit: mocks.audit, notificationsQueue: {}, reportsQueue: {} }));
vi.mock('./integrations.js', () => ({ deactivateHrmsEmployee: vi.fn() }));
import { adminRoutes } from './admin.js';
let settings: Record<string, any>;
async function appFor(role = 'admin') {
  const app = Fastify();
  app.decorate('requireRole', (roles: string[]) => async (req: any, reply: any) => {
    req.user = { tenantId: 'tenant-one', sub: 'admin-one', role };
    if (!roles.includes(role)) return reply.code(403).send({ error: 'Forbidden' });
  });
  app.decorate('authenticate', async () => {});
  await app.register(adminRoutes, { prefix: '/admin' }); return app;
}
beforeEach(() => {
  vi.clearAllMocks(); settings = { branding: { title: 'Brand' }, orderDocument: { logoDataUrl: 'stored-logo' }, other: { enabled: true } };
  mocks.findUnique.mockImplementation(async () => ({ name: 'Company', settings }));
  mocks.update.mockImplementation(async (args: any) => { settings = args.data.settings; return { name: 'Company', settings }; });
});
describe('admin order document settings', () => {
  it('saves tenant-scoped fields without replacing the logo or unrelated settings', async () => {
    const app = await appFor();
    const res = await app.inject({ method: 'PUT', url: '/admin/order-document', payload: { companyName: 'Legal Company', address: 'Clinic Road', gstin: '29aabcu9603r1zm', cin: 'u12345tn2020ptc123456', logoDataUrl: 'https://attacker.invalid' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().header).toMatchObject({ companyName: 'Legal Company', gstin: '29AABCU9603R1ZM', logoDataUrl: 'stored-logo' });
    expect(settings.other).toEqual({ enabled: true }); expect(settings.branding.title).toBe('Brand');
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'tenant-one' } }));
    expect(mocks.audit).toHaveBeenCalled(); await app.close();
  });
  it('rejects malformed tax identifiers without writing', async () => {
    const app = await appFor();
    expect((await app.inject({ method: 'PUT', url: '/admin/order-document', payload: { gstin: 'invalid' } })).statusCode).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled(); await app.close();
  });
  it('does not grant reps document-configuration authority', async () => {
    const app = await appFor('mr');
    expect((await app.inject('/admin/order-document')).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/admin/order-document', payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: '/admin/order-document/logo' })).statusCode).toBe(403);
    expect(mocks.findUnique).not.toHaveBeenCalled(); await app.close();
  });
});
