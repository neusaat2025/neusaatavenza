// Doctor self-service portal (read-only, no financial data).
// Magic-link issued by admin/manager generates a hashed token stored in
// DoctorPortalToken. Token is exchanged for a short-lived JWT scoped to the doctor.
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import crypto from 'crypto';
import { prisma } from '../db.js';

const TOKEN_TTL_HOURS = 24;
const PORTAL_JWT_TTL = '8h';

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

interface PortalClaims {
  sub: string; // doctorId
  tenantId: string;
  scope: 'doctor-portal';
}

export const doctorPortalRoutes: FastifyPluginAsync = async (app) => {
  // Admin/manager: issue a magic link for a doctor.
  app.post(
    '/magic-link',
    { preHandler: app.requireRole(['admin', 'manager', 'super_admin']) },
    async (req, reply) => {
      const Body = z.object({ doctorId: z.string() });
      const parsed = Body.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid' });
      const { tenantId } = req.user;
      const doctor = await prisma.doctor.findFirst({
        where: { id: parsed.data.doctorId, tenantId },
        select: { id: true },
      });
      if (!doctor) return reply.code(404).send({ error: 'doctor not found' });
      const raw = crypto.randomBytes(24).toString('base64url');
      const expiresAt = new Date(Date.now() + TOKEN_TTL_HOURS * 3600 * 1000);
      await prisma.doctorPortalToken.create({
        data: { tenantId, doctorId: doctor.id, tokenHash: hashToken(raw), expiresAt },
      });
      return { token: raw, expiresAt };
    },
  );

  // Doctor: exchange magic-link token for a portal JWT.
  app.post('/exchange', async (req, reply) => {
    const Body = z.object({ token: z.string().min(8) });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid' });
    const row = await prisma.doctorPortalToken.findUnique({
      where: { tokenHash: hashToken(parsed.data.token) },
    });
    if (!row || row.usedAt || row.expiresAt < new Date()) {
      return reply.code(401).send({ error: 'invalid or expired' });
    }
    await prisma.doctorPortalToken.update({
      where: { id: row.id },
      data: { usedAt: new Date() },
    });
    const jwtToken = app.jwt.sign(
      { sub: row.doctorId, tenantId: row.tenantId, role: 'mr', typ: 'doctor-portal' },
      { expiresIn: PORTAL_JWT_TTL },
    );
    return { jwt: jwtToken, doctorId: row.doctorId };
  });

  // Portal-only auth: parse Bearer JWT, typ must be doctor-portal.
  const portalAuth = async (req: any, reply: any) => {
    const auth = (req.headers.authorization ?? '') as string;
    if (!auth.startsWith('Bearer ')) return reply.code(401).send({ error: 'missing token' });
    try {
      const decoded = app.jwt.verify<{ sub: string; tenantId: string; typ?: string }>(auth.slice(7));
      if (decoded.typ !== 'doctor-portal') {
        return reply.code(401).send({ error: 'invalid scope' });
      }
      req.portal = { sub: decoded.sub, tenantId: decoded.tenantId, scope: 'doctor-portal' };
    } catch {
      return reply.code(401).send({ error: 'invalid token' });
    }
  };

  // Doctor: read own profile (NO financial data).
  app.get('/me', { preHandler: portalAuth }, async (req: any) => {
    const { sub, tenantId } = req.portal as PortalClaims;
    return prisma.doctor.findFirst({
      where: { id: sub, tenantId },
      select: {
        id: true,
        name: true,
        specialty: true,
        hospital: true,
        city: true,
        tier: true,
      },
    });
  });

  // Doctor: see scheduled visits with reps (no expense/financial fields).
  app.get('/visits', { preHandler: portalAuth }, async (req: any) => {
    const { sub, tenantId } = req.portal as PortalClaims;
    return prisma.visit.findMany({
      where: { tenantId, doctorId: sub },
      orderBy: { scheduledAt: 'desc' },
      take: 50,
      select: {
        id: true,
        scheduledAt: true,
        completedAt: true,
        status: true,
        rep: { select: { name: true } },
      },
    });
  });
};
