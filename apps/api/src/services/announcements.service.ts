import { randomUUID } from 'node:crypto';
import type { Announcement, Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import type { AuthContext } from '../lib/access-control.js';
import { deleteFile } from '../lib/storage.js';
export type NoticeDb = Prisma.TransactionClient;
export const noticeAdmin = (u: Pick<AuthContext, 'role'>) => ['admin', 'super_admin'].includes(u.role);
export function noticeError(statusCode: number, message: string): never { throw Object.assign(new Error(message), { statusCode }); }
export function noticeAudience(role: string): Array<'all' | 'managers' | 'mrs'> {
    return role === 'mr' ? ['all', 'mrs'] : role === 'manager' ? ['all', 'managers'] : ['all', 'managers', 'mrs'];
}
export function noticeScope(u: AuthContext): Prisma.AnnouncementWhereInput {
    return { tenantId: u.tenantId, ...(!noticeAdmin(u) ? { isPublished: true, audience: { in: noticeAudience(u.role) } } : {}) };
}
export const noticeCurrent = (now = new Date()): Prisma.AnnouncementWhereInput => ({ isPublished: true, archivedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });
export function noticeArchived(p: Pick<Announcement, 'expiresAt' | 'archivedAt'>, now = new Date()) { return !!p.archivedAt || !!p.expiresAt && p.expiresAt <= now; }
export function noticeExpiry(value: string | null | undefined) {
    if (!value)
        return null;
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
        noticeError(400, 'Choose a valid expiry date.');
    return new Date(new Date(`${value}T00:00:00+05:30`).getTime() + 86400000);
}
export async function accessibleNotice(db: NoticeDb, u: AuthContext, id: string, lock = false) {
    if (lock)
        await db.$queryRaw `SELECT id FROM "Announcement" WHERE id = ${id} AND "tenantId" = ${u.tenantId} FOR UPDATE`;
    const p = await db.announcement.findFirst({ where: { AND: [noticeScope(u), { id }] } });
    if (!p)
        noticeError(404, 'This company update is no longer available.');
    return p;
}
export async function noticeReadIds(db: NoticeDb, u: AuthContext) {
    const rows = await db.announcementRead.findMany({ where: { tenantId: u.tenantId, userId: u.sub }, include: { announcement: { select: { publicationRevision: true } } } });
    return rows.filter(r => r.revision >= r.announcement.publicationRevision).map(r => r.announcementId);
}
export async function noticeUnread(db: NoticeDb, u: AuthContext) {
    return db.announcement.count({ where: { AND: [noticeScope(u), noticeCurrent(), { id: { notIn: await noticeReadIds(db, u) } }] } });
}
export async function noticeView(db: NoticeDb, u: AuthContext, p: Announcement) {
    const [attachments, read, likes, liked, comments] = await Promise.all([
        db.announcementAttachment.findMany({ where: { tenantId: u.tenantId, announcementId: p.id }, orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { id: true, filename: true, contentType: true, kind: true, size: true, position: true } }),
        db.announcementRead.findUnique({ where: { announcementId_userId: { announcementId: p.id, userId: u.sub } } }),
        db.announcementLike.count({ where: { announcementId: p.id } }),
        db.announcementLike.findUnique({ where: { announcementId_userId: { announcementId: p.id, userId: u.sub } } }),
        db.announcementComment.count({ where: { announcementId: p.id, deletedAt: null } }),
    ]);
    const archived = noticeArchived(p);
    return { ...p, attachments, archived, unread: p.isPublished && !archived && (read?.revision ?? 0) < p.publicationRevision,
        likeCount: likes, liked: !!liked, commentCount: comments,
        expiresOn: p.expiresAt ? new Date(p.expiresAt.getTime() - 1 + 19800000).toISOString().slice(0, 10) : null,
        capabilities: { manage: noticeAdmin(u), like: p.isPublished && !archived, comment: p.isPublished && !archived && p.commentsEnabled } };
}
export async function markNoticeRead(db: NoticeDb, u: AuthContext, p: Announcement, revision: number) {
    if (revision > p.publicationRevision)
        noticeError(409, 'This update changed. Refresh before marking it read.');
    const old = await db.announcementRead.findUnique({ where: { announcementId_userId: { announcementId: p.id, userId: u.sub } } });
    await db.announcementRead.upsert({ where: { announcementId_userId: { announcementId: p.id, userId: u.sub } },
        create: { tenantId: u.tenantId, announcementId: p.id, userId: u.sub, revision }, update: { revision: Math.max(old?.revision ?? 0, revision), readAt: new Date() } });
    const pubs = await db.announcementPublication.findMany({ where: { announcementId: p.id, revision: { lte: revision } }, select: { id: true } });
    await db.notification.updateMany({ where: { tenantId: u.tenantId, userId: u.sub, sourceType: 'announcement', sourceEntityId: { in: pubs.map(x => x.id) }, readAt: null }, data: { readAt: new Date() } });
}
export async function attachNoticeFiles(db: NoticeDb, u: AuthContext, postId: string, ids: string[]) {
    if (ids.length > 5 || new Set(ids).size !== ids.length)
        noticeError(400, 'Choose up to five different attachments.');
    for (const id of [...ids].sort())
        await db.$queryRaw `SELECT id FROM "AnnouncementAttachment" WHERE id = ${id} AND "tenantId" = ${u.tenantId} FOR UPDATE`;
    const rows = await db.announcementAttachment.findMany({ where: { id: { in: ids }, tenantId: u.tenantId, OR: [{ announcementId: postId }, { announcementId: null, uploadedBy: u.sub, createdAt: { gt: new Date(Date.now() - 86400000) } }] } });
    if (rows.length !== ids.length || rows.filter(x => x.kind === 'video').length > 1)
        noticeError(400, 'Attachments are unavailable, or more than one video was selected.');
    await db.announcementAttachment.updateMany({ where: { announcementId: postId, id: { notIn: ids }, tenantId: u.tenantId }, data: { announcementId: null, createdAt: new Date() } });
    for (const [position, id] of ids.entries())
        await db.announcementAttachment.update({ where: { id }, data: { announcementId: postId, position } });
}
export async function publishNotice(db: NoticeDb, u: AuthContext, p: Announcement, mutationId: string) {
    if (p.expiresAt && p.expiresAt <= new Date())
        noticeError(400, 'Choose a current or future expiry date before publishing.');
    const published = await db.announcement.update({ where: { id: p.id }, data: { isPublished: true, archivedAt: null, publishedAt: new Date(), publicationRevision: { increment: 1 }, version: { increment: 1 } } });
    await db.announcementPublication.create({ data: { tenantId: u.tenantId, announcementId: p.id, revision: published.publicationRevision, actorId: u.sub, mutationId, audience: published.audience, title: published.title, body: published.body.slice(0, 240) } });
    await markNoticeRead(db, u, published, published.publicationRevision);
    return published;
}
/** Revalidated both by fan-out and immediately before push. */
export async function announcementPushEligible(tenantId: string, publicationId: string, userId: string) {
    const [pub, user] = await Promise.all([
        prisma.announcementPublication.findFirst({ where: { id: publicationId, tenantId }, include: { announcement: true } }),
        prisma.user.findFirst({ where: { id: userId, tenantId, accountStatus: 'ACTIVE' }, select: { role: true } }),
    ]);
    return !!pub && !!user && pub.announcement.isPublished && !noticeArchived(pub.announcement)
        && pub.revision === pub.announcement.publicationRevision && noticeAudience(user.role).includes(pub.audience)
        && noticeAudience(user.role).includes(pub.announcement.audience);
}
export async function processAnnouncementPublications() {
    const pending = await prisma.announcementPublication.findMany({ where: { completedAt: null }, orderBy: { createdAt: 'asc' }, take: 20 });
    for (const row of pending)
        await prisma.$transaction(async (db) => {
            await db.$queryRaw `SELECT id FROM "Announcement" WHERE id = ${row.announcementId} FOR UPDATE`;
            await db.$queryRaw `SELECT id FROM "AnnouncementPublication" WHERE id = ${row.id} FOR UPDATE`;
            const pub = await db.announcementPublication.findUnique({ where: { id: row.id }, include: { announcement: true } });
            if (!pub || pub.completedAt)
                return;
            const p = pub.announcement;
            if (!p.isPublished || noticeArchived(p) || p.publicationRevision !== pub.revision) {
                await db.announcementPublication.update({ where: { id: pub.id }, data: { completedAt: new Date() } });
                return;
            }
            const audienceRoles = (a: string) => a === 'mrs' ? ['mr', 'admin', 'super_admin'] : a === 'managers' ? ['manager', 'admin', 'super_admin'] : ['mr', 'manager', 'admin', 'super_admin'];
            const roles = audienceRoles(pub.audience).filter(r => audienceRoles(p.audience).includes(r));
            const users = await db.user.findMany({ where: { tenantId: pub.tenantId, accountStatus: 'ACTIVE', role: { in: roles as Array<'mr' | 'manager' | 'admin' | 'super_admin'> }, createdAt: { lte: pub.createdAt }, id: { ...(pub.cursor ? { gt: pub.cursor } : {}), not: pub.actorId } }, orderBy: { id: 'asc' }, take: 200, select: { id: true } });
            const reads = await db.announcementRead.findMany({ where: { announcementId: p.id, userId: { in: users.map(u => u.id) }, revision: { gte: pub.revision } } });
            const readUsers = new Set(reads.map(r => r.userId));
            if (users.length)
                await db.notification.createMany({ data: users.map(u => ({ id: randomUUID(), tenantId: pub.tenantId, userId: u.id, type: 'announcement', category: 'general', title: pub.title, body: pub.body,
                        deepLink: `/notices?post=${p.id}`, sourceType: 'announcement', sourceEntityId: pub.id, dedupeKey: `announcement:${p.id}:${pub.revision}:${u.id}`,
                        readAt: readUsers.has(u.id) ? new Date() : null, pushRequired: !readUsers.has(u.id), pushStatus: readUsers.has(u.id) ? 'not_required' : 'pending' })), skipDuplicates: true });
            await db.announcementPublication.update({ where: { id: pub.id }, data: { cursor: users.at(-1)?.id ?? pub.cursor, ...(users.length < 200 ? { completedAt: new Date() } : {}) } });
        });
    const abandoned = await prisma.announcementAttachment.findMany({ where: { announcementId: null, createdAt: { lt: new Date(Date.now() - 86400000) } }, take: 50 });
    for (const file of abandoned) {
        await deleteFile(file.storageKey);
        await prisma.announcementAttachment.deleteMany({ where: { id: file.id, announcementId: null } });
    }
}
