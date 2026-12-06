import { randomUUID } from "node:crypto";
import { HrDocumentCategory, type HrDocument } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { deleteFile, getObjectStream, uploadFile } from "../../lib/storage.js";
import { HrError } from "./employees.service.js";
import { actsForCompany } from "./custom-roles.js";
import { dayText, tenantToday, toDate } from "./leave.service.js";

/**
 * Employee documents (HRMS "documents"), always on one person's record.
 *
 * HR (company admins, or a custom role with Employees write) adds documents for
 * anyone and verifies them. Everybody can add their own and see their own, and
 * may change or remove their own until HR has verified it. Managers do not see
 * their team's documents: they are personal.
 *
 * Differences from HRMS, which were bugs there: anybody could create a document
 * for any employee, and the file address came from the browser. Here the file
 * is uploaded through the API, its type is read from its first bytes, and it is
 * stored under a key nobody can choose.
 */

export const MAX_BYTES = 10 * 1024 * 1024;
export const ACCEPTED = "PDF, JPG, PNG or WebP";

/** The real type, from the file's first bytes. The name and the browser's claim are ignored. */
export function sniff(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length > 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD").refine((v) => {
  const d = toDate(v);
  return !Number.isNaN(d.getTime()) && dayText(d) === v;
}, "Not a valid date");
const optionalText = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable().optional();

export const DocumentFields = z.object({
  title: z.string().trim().min(2, "Give the document a title").max(300),
  category: z.nativeEnum(HrDocumentCategory).default("other"),
  description: optionalText(1000),
  expiresAt: z.union([day, z.literal("")]).transform((v) => v || null).nullable().optional(),
});
export const EditDocument = z
  .object({
    title: z.string().trim().min(2).max(300).optional(),
    category: z.nativeEnum(HrDocumentCategory).optional(),
    description: optionalText(1000),
    expiresAt: day.nullable().optional(),
    isVerified: z.boolean().optional(),
  })
  .strict();
export const ExpiringQuery = z.object({ days: z.coerce.number().int().min(0).max(365).default(30) });

const present = (d: HrDocument & { user?: { id: string; name: string } }) => ({
  id: d.id, userId: d.userId, ...(d.user ? { user: d.user } : {}), category: d.category, title: d.title, description: d.description,
  fileName: d.fileName, fileSize: d.fileSize, mimeType: d.mimeType, expiresAt: d.expiresAt && dayText(d.expiresAt),
  isVerified: d.isVerified, verifiedAt: d.verifiedAt, uploadedById: d.uploadedById, createdAt: d.createdAt,
});

type Mode = "hr" | "self";
const notFound = () => new HrError(404, "NOT_FOUND", "That document was not found.");

/** The document, if the actor may reach it this way. Anything else looks missing. */
async function reachable(actor: AuthContext, id: string, mode: Mode) {
  const doc = await prisma.hrDocument.findFirst({ where: { id, tenantId: actor.tenantId, ...(mode === "self" ? { userId: actor.sub } : {}) } });
  if (!doc) throw notFound();
  return doc;
}

