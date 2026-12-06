import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';
import { sanitizeText } from '../lib/sanitize.js';
import { accessibleNotice, attachNoticeFiles, markNoticeRead, noticeAdmin, noticeArchived, noticeCurrent, noticeError, noticeExpiry, noticeReadIds, noticeScope, noticeUnread, noticeView, publishNotice, type NoticeDb } from '../services/announcements.service.js';
import { announcementMediaRoutes } from './announcement-media.js';
const text = (max: number) => z.string().transform(s => sanitizeText(s).trim()).pipe(z.string().min(1).max(max));
const Body = z.object({ title: text(160), body: text(8000), category: z.enum(['news', 'offer', 'announcement', 'circular']).optional(), audience: z.enum(['all', 'managers', 'mrs']).optional(), pinned: z.boolean().optional(), isPublished: z.boolean().optional(), commentsEnabled: z.boolean().optional(), expiresOn: z.string().nullable().optional(), archived: z.boolean().optional(), attachmentIds: z.array(z.string()).max(5).optional(), expectedVersion: z.number().int().positive().optional(), mutationId: z.string().min(8).max(150).optional() });
const Params = z.object({ id: z.string().min(1) });
async function cancelPush(db: NoticeDb, id: string) {
    const pubs = await db.announcementPublication.findMany({ where: { announcementId: id }, select: { id: true } });
    await db.notification.updateMany({ where: { sourceType: 'announcement', sourceEntityId: { in: pubs.map(p => p.id) }, pushStatus: { in: ['pending', 'retry'] } }, data: { pushStatus: 'cancelled' } });
}
export const announcementRoutes: FastifyPluginAsync = async (app) => {
    app.setErrorHandler((error, req, reply) => {
        if (error instanceof z.ZodError)
            return reply.code(400).send({ error: 'validation_error', message: error.issues.map(issue => `${issue.path.join('.') || 'Update'}: ${issue.message}`).join(' '), fields: error.flatten().fieldErrors });
        const status = (error as {
            statusCode?: number;
        }).statusCode ?? 500;
        if (status >= 500)
            req.log.error(error);
        return reply.code(status).send({ error: status === 409 ? 'version_conflict' : 'announcement_error', message: status >= 500 ? 'Could not save or load this update. Please retry.' : (error as Error).message });
    });
    const auth = { preHandler: app.authenticate };
    const admin = { preHandler: app.requireRole(['admin', 'super_admin']) };
    await app.register(announcementMediaRoutes);
    app.get('/', auth, req => prisma.announcement.findMany({ where: noticeScope(req.user), orderBy: [{ pinned: 'desc' }, { publishedAt: 'desc' }, { id: 'desc' }], take: 200 }));
    app.get('/feed', auth, async (req) => {
        const q = z.object({ filter: z.enum(['all', 'unread', 'pinned', 'archive', 'drafts']).default('all'), search: z.string().max(200).optional(), category: z.enum(['news', 'offer', 'announcement', 'circular']).optional(), cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query);
        if (q.filter === 'drafts' && !noticeAdmin(req.user))
            noticeError(403, 'Only administrators can view drafts.');
        const where = { AND: [noticeScope(req.user), q.filter === 'drafts' ? { isPublished: false } : q.filter === 'archive' ? { isPublished: true, OR: [{ archivedAt: { not: null } }, { expiresAt: { lte: new Date() } }] } : noticeCurrent(), ...(q.filter === 'pinned' ? [{ pinned: true }] : []), ...(q.filter === 'unread' ? [{ id: { notIn: await noticeReadIds(prisma, req.user) } }] : []), ...(q.search ? [{ OR: [{ title: { contains: q.search, mode: 'insensitive' as const } }, { body: { contains: q.search, mode: 'insensitive' as const } }] }] : []), ...(q.category ? [{ category: q.category }] : [])] };
        if (q.cursor && !await prisma.announcement.findFirst({ where: { AND: [where, { id: q.cursor }] } }))
            noticeError(400, 'Refresh the feed to continue.');
        const rows = await prisma.announcement.findMany({ where, orderBy: [...(q.filter === 'archive' ? [] : [{ pinned: 'desc' as const }]), { publishedAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
        return {
            rows: await Promise.all(rows.slice(0, q.limit).map(p => noticeView(prisma, req.user, p))),
            nextCursor: rows.length > q.limit ? rows[q.limit - 1]!.id : null,
            total: await prisma.announcement.count({ where }),
            unreadCount: await noticeUnread(prisma, req.user),
            canManage: noticeAdmin(req.user),
        };
    });
    app.patch('/read-all', auth, async (req) => {
        await prisma.$transaction(async (db) => {
            const posts = await db.announcement.findMany({ where: { AND: [noticeScope(req.user), noticeCurrent()] }, orderBy: { id: 'asc' } });
            for (const snapshot of posts) {
                const p = await accessibleNotice(db, req.user, snapshot.id, true);
                await markNoticeRead(db, req.user, p, snapshot.publicationRevision);
            }
        }, { timeout: 30000 });
        return { unreadCount: await noticeUnread(prisma, req.user) };
    });
    app.post('/', admin, async (req) => {
        const b = Body.parse(req.body);
        return prisma.$transaction(async (db) => {
            if (b.mutationId) {
                const prior = await db.announcementPublication.findUnique({ where: { tenantId_actorId_mutationId: { tenantId: req.user.tenantId, actorId: req.user.sub, mutationId: b.mutationId } } });
                if (prior)
                    return noticeView(db, req.user, await accessibleNotice(db, req.user, prior.announcementId));
            }
            const author = await db.user.findFirst({ where: { id: req.user.sub, tenantId: req.user.tenantId }, select: { name: true } });
            let p = await db.announcement.create({ data: { tenantId: req.user.tenantId, createdBy: req.user.sub, authorName: author?.name ?? 'Admin', title: b.title, body: b.body, category: b.category, audience: b.audience ?? 'all', pinned: b.pinned ?? false, isPublished: false, commentsEnabled: b.commentsEnabled ?? true, expiresAt: noticeExpiry(b.expiresOn) } });
            await attachNoticeFiles(db, req.user, p.id, b.attachmentIds ?? []);
            if (b.isPublished !== false)
                p = await publishNotice(db, req.user, p, b.mutationId ?? randomUUID());
            return noticeView(db, req.user, p);
        });
    });
    app.get('/:id', auth, async (req) => noticeView(prisma, req.user, await accessibleNotice(prisma, req.user, Params.parse(req.params).id)));
    app.patch('/:id', admin, async (req) => {
        const { id } = Params.parse(req.params);
        const b = Body.partial().parse(req.body);
        return prisma.$transaction(async (db) => {
            const old = await accessibleNotice(db, req.user, id, true);
            if (b.expectedVersion !== undefined && b.expectedVersion !== old.version)
                noticeError(409, 'This post changed. Reload before saving.');
            if (b.archived === false)
                noticeError(400, 'Use Publish update to republish an archived post.');
            let p = await db.announcement.update({ where: { id }, data: { title: b.title, body: b.body, category: b.category, audience: b.audience, pinned: b.pinned, commentsEnabled: b.commentsEnabled, ...(b.expiresOn !== undefined ? { expiresAt: noticeExpiry(b.expiresOn) } : {}), ...(b.archived ? { archivedAt: new Date(), pinned: false } : {}), ...(b.isPublished === false ? { isPublished: false } : {}), version: { increment: 1 } } });
            if (b.attachmentIds)
                await attachNoticeFiles(db, req.user, id, b.attachmentIds);
            if (b.isPublished === true && !old.isPublished)
                p = await publishNotice(db, req.user, p, b.mutationId ?? randomUUID());
            if (!p.isPublished || noticeArchived(p))
                await cancelPush(db, id);
            return noticeView(db, req.user, p);
        });
    });
    app.post('/:id/publish', admin, async (req) => {
        const { id } = Params.parse(req.params);
        const b = z.object({ expectedVersion: z.number().int().positive(), mutationId: z.string().min(8).max(150) }).parse(req.body);
        return prisma.$transaction(async (db) => {
            const p = await accessibleNotice(db, req.user, id, true);
            const prior = await db.announcementPublication.findUnique({ where: { tenantId_actorId_mutationId: { tenantId: req.user.tenantId, actorId: req.user.sub, mutationId: b.mutationId } } });
            if (prior) {
                if (prior.announcementId !== id)
                    noticeError(409, 'This retry belongs to another post.');
                return noticeView(db, req.user, p);
            }
            if (p.version !== b.expectedVersion)
                noticeError(409, 'This post changed. Reload before publishing.');
            return noticeView(db, req.user, await publishNotice(db, req.user, p, b.mutationId));
        });
    });
    app.delete('/:id', admin, async (req) => prisma.$transaction(async (db) => {
        const p = await accessibleNotice(db, req.user, Params.parse(req.params).id, true);
        await cancelPush(db, p.id);
        await db.announcementAttachment.updateMany({ where: { announcementId: p.id }, data: { announcementId: null, createdAt: new Date() } });
        await db.announcement.delete({ where: { id: p.id } });
        return { ok: true };
    }));
    app.patch('/:id/read', auth, async (req) => {
        const { revision } = z.object({ revision: z.number().int().nonnegative() }).parse(req.body);
        await prisma.$transaction(async (db) => { const p = await accessibleNotice(db, req.user, Params.parse(req.params).id, true); await markNoticeRead(db, req.user, p, revision); });
        return { unreadCount: await noticeUnread(prisma, req.user) };
    });
    for (const method of ['PUT', 'DELETE'] as const)
        app.route({ method, url: '/:id/like', ...auth, handler: async (req) => prisma.$transaction(async (db) => {
                const p = await accessibleNotice(db, req.user, Params.parse(req.params).id, true);
                if (!p.isPublished || noticeArchived(p))
                    noticeError(409, 'Archived posts cannot receive likes.');
                const key = { announcementId: p.id, userId: req.user.sub };
                if (method === 'PUT')
                    await db.announcementLike.upsert({ where: { announcementId_userId: key }, create: { ...key, tenantId: req.user.tenantId }, update: {} });
                else
                    await db.announcementLike.deleteMany({ where: key });
                return noticeView(db, req.user, p);
            }) });
    app.get('/:id/likes', auth, async (req) => {
        const p = await accessibleNotice(prisma, req.user, Params.parse(req.params).id);
        const q = z.object({ cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query);
        const where = { tenantId: req.user.tenantId, announcementId: p.id };
        if (q.cursor && !await prisma.announcementLike.findFirst({ where: { ...where, id: q.cursor } }))
            noticeError(400, 'Refresh the likes list to continue.');
        const rows = await prisma.announcementLike.findMany({
            where,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: q.limit + 1,
            ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
            select: { id: true, createdAt: true, user: { select: { name: true, role: true, designation: true } } },
        });
        return {
            rows: rows.slice(0, q.limit).map(like => ({ id: like.id, name: like.user.name, role: like.user.role, designation: like.user.designation, likedAt: like.createdAt })),
            nextCursor: rows.length > q.limit ? rows[q.limit - 1]!.id : null,
            total: await prisma.announcementLike.count({ where }),
        };
    });
    app.get('/:id/comments', auth, async (req) => {
        const p = await accessibleNotice(prisma, req.user, Params.parse(req.params).id);
        const q = z.object({ cursor: z.string().optional() }).parse(req.query);
        if (q.cursor && !await prisma.announcementComment.findFirst({ where: { id: q.cursor, announcementId: p.id, tenantId: req.user.tenantId } }))
            noticeError(400, 'Invalid comment cursor.');
        const rows = await prisma.announcementComment.findMany({ where: { announcementId: p.id, deletedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 21, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
        return { rows: rows.slice(0, 20).map(c => ({ ...c, canEdit: c.userId === req.user.sub && !noticeArchived(p) && p.commentsEnabled, canDelete: c.userId === req.user.sub || noticeAdmin(req.user) })), nextCursor: rows.length > 20 ? rows[19]!.id : null };
    });
    app.post('/:id/comments', { ...auth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
        const b = z.object({ body: text(1000), mutationId: z.string().min(8).max(150) }).parse(req.body);
        return prisma.$transaction(async (db) => {
            const p = await accessibleNotice(db, req.user, Params.parse(req.params).id, true);
            const old = await db.announcementComment.findUnique({ where: { tenantId_userId_mutationId: { tenantId: req.user.tenantId, userId: req.user.sub, mutationId: b.mutationId } } });
            if (old) {
                if (old.announcementId !== p.id || old.body !== b.body)
                    noticeError(409, 'This retry belongs to another comment.');
                return old;
            }
            if (!p.isPublished || noticeArchived(p) || !p.commentsEnabled)
                noticeError(409, 'Comments are closed for this update.');
            const u = await db.user.findFirst({ where: { id: req.user.sub, tenantId: req.user.tenantId }, select: { name: true } });
            const c = await db.announcementComment.create({ data: { tenantId: req.user.tenantId, announcementId: p.id, userId: req.user.sub, authorName: u?.name ?? 'Employee', ...b } });
            return { ...c, commentCount: await db.announcementComment.count({ where: { announcementId: p.id, deletedAt: null } }) };
        });
    });
    for (const method of ['PATCH', 'DELETE'] as const)
        app.route({ method, url: '/:id/comments/:commentId', ...auth, handler: async (req) => prisma.$transaction(async (db) => {
                const { id, commentId } = z.object({ id: z.string(), commentId: z.string() }).parse(req.params);
                const p = await accessibleNotice(db, req.user, id, true);
                const c = await db.announcementComment.findFirst({ where: { id: commentId, announcementId: id, tenantId: req.user.tenantId, deletedAt: null } });
                if (!c)
                    noticeError(404, 'Comment unavailable.');
                if (c.userId !== req.user.sub && !(method === 'DELETE' && noticeAdmin(req.user)))
                    noticeError(403, 'You cannot change this comment.');
                if (method === 'PATCH' && (noticeArchived(p) || !p.commentsEnabled))
                    noticeError(409, 'Comments are closed.');
                await db.announcementComment.update({ where: { id: commentId }, data: method === 'DELETE' ? { deletedAt: new Date(), deletedBy: req.user.sub } : { body: z.object({ body: text(1000) }).parse(req.body).body } });
                return { ok: true, commentCount: await db.announcementComment.count({ where: { announcementId: id, deletedAt: null } }) };
            }) });
};
