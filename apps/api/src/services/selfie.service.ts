import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { Prisma } from "@prisma/client";

import { prisma } from "../db.js";

/**
 * Phase 6 — Selfie verifier service.
 *
 * Hard rules:
 *  - Selfie images are encrypted at rest (AES-256-GCM).
 *  - Auto-deleted after 90 days (purgeExpired).
 *  - Private encryption key MUST be supplied via env SELFIE_ENCRYPTION_KEY
 *    (64 hex chars). In dev a deterministic dev key is derived from JWT_SECRET
 *    to avoid blocking local development.
 *  - faceHash stored on the row is a SHA-256 fingerprint of the embedding,
 *    NOT a recoverable image.
 *
 * NOTE: This implementation uses local disk storage. Production deployments
 * should swap `writeBlob/readBlob/deleteBlob` for an S3/MinIO client.
 */

const SELFIE_DIR = process.env.SELFIE_STORAGE_DIR ?? "var/selfies";
const RETENTION_DAYS = 90;

function getKey(): Buffer {
  const hex = process.env.SELFIE_ENCRYPTION_KEY;
  if (hex && /^[0-9a-fA-F]{64}$/.test(hex)) {
    return Buffer.from(hex, "hex");
  }
  // Dev fallback — never used in production (warned at startup).
  const seed = process.env.JWT_SECRET ?? "dev-only-selfie-key";
  return createHash("sha256").update("selfie:" + seed).digest();
}

export interface EncryptedBlob {
  iv: string; // base64
  tag: string; // base64
  data: string; // base64 (ciphertext)
}

function encrypt(plain: Buffer): EncryptedBlob {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: enc.toString("base64"),
  };
}

function decrypt(blob: EncryptedBlob): Buffer {
  const iv = Buffer.from(blob.iv, "base64");
  const tag = Buffer.from(blob.tag, "base64");
  const cipher = createDecipheriv("aes-256-gcm", getKey(), iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([
    cipher.update(Buffer.from(blob.data, "base64")),
    cipher.final(),
  ]);
}

async function writeBlob(tenantId: string, id: string, blob: EncryptedBlob): Promise<string> {
  const dir = path.join(SELFIE_DIR, tenantId);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  await writeFile(file, JSON.stringify(blob), { mode: 0o600 });
  return file;
}

async function deleteBlob(blobKey: string): Promise<void> {
  try {
    await unlink(blobKey);
  } catch {
    // already gone
  }
}

export const SelfieService = {
  async isEnabled(tenantId: string): Promise<boolean> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true },
    });
    const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
    return Boolean(settings.selfieVerificationEnabled);
  },

  async setEnabled(tenantId: string, enabled: boolean): Promise<void> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true },
    });
    const current = (tenant?.settings ?? {}) as Record<string, unknown>;
    current.selfieVerificationEnabled = enabled;
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { settings: current as Prisma.InputJsonValue },
    });
  },

  async submit(args: {
    tenantId: string;
    mrId: string;
    visitId?: string | null;
    imageBase64: string;
    livenessOk: boolean;
    embedding?: number[]; // optional small embedding for hashing
    clientId?: string;
    /** Where the capture happened, so the face can be tied to a place. */
    lat?: number | null;
    lng?: number | null;
    accuracy?: number | null;
    isMocked?: boolean;
    livenessAttemptId: string;
  }): Promise<{ id: string; verified: boolean }> {
    if (args.clientId) {
      const existing = await prisma.selfieVerification.findFirst({
        where: { id: args.clientId, tenantId: args.tenantId, mrId: args.mrId },
        select: { id: true, verified: true },
      });
      if (existing) return existing;
    }
    const image = Buffer.from(args.imageBase64, "base64");
    const blob = encrypt(image);

    const faceHash = args.embedding
      ? createHash("sha256")
          .update(args.embedding.map((n) => n.toFixed(4)).join(","))
          .digest("hex")
      : createHash("sha256").update(image).digest("hex");

    const capturedAt = new Date();
    const expiresAt = new Date(capturedAt.getTime() + RETENTION_DAYS * 86_400_000);

    const row = await prisma.selfieVerification.create({
      data: {
        ...(args.clientId ? { id: args.clientId } : {}),
        tenantId: args.tenantId,
        mrId: args.mrId,
        visitId: args.visitId ?? null,
        // A selfie captured on a mocked fix is not verified evidence. It is
        // still stored — the attempt itself is worth keeping — but it will not
        // satisfy the `verified: true` lookups that gate field-day start,
        // stop check-in and checkout.
        verified: args.livenessOk && args.isMocked !== true,
        livenessOk: args.livenessOk,
        faceHash,
        lat: args.lat ?? null,
        lng: args.lng ?? null,
        accuracy: args.accuracy ?? null,
        isMocked: args.isMocked ?? false,
        livenessAttemptId: args.livenessAttemptId,
        capturedAt,
        expiresAt,
        blobKey: null,
      },
    });

    const blobKey = await writeBlob(args.tenantId, row.id, blob);
    await prisma.selfieVerification.update({
      where: { id: row.id },
      data: { blobKey },
    });

    return { id: row.id, verified: args.livenessOk && args.isMocked !== true };
  },

  async read(id: string, tenantId: string): Promise<Buffer | null> {
    const row = await prisma.selfieVerification.findFirst({
      where: { id, tenantId },
    });
    if (!row?.blobKey) return null;
    try {
      const raw = await readFile(row.blobKey, "utf8");
      return decrypt(JSON.parse(raw) as EncryptedBlob);
    } catch {
      return null;
    }
  },

  /**
   * Purge selfies past their 90-day retention window.
   * Returns the number of records purged.
   */
  async purgeExpired(): Promise<number> {
    const now = new Date();
    const expired = await prisma.selfieVerification.findMany({
      where: { expiresAt: { lte: now } },
      select: { id: true, blobKey: true },
    });
    for (const row of expired) {
      if (row.blobKey) await deleteBlob(row.blobKey);
    }
    if (expired.length) {
      await prisma.selfieVerification.deleteMany({
        where: { id: { in: expired.map((r) => r.id) } },
      });
    }
    return expired.length;
  },
};
