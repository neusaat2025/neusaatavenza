import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Encryption for identity and bank numbers (Aadhaar, PAN, account number).
 *
 * AES-256-GCM with a random nonce. The tenant, user and field are bound in as
 * associated data, so a value copied to another person, field or organisation
 * fails to decrypt instead of being shown as theirs.
 *
 * The key is HR_DATA_ENCRYPTION_KEY (64 hex characters). Losing it makes the
 * stored numbers unreadable, so back it up separately from the database.
 */
export class PiiKeyMissingError extends Error {
  readonly statusCode = 503;
  readonly code = "HR_ENCRYPTION_NOT_CONFIGURED";
  constructor() {
    super("Identity and bank numbers cannot be saved or viewed until HR data encryption is configured on the server.");
    this.name = "PiiKeyMissingError";
  }
}

export interface PiiContext {
  tenantId: string;
  userId: string;
  field: "aadhaar" | "pan" | "bankAccount";
}

function key(): Buffer {
  const hex = process.env.HR_DATA_ENCRYPTION_KEY;
  if (hex && /^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, "hex");
  // Never fall back in production: a guessable key is worse than refusing.
  if (process.env.NODE_ENV === "production") throw new PiiKeyMissingError();
  return createHash("sha256").update("dev-only-hr-data-key").digest();
}

const aad = (c: PiiContext) => Buffer.from(JSON.stringify([c.tenantId, c.userId, c.field]));

export function encryptPii(plain: string, context: PiiContext): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(aad(context));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function decryptPii(stored: string, context: PiiContext): string {
  const [version, iv, tag, data] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("Unrecognised encrypted value");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"), { authTagLength: 16 });
  decipher.setAAD(aad(context));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}
