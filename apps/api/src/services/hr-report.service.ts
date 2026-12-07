// HR escalation PDF service.
// Constraints (verbatim from spec):
//   - NEVER include selfie photos — integrity data only.
//   - Use neutral vocabulary ("flagged", "unusual pattern", "under review").
//   - Send via nodemailer to hrEmail configured in tenant.settings.hr.email.
//   - Store generated PDF in var/hr-reports/{tenantId}/{caseId}.pdf (local fallback).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import nodemailer from 'nodemailer';
import { prisma } from '../db.js';
import { enqueueAudit } from '../queues.js';
import { hrFromAddress } from "../lib/mail-from.js";
import { sendFiltered } from '../lib/mail-transport.js';

const STORE_ROOT = process.env.HR_REPORT_DIR ?? path.resolve(process.cwd(), 'var', 'hr-reports');

function reasonLabel(reason: string): string {
  switch (reason) {
    case 'HIGH_INTEGRITY_SCORE':
      return 'Unusual visit pattern flagged by automated review';
    case 'REPEATED_MEDIUM_SCORES':
      return 'Multiple flagged visits within a 7-day window';
    case 'MOCK_LOCATION_SUSPECTED':
      return 'Location data inconsistency';
    case 'LOCATION_VARIANCE_HIGH':
      return 'High location variance across visits';
    case 'WEEKLY_PATTERN_FLAGGED':
      return 'Weekly pattern under review';
    case 'MANUAL_ADMIN':
      return 'Flagged by administrator';
    default:
      return 'Under review';
  }
}

async function buildPdf(opts: {
  caseId: string;
  tenantName: string;
  rep: { id: string; name: string; email: string };
  reviewer: { id: string; name: string } | null;
  resolution: string;
  unlockReason: string;
  strikes: Array<{ reason: string; fraudScore: number | null; issuedAt: Date }>;
  recentScores: Array<{ score: number; createdAt: Date }>;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).text('Account Integrity Review - HR Escalation', { align: 'left' });
    doc.moveDown(0.5);
    doc.fontSize(10).fillColor('#555').text(`Case ID: ${opts.caseId}`);
    doc.text(`Tenant: ${opts.tenantName}`);
    doc.text(`Generated: ${new Date().toISOString()}`);
    doc.moveDown();

    doc.fillColor('#000').fontSize(13).text('Subject');
    doc.fontSize(10).text(`${opts.rep.name} (${opts.rep.email})`);
    doc.moveDown();

    doc.fontSize(13).text('Decision');
    doc.fontSize(10).text(`Resolution: ${opts.resolution}`);
    if (opts.reviewer) doc.text(`Reviewer: ${opts.reviewer.name}`);
    doc.text('Reviewer reason:');
    doc.text(opts.unlockReason, { indent: 12 });
    doc.moveDown();

    doc.fontSize(13).text('Active flags at lock time');
    opts.strikes.forEach((s, i) => {
      doc.fontSize(10).text(
        `${i + 1}. ${reasonLabel(s.reason)} - score ${s.fraudScore ?? '-'} - ${s.issuedAt.toISOString().split('T')[0]}`,
      );
    });
    doc.moveDown();

    doc.fontSize(13).text('Recent visit integrity scores (last 30)');
    opts.recentScores.forEach((r) => {
      doc.fontSize(10).text(`${r.createdAt.toISOString().split('T')[0]} - ${r.score}`);
    });
    doc.moveDown();

    doc.fontSize(9).fillColor('#777').text(
      'This document summarises automated integrity signals and the manager review. ' +
        'It does not include any biometric or photographic data. All decisions remain subject to HR review.',
      { align: 'justify' },
    );
    doc.end();
  });
}

async function getTransport(): Promise<nodemailer.Transporter | null> {
  if (!process.env.SMTP_HOST) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? '587'),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? '' }
      : undefined,
  });
}

export class HrReportService {
  static async generateAndDeliver(tenantId: string, caseId: string): Promise<string | null> {
    const c = await prisma.unlockRequest.findUnique({
      where: { tenantId_caseId: { tenantId, caseId } },
      include: {
        rep: { select: { id: true, name: true, email: true } },
        reviewer: { select: { id: true, name: true } },
      },
    });
    if (!c) return null;
    const [tenant, strikes, recent] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: c.tenantId } }),
      c.strikeIds.length
        ? prisma.strike.findMany({ where: { id: { in: c.strikeIds } } })
        : Promise.resolve([]),
      prisma.visitIntegrity.findMany({
        where: { tenantId: c.tenantId, visit: { repId: c.repId } },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: { fraudScore: true, createdAt: true },
      }),
    ]);

    const pdf = await buildPdf({
      caseId,
      tenantName: tenant?.name ?? c.tenantId,
      rep: c.rep,
      reviewer: c.reviewer ?? null,
      resolution: c.resolution ?? 'UNREVIEWED',
      unlockReason: c.unlockReason ?? '',
      strikes: strikes.map((s) => ({
        reason: s.reason,
        fraudScore: s.fraudScore,
        issuedAt: s.issuedAt,
      })),
      recentScores: recent.map((r) => ({ score: r.fraudScore, createdAt: r.createdAt })),
    });

    const dir = path.join(STORE_ROOT, c.tenantId);
    await fs.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, `${caseId}.pdf`);
    await fs.writeFile(filePath, pdf);

    const hrEmail =
      (tenant?.settings as { hr?: { email?: string } } | null)?.hr?.email?.trim() || process.env.HR_DEFAULT_EMAIL?.trim();
    if (hrEmail) {
      const tx = await getTransport();
      if (tx) {
        await sendFiltered(tx, {
          from: hrFromAddress(),
          to: hrEmail,
          subject: `[Neusaat Avenza] Integrity review escalation - ${caseId}`,
          text:
            `An account integrity review for ${c.rep.name} (${c.rep.email}) has been escalated.\n` +
            `Resolution: ${c.resolution}\n` +
            `See attached PDF for full details.`,
          attachments: [{ filename: `${caseId}.pdf`, content: pdf }],
        });
      }
    }

    await prisma.unlockRequest.update({
      where: { id: c.id },
      data: { pdfKey: filePath, hrNotifiedAt: new Date() },
    });

    await enqueueAudit({
      tenantId: c.tenantId,
      userId: c.reviewedBy ?? undefined,
      action: 'HR_REPORT_GENERATED',
      entityType: 'UnlockRequest',
      entityId: c.id,
      diff: { caseId, filePath, emailed: Boolean(hrEmail) },
    });
    return filePath;
  }
}
