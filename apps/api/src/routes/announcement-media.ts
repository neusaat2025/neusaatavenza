import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../db.js';
import type { AuthContext } from '../lib/access-control.js';
import { uploadFile, deleteFile, getObjectStream } from '../lib/storage.js';
import { jwtSecretConfig } from '../plugins/jwt-keys.js';
import { accessibleNotice, noticeAdmin, noticeError } from '../services/announcements.service.js';
export function validateNoticeFile(filename: string, bytes: Buffer) {
    const ext = filename.split('.').at(-1)?.toLowerCase() ?? '';
    const formats: Record<string, [
        string,
        string,
        number,
        boolean
    ]> = {
        jpg: ['image/jpeg', 'image', 10, bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))],
        jpeg: ['image/jpeg', 'image', 10, bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))],
        png: ['image/png', 'image', 10, bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))],
        webp: ['image/webp', 'image', 10, bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'],
        mp4: ['video/mp4', 'video', 100, bytes.toString('ascii', 4, 8) === 'ftyp'],
        pdf: ['application/pdf', 'document', 25, bytes.toString('ascii', 0, 5) === '%PDF-'],
        ppt: ['application/vnd.ms-powerpoint', 'document', 25, bytes.subarray(0, 8).equals(Buffer.from([208, 207, 17, 224, 161, 177, 26, 225]))],
        pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'document', 25, bytes.toString('ascii', 0, 2) === 'PK' && bytes.includes(Buffer.from('ppt/presentation.xml'))],
    };
    const f = formats[ext];
    if (!f || !f[3] || !bytes.length)
        noticeError(400, 'Choose a valid JPEG, PNG, WebP, MP4, PDF or PowerPoint file.');
    if (bytes.length > f[2] * 1024 * 1024)
        noticeError(400, `This file exceeds the ${f[2]} MB limit.`);
    return { ext, contentType: f[0], kind: f[1] };
}
async function fileAccess(u: AuthContext, id: string) {
    const f = await prisma.announcementAttachment.findFirst({ where: { id, tenantId: u.tenantId } });
    if (!f)
        noticeError(404, 'Attachment unavailable.');
    if (f.announcementId)
        await accessibleNotice(prisma, u, f.announcementId);
    else if (!noticeAdmin(u) || f.uploadedBy !== u.sub)
        noticeError(404, 'Attachment unavailable.');
    return f;
}
export const announcementMediaRoutes: FastifyPluginAsync = async (app) => {
    // Purpose-bound opaque tickets are deliberately NOT JWT access tokens.
    const ticketSignature = (payload: string) => { const key = jwtSecretConfig(); return createHmac('sha256', typeof key === 'string' ? key : key.private).update(`company-update-media:${payload}`).digest(); };
    app.post('/attachments/upload', { preHandler: app.requireRole(['admin', 'super_admin']) }, async (req) => {
        const part = await req.file({ limits: { fileSize: 100 * 1024 * 1024, files: 1 } });
        if (!part)
            noticeError(400, 'Choose a file.');
        const bytes = await part.toBuffer();
        if (part.file.truncated)
            noticeError(400, 'File is too large.');
        const format = validateNoticeFile(part.filename, bytes);
        const storageKey = `announcements/${req.user.tenantId}/${randomUUID()}.${format.ext}`;
        await uploadFile({ key: storageKey, body: bytes, contentType: format.contentType });
        try {
            return await prisma.announcementAttachment.create({ data: { tenantId: req.user.tenantId, uploadedBy: req.user.sub, filename: part.filename.replace(/[\r\n\\/]/g, '_').slice(0, 240), contentType: format.contentType, kind: format.kind, size: bytes.length, storageKey }, select: { id: true, filename: true, contentType: true, kind: true, size: true } });
        }
        catch (e) {
            await deleteFile(storageKey);
            throw e;
        }
    });
    app.get('/attachments/:id/ticket', { preHandler: app.authenticate }, async (req) => {
        const { id } = req.params as {
            id: string;
        };
        await fileAccess(req.user, id);
        const payload = Buffer.from(JSON.stringify({ sub: req.user.sub, tenantId: req.user.tenantId, asset: id, exp: Date.now() + 300000 })).toString('base64url');
        const token = `${payload}.${ticketSignature(payload).toString('base64url')}`;
        return { path: `/announcements/attachments/${id}/file?ticket=${encodeURIComponent(token)}`, expiresIn: 300 };
    });
    app.get('/attachments/:id/file', async (req, reply) => {
        const { id } = req.params as {
            id: string;
        };
        const q = req.query as {
            ticket?: string;
            download?: string;
        };
        let u: AuthContext;
        if (q.ticket) {
            const [payload, sig, ...rest] = q.ticket.split('.');
            if (!payload || !sig || rest.length)
                noticeError(401, 'Invalid media ticket.');
            const supplied = Buffer.from(sig, 'base64url');
            const expected = ticketSignature(payload);
            if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
                noticeError(401, 'Invalid media ticket.');
            const c = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
                sub: string;
                tenantId: string;
                asset: string;
                exp: number;
            };
            if (c.asset !== id || !Number.isFinite(c.exp) || c.exp < Date.now())
                noticeError(401, 'Media ticket expired. Reopen the attachment.');
            const user = await prisma.user.findFirst({ where: { id: c.sub, tenantId: c.tenantId, accountStatus: 'ACTIVE' } });
            if (!user)
                noticeError(401, 'Sign in to open this file.');
            u = { ...c, role: user.role };
        }
        else {
            await req.jwtVerify();
            u = req.user;
        }
        const f = await fileAccess(u, id);
        const range = req.headers.range;
        if (range && !/^bytes=\d*-\d*$/.test(range))
            noticeError(416, 'Invalid byte range.');
        const obj = await getObjectStream(f.storageKey, range);
        reply.header('Content-Type', f.contentType).header('Cache-Control', 'private, no-store').header('Accept-Ranges', 'bytes').header('X-Content-Type-Options', 'nosniff');
        reply.header('Content-Disposition', `${q.download === '1' || f.filename.match(/\.pptx?$/i) ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
        if (obj.contentLength !== undefined)
            reply.header('Content-Length', obj.contentLength);
        if (obj.contentRange)
            reply.code(206).header('Content-Range', obj.contentRange);
        return reply.send(obj.body);
    });
};
