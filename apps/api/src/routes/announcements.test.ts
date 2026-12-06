import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db } = vi.hoisted(() => ({ db: {
        $queryRaw: vi.fn(), $transaction: vi.fn(),
        announcement: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
        announcementRead: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
        announcementLike: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
        announcementComment: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn() },
        announcementAttachment: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
        announcementPublication: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
        notification: { updateMany: vi.fn(), createMany: vi.fn() }, user: { findFirst: vi.fn(), findMany: vi.fn() },
    } }));
vi.mock('../db.js', () => ({ prisma: db }));
vi.mock('../lib/storage.js', () => ({ deleteFile: vi.fn(), uploadFile: vi.fn(), getObjectStream: vi.fn() }));
vi.mock('./mobile.js', () => ({ endpointModules: { announcements: 'dashboard' } }));
vi.mock('./rbac.js', () => ({
    permissionForUser: vi.fn().mockResolvedValue('read'),
    accessAtLeast: (granted: string, required: string) => ['none', 'read', 'write', 'full'].indexOf(granted) >= ['none', 'read', 'write', 'full'].indexOf(required),
}));
import { rbacGuard } from '../middleware/rbac.middleware.js';
import { announcementRoutes } from './announcements.js';
import { validateNoticeFile } from './announcement-media.js';
import { markNoticeRead, noticeAdmin, noticeArchived, noticeExpiry, noticeScope, processAnnouncementPublications } from '../services/announcements.service.js';
import { warehousePathAllowed } from '../middleware/warehouse.middleware.js';
import { getObjectStream } from '../lib/storage.js';
const user = { tenantId: 'tenant-a', sub: 'reader', role: 'mr' as const };
const post = { id: 'post-a', tenantId: 'tenant-a', createdBy: 'admin', authorName: 'Admin', title: 'Company update', body: 'Details', audience: 'all', category: 'news', pinned: false, isPublished: true, commentsEnabled: true, publicationRevision: 2, version: 3, expiresAt: null, archivedAt: null, createdAt: new Date(), updatedAt: new Date(), publishedAt: new Date() };
beforeEach(() => {
    vi.clearAllMocks();
    db.$transaction.mockImplementation(fn => fn(db));
    db.announcement.findFirst.mockResolvedValue(post);
    db.announcement.findMany.mockResolvedValue([post]);
    db.announcement.count.mockResolvedValue(1);
    db.announcementRead.findMany.mockResolvedValue([]);
    db.announcementRead.findUnique.mockResolvedValue(null);
    db.announcementLike.findUnique.mockResolvedValue(null);
    db.announcementLike.findMany.mockResolvedValue([]);
    db.announcementLike.count.mockResolvedValue(0);
    db.announcementComment.count.mockResolvedValue(0);
    db.announcementComment.findMany.mockResolvedValue([]);
    db.announcementComment.findUnique.mockResolvedValue(null);
    db.announcementAttachment.findMany.mockResolvedValue([]);
    db.announcementPublication.findMany.mockResolvedValue([]);
    db.announcementPublication.findUnique.mockResolvedValue(null);
    db.announcement.update.mockResolvedValue({ ...post, version: 4, publicationRevision: 3 });
    db.user.findFirst.mockResolvedValue({ name: 'Reader', role: 'mr' });
});
async function app(role = 'mr', withRbac = false) {
    const a = Fastify();
    a.decorateRequest('jwtVerify', async function (this: any) { this.user = { ...user, role }; });
    if (withRbac) a.addHook('preHandler', rbacGuard);
    a.decorate('authenticate', async (req: any) => { req.user = { ...user, role }; });
    a.decorate('requireRole', (roles: string[]) => async (req: any, reply: any) => { req.user = { ...user, role }; if (!roles.includes(role))
        return reply.code(403).send({ error: 'forbidden' }); });
    await a.register(announcementRoutes, { prefix: withRbac ? '/api/v1/announcements' : '/announcements' });
    return a;
}
describe('Company Updates policy', () => {
    it('expires after the complete selected IST day', () => { expect(noticeExpiry('2026-09-26')?.toISOString()).toBe('2026-09-26T18:30:00.000Z'); expect(noticeArchived({ ...post, expiresAt: noticeExpiry('2026-09-26') }, new Date('2026-09-26T18:29:59Z'))).toBe(false); expect(noticeArchived({ ...post, expiresAt: noticeExpiry('2026-09-26') }, new Date('2026-09-26T18:30:00Z'))).toBe(true); });
    it.each(['2026-02-30', '2026-13-01', 'tomorrow'])('rejects invalid expiry %s', v => expect(() => noticeExpiry(v)).toThrow());
    it('never grants managers authoring or draft access', () => { expect(noticeAdmin({ ...user, role: 'manager' })).toBe(false); expect(noticeScope({ ...user, role: 'manager' })).toEqual({ tenantId: 'tenant-a', isPublished: true, audience: { in: ['all', 'managers'] } }); });
    it('warehouse accounts can participate but not publish', () => { expect(warehousePathAllowed('/announcements/feed', 'GET')).toBe(true); expect(warehousePathAllowed('/announcements/p/like', 'PUT')).toBe(true); expect(warehousePathAllowed('/announcements/p/comments', 'POST')).toBe(true); expect(warehousePathAllowed('/announcements/p/publish', 'POST')).toBe(false); });
    it('old revision reads never consume a new publication', async () => { await markNoticeRead(db as never, user, post as never, 1); expect(db.announcementRead.upsert.mock.calls[0]![0].create.revision).toBe(1); expect(db.announcementPublication.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { announcementId: 'post-a', revision: { lte: 1 } } })); });
    it('a delayed read cannot lower the stored revision', async () => { db.announcementRead.findUnique.mockResolvedValue({ revision: 2 }); await markNoticeRead(db as never, user, post as never, 1); expect(db.announcementRead.upsert.mock.calls[0]![0].update.revision).toBe(2); });
    it('rejects fabricated future read revisions', async () => { await expect(markNoticeRead(db as never, user, post as never, 9)).rejects.toThrow(); expect(db.announcementRead.upsert).not.toHaveBeenCalled(); });
    it('validates signatures and size instead of trusting filenames', () => { expect(() => validateNoticeFile('poster.png', Buffer.from('not an image'))).toThrow(); expect(validateNoticeFile('file.pdf', Buffer.from('%PDF-1.7 test')).kind).toBe('document'); const big = Buffer.alloc(10 * 1024 * 1024 + 1); big.set([255, 216, 255]); expect(() => validateNoticeFile('huge.jpg', big)).toThrow('10 MB'); });
});
describe('Company Updates endpoints', () => {
    it('returns a filtered total and requests only one bounded page', async () => {
        const a = await app();
        const response = await a.inject('/announcements/feed?limit=10');
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ total: 1, nextCursor: null });
        expect(db.announcement.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 11 }));
        await a.close();
    });
    it('participation exemptions never bypass route authentication', async () => {
        const a = Fastify();
        a.decorateRequest('jwtVerify', async () => { throw new Error('No token'); });
        a.decorate('authenticate', async (_req: any, reply: any) => reply.code(401).send({ error: 'unauthorized' }));
        a.decorate('requireRole', () => a.authenticate);
        a.addHook('preHandler', rbacGuard);
        await a.register(announcementRoutes, { prefix: '/api/v1/announcements' });
        for (const [method, suffix] of [['PATCH', 'read-all'], ['PATCH', 'p/read'], ['PUT', 'p/like'], ['POST', 'p/comments']] as const) {
            expect((await a.inject({ method, url: `/api/v1/announcements/${suffix}`, payload: {} })).statusCode).toBe(401);
        }
        expect(db.announcementRead.upsert).not.toHaveBeenCalled();
        expect(db.announcementLike.upsert).not.toHaveBeenCalled();
        expect(db.announcementComment.create).not.toHaveBeenCalled();
        await a.close();
    });
    it.each(['mr', 'manager'])('%s can participate with Dashboard read access through the global RBAC guard', async role => {
        const a = await app(role, true);
        const base = '/api/v1/announcements';
        expect((await a.inject({ method: 'PATCH', url: `${base}/post-a/read`, payload: { revision: 2 } })).statusCode).toBe(200);
        expect((await a.inject({ method: 'PATCH', url: `${base}/read-all` })).statusCode).toBe(200);
        expect((await a.inject({ method: 'PUT', url: `${base}/post-a/like` })).statusCode).toBe(200);
        expect((await a.inject({ method: 'DELETE', url: `${base}/post-a/like` })).statusCode).toBe(200);
        db.announcementComment.create.mockResolvedValue({ id: 'c1', userId: 'reader', body: 'Thanks' });
        expect((await a.inject({ method: 'POST', url: `${base}/post-a/comments`, payload: { body: 'Thanks', mutationId: 'comment-rbac-1' } })).statusCode).toBe(200);
        db.announcementComment.findFirst.mockResolvedValue({ id: 'c1', userId: 'reader' });
        db.announcementComment.update.mockResolvedValue({ id: 'c1', userId: 'reader', body: 'Updated' });
        expect((await a.inject({ method: 'PATCH', url: `${base}/post-a/comments/c1`, payload: { body: 'Updated' } })).statusCode).toBe(200);
        expect((await a.inject({ method: 'DELETE', url: `${base}/post-a/comments/c1` })).statusCode).toBe(200);
        db.announcementComment.findFirst.mockResolvedValue({ id: 'c2', userId: 'someone-else' });
        expect((await a.inject({ method: 'DELETE', url: `${base}/post-a/comments/c2` })).statusCode).toBe(403);
        for (const url of [base, `${base}/post-a/publish`, `${base}/attachments/upload`]) {
            expect((await a.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(403);
        }
        db.announcement.findFirst.mockResolvedValue(null);
        expect((await a.inject({ method: 'PUT', url: `${base}/foreign/like` })).statusCode).toBe(404);
        await a.close();
    });
    it('private media tickets are purpose-bound, range-capable and recheck visibility', async () => {
        db.announcementAttachment.findFirst.mockResolvedValue({ id: 'file1', tenantId: 'tenant-a', announcementId: 'post-a', filename: 'video.mp4', contentType: 'video/mp4', storageKey: 'announcements/tenant-a/private' });
        vi.mocked(getObjectStream).mockResolvedValue({ body: Buffer.from('abc'), contentLength: 3, contentRange: 'bytes 0-2/9' } as never);
        const a = await app();
        const ticketResponse = await a.inject('/announcements/attachments/file1/ticket');
        expect(ticketResponse.statusCode).toBe(200);
        const path = ticketResponse.json().path as string;
        // Two parts, not the three-part JWT format accepted by API authentication.
        expect(new URL(path, 'https://example.test').searchParams.get('ticket')!.split('.')).toHaveLength(2);
        const media = await a.inject({ url: path, headers: { range: 'bytes=0-2' } });
        expect(media.statusCode).toBe(206);
        expect(media.headers['content-range']).toBe('bytes 0-2/9');
        expect(getObjectStream).toHaveBeenCalledWith('announcements/tenant-a/private', 'bytes=0-2');
        db.announcement.findFirst.mockResolvedValue(null);
        expect((await a.inject(path)).statusCode).toBe(404);
        expect((await a.inject(path.replace('/file1/file', '/file2/file'))).statusCode).toBe(401);
        await a.close();
    });
    it.each(['mr', 'manager'])('%s cannot create or edit', async (role) => { const a = await app(role); expect((await a.inject({ method: 'POST', url: '/announcements', payload: { title: 'x', body: 'y' } })).statusCode).toBe(403); expect((await a.inject({ method: 'PATCH', url: '/announcements/post-a', payload: { title: 'x' } })).statusCode).toBe(403); await a.close(); });
    it('admin corrections do not publish or reorder', async () => { const a = await app('admin'); expect((await a.inject({ method: 'PATCH', url: '/announcements/post-a', payload: { title: 'Typo corrected', expectedVersion: 3 } })).statusCode).toBe(200); const data = db.announcement.update.mock.calls[0]![0].data; expect(data.publishedAt).toBeUndefined(); expect(data.publicationRevision).toBeUndefined(); expect(db.announcementPublication.create).not.toHaveBeenCalled(); await a.close(); });
    it('rejects stale admin edits', async () => { const a = await app('admin'); expect((await a.inject({ method: 'PATCH', url: '/announcements/post-a', payload: { title: 'x', expectedVersion: 2 } })).statusCode).toBe(409); expect(db.announcement.update).not.toHaveBeenCalled(); await a.close(); });
    it('publishes transactionally and marks the author revision read', async () => { const a = await app('admin'); expect((await a.inject({ method: 'POST', url: '/announcements/post-a/publish', payload: { expectedVersion: 3, mutationId: 'publication-1' } })).statusCode).toBe(200); expect(db.announcementPublication.create).toHaveBeenCalledWith({ data: expect.objectContaining({ revision: 3, mutationId: 'publication-1', actorId: 'reader' }) }); expect(db.announcementRead.upsert).toHaveBeenCalled(); await a.close(); });
    it('publish retry does not increment or broadcast again', async () => { db.announcementPublication.findUnique.mockResolvedValue({ announcementId: 'post-a' }); const a = await app('admin'); expect((await a.inject({ method: 'POST', url: '/announcements/post-a/publish', payload: { expectedVersion: 1, mutationId: 'publication-1' } })).statusCode).toBe(200); expect(db.announcement.update).not.toHaveBeenCalled(); await a.close(); });
    it('draft and cross-tenant cursor/detail access is denied', async () => { const a = await app(); expect((await a.inject('/announcements/feed?filter=drafts')).statusCode).toBe(403); db.announcement.findFirst.mockResolvedValue(null); expect((await a.inject('/announcements/feed?cursor=foreign')).statusCode).toBe(400); expect((await a.inject('/announcements/foreign')).statusCode).toBe(404); await a.close(); });
    it('mark all read uses the entire server snapshot', async () => { db.announcement.findMany.mockResolvedValue([post, { ...post, id: 'post-b' }]); const a = await app(); expect((await a.inject({ method: 'PATCH', url: '/announcements/read-all' })).statusCode).toBe(200); expect(db.announcementRead.upsert).toHaveBeenCalledTimes(2); await a.close(); });
    it('like is idempotent and archived posts reject participation', async () => { const a = await app(); expect((await a.inject({ method: 'PUT', url: '/announcements/post-a/like' })).statusCode).toBe(200); expect(db.announcementLike.upsert).toHaveBeenCalled(); db.announcement.findFirst.mockResolvedValue({ ...post, archivedAt: new Date() }); expect((await a.inject({ method: 'PUT', url: '/announcements/post-a/like' })).statusCode).toBe(409); await a.close(); });
    it('lists only the visible post likers using bounded cursor pages', async () => {
        const likedAt = new Date('2026-09-26T10:00:00Z');
        db.announcementLike.findMany.mockResolvedValue([{ id: 'like-1', createdAt: likedAt, user: { name: 'Anita Rao', role: 'mr', designation: 'Medical Representative' } }]);
        db.announcementLike.count.mockResolvedValue(1);
        const a = await app();
        const response = await a.inject('/announcements/post-a/likes?limit=20');
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ rows: [{ id: 'like-1', name: 'Anita Rao', role: 'mr', designation: 'Medical Representative', likedAt: likedAt.toISOString() }], nextCursor: null, total: 1 });
        expect(db.announcementLike.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'tenant-a', announcementId: 'post-a' }, take: 21 }));
        await a.close();
    });
    it('comments validate and deduplicate retries', async () => { const a = await app(); expect((await a.inject({ method: 'POST', url: '/announcements/post-a/comments', payload: { body: '   ', mutationId: 'comment-1' } })).statusCode).toBe(400); db.announcementComment.findUnique.mockResolvedValue({ id: 'c1', announcementId: 'post-a', body: 'Thanks' }); expect((await a.inject({ method: 'POST', url: '/announcements/post-a/comments', payload: { body: 'Thanks', mutationId: 'comment-1' } })).statusCode).toBe(200); expect(db.announcementComment.create).not.toHaveBeenCalled(); await a.close(); });
    it('comment ownership is enforced', async () => { db.announcementComment.findFirst.mockResolvedValue({ id: 'c1', userId: 'other' }); const a = await app('manager'); expect((await a.inject({ method: 'PATCH', url: '/announcements/post-a/comments/c1', payload: { body: 'Changed' } })).statusCode).toBe(403); expect(db.announcementComment.update).not.toHaveBeenCalled(); await a.close(); });
    it('fan-out deduplicates and excludes future joiners', async () => { const pub = { id: 'pub1', announcementId: 'post-a', tenantId: 'tenant-a', revision: 2, actorId: 'admin', audience: 'all', title: 'Update', body: 'News', createdAt: new Date(), announcement: post }; db.announcementPublication.findMany.mockResolvedValue([pub]); db.announcementPublication.findUnique.mockResolvedValue(pub); db.user.findMany.mockResolvedValue([{ id: 'reader' }]); await processAnnouncementPublications(); expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ createdAt: { lte: pub.createdAt }, id: { not: 'admin' }, accountStatus: 'ACTIVE' }) })); expect(db.notification.createMany).toHaveBeenCalledWith({ skipDuplicates: true, data: [expect.objectContaining({ dedupeKey: 'announcement:post-a:2:reader', deepLink: '/notices?post=post-a', pushRequired: true })] }); });
    it('expired publications stop without broadcasting', async () => { const pub = { id: 'pub1', announcementId: 'post-a', announcement: { ...post, expiresAt: new Date(0) }, revision: 2 }; db.announcementPublication.findMany.mockResolvedValue([pub]); db.announcementPublication.findUnique.mockResolvedValue(pub); await processAnnouncementPublications(); expect(db.notification.createMany).not.toHaveBeenCalled(); expect(db.announcementPublication.update).toHaveBeenCalledWith(expect.objectContaining({ data: { completedAt: expect.any(Date) } })); });
});
