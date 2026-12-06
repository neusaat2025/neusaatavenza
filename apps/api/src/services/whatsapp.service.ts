// WhatsApp outbound (Meta WhatsApp Cloud API).
// Per-tenant creds live encrypted in tenant.settings.whatsapp.
// NEVER send PHI or doctor patient data via WhatsApp.
import axios from 'axios';
import crypto from 'crypto';
import { prisma } from '../db.js';

const ENC_KEY = process.env.WHATSAPP_ENC_KEY ?? process.env.ENCRYPTION_KEY ?? '';

function key(): Buffer {
  if (!ENC_KEY) throw new Error('WHATSAPP_ENC_KEY not configured');
  return crypto.createHash('sha256').update(ENC_KEY).digest();
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
}

export function decryptSecret(blob: string): string {
  const [ivB64, tagB64, encB64] = blob.split('.');
  if (!ivB64 || !tagB64 || !encB64) throw new Error('Invalid encrypted secret');
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const enc = Buffer.from(encB64, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

interface WaCreds {
  phoneNumberId: string;
  accessToken: string; // already decrypted
}

async function getCreds(tenantId: string): Promise<WaCreds | null> {
  const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } });
  const s = (t?.settings as any)?.whatsapp;
  if (!s?.phoneNumberId || !s?.accessTokenEncrypted) return null;
  return {
    phoneNumberId: s.phoneNumberId,
    accessToken: decryptSecret(s.accessTokenEncrypted),
  };
}

const PHI_PATTERNS = [/patient/i, /diagnos/i, /prescription/i, /medical record/i];

function assertNoPhi(text: string) {
  for (const p of PHI_PATTERNS) {
    if (p.test(text)) {
      throw new Error('WhatsApp message blocked: contains potential PHI/patient data');
    }
  }
}

export class WhatsAppService {
  static async sendText(opts: { tenantId: string; to: string; body: string }) {
    assertNoPhi(opts.body);
    const creds = await getCreds(opts.tenantId);
    if (!creds) throw new Error('WhatsApp not configured for tenant');
    const url = `https://graph.facebook.com/v20.0/${creds.phoneNumberId}/messages`;
    const resp = await axios.post(
      url,
      {
        messaging_product: 'whatsapp',
        to: opts.to,
        type: 'text',
        text: { body: opts.body },
      },
      {
        headers: { Authorization: `Bearer ${creds.accessToken}` },
        timeout: 10000,
      },
    );
    return resp.data;
  }
}