export async function listDocuments(actor: AuthContext, userId: string, mode: Mode) {
  if (mode === "hr" && !(await prisma.user.findFirst({ where: { id: userId, tenantId: actor.tenantId }, select: { id: true } }))) throw notFound();
  const rows = await prisma.hrDocument.findMany({
    where: { tenantId: actor.tenantId, userId: mode === "self" ? actor.sub : userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return rows.map(present);
}

/** Documents that have expired or expire within `days`, across the company. */
export async function expiringDocuments(actor: AuthContext, days: number) {
  const today = await tenantToday(prisma, actor.tenantId);
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000);
  const rows = await prisma.hrDocument.findMany({
    where: { tenantId: actor.tenantId, expiresAt: { not: null, lte: until } },
    include: { user: { select: { id: true, name: true } } },
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    take: 500,
  });
  return { today, items: rows.map(present) };
}

export async function addDocument(actor: AuthContext, userId: string, mode: Mode, file: { buffer: Buffer; fileName: string }, fields: z.output<typeof DocumentFields>) {
  const { tenantId, sub } = actor;
  const owner = mode === "self" ? sub : userId;
  const person = await prisma.user.findFirst({ where: { id: owner, tenantId }, select: { id: true, employeeProfile: { select: { id: true } } } });
  if (!person) throw notFound();
  if (!person.employeeProfile) throw new HrError(404, "NO_EMPLOYEE_RECORD", "There is no employee record for this person yet.");
  if (!file.buffer.length) throw new HrError(400, "EMPTY_FILE", "The file is empty.", { field: "file" });
  if (file.buffer.length > MAX_BYTES) throw new HrError(400, "FILE_TOO_LARGE", "The file is larger than 10 MB.", { field: "file" });
  const type = sniff(file.buffer);
  if (!type) throw new HrError(400, "FILE_TYPE", `Upload a ${ACCEPTED} file.`, { field: "file" });

  const fileKey = `hr-documents/${tenantId}/${owner}/${randomUUID()}.${type.ext}`;
  await uploadFile({ key: fileKey, body: file.buffer, contentType: type.mime });
  try {
    const doc = await prisma.hrDocument.create({
      data: {
        tenantId, userId: owner, category: fields.category, title: fields.title, description: fields.description ?? null,
        expiresAt: fields.expiresAt ? toDate(fields.expiresAt) : null, fileKey, fileSize: file.buffer.length, mimeType: type.mime,
        fileName: file.fileName.replace(/[^\w.\- ()]+/g, "_").slice(0, 200) || `document.${type.ext}`, uploadedById: sub,
      },
    });
    return present(doc);
  } catch (e) {
    await deleteFile(fileKey).catch(() => {});
    throw e;
  }
}

export async function editDocument(actor: AuthContext, id: string, mode: Mode, input: z.infer<typeof EditDocument>) {
  const doc = await reachable(actor, id, mode);
  if (mode === "self") {
    if (input.isVerified !== undefined) throw new HrError(403, "OWN_DOCUMENT", "HR verifies documents. You cannot verify your own.");
    if (doc.isVerified) throw new HrError(409, "VERIFIED", "HR has verified this document, so it can no longer be changed. Ask HR.");
  }
  if (input.isVerified !== undefined && doc.userId === actor.sub) throw new HrError(403, "OWN_DOCUMENT", "Somebody else must verify your own documents.");
  const verifying = input.isVerified !== undefined && input.isVerified !== doc.isVerified;
  const saved = await prisma.hrDocument.update({
    where: { id },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt ? toDate(input.expiresAt) : null } : {}),
      ...(verifying ? { isVerified: input.isVerified!, verifiedById: input.isVerified ? actor.sub : null, verifiedAt: input.isVerified ? new Date() : null } : {}),
    },
  });
  return present(saved);
}

export async function removeDocument(actor: AuthContext, id: string, mode: Mode) {
  const doc = await reachable(actor, id, mode);
  if (mode === "self" && doc.isVerified) throw new HrError(409, "VERIFIED", "HR has verified this document, so only HR can remove it.");
  await prisma.hrDocument.delete({ where: { id } });
  await deleteFile(doc.fileKey).catch(() => {}); // the record is gone either way
  return { userId: doc.userId, title: doc.title };
}

export async function documentFile(actor: AuthContext, id: string, mode: Mode) {
  const doc = await reachable(actor, id, mode);
  try {
    return { doc, stream: await getObjectStream(doc.fileKey) };
  } catch {
    throw new HrError(404, "FILE_MISSING", "The file for this document could not be found.");
  }
}

/** HR work on another person's documents. Their own go through /hr-self like everybody else's. */
export const canManageDocuments = (actor: AuthContext, level: "read" | "write" | "full") => actsForCompany(actor, "hr_employees", level);
