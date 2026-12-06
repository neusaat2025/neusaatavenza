/**
 * Employee documents.
 *
 *   /hr-employees/:id/documents, /hr-employees/documents/...   HR: module hr_employees plus company-wide HR
 *   /hr-self/documents/...                                     the signed-in person's own: module hr_self
 *
 * Registered as separate plugins on the same prefixes as `hr.ts`.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { FILE_CSP } from "./files.js";
import {
  ACCEPTED, DocumentFields, EditDocument, ExpiringQuery, MAX_BYTES,
  addDocument, documentFile, editDocument, expiringDocuments, listDocuments, removeDocument,
} from "../services/hr/documents.service.js";
import { HrError } from "../services/hr/employees.service.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";

const docId = (req: FastifyRequest) => (req.params as { docId: string }).docId;

/** One file plus text fields. Over 10 MB is refused while reading, not after. */
async function readUpload(req: FastifyRequest) {
  let part;
  try {
    part = await req.file({ limits: { fileSize: MAX_BYTES, files: 1, fields: 10 } });
  } catch {
    throw new HrError(400, "NOT_A_FILE", "Send the document as a file upload.", { field: "file" });
  }
  if (!part) throw new HrError(400, "NO_FILE", `Choose a ${ACCEPTED} file.`, { field: "file" });
  const buffer = await part.toBuffer().catch(() => {
    throw new HrError(400, "FILE_TOO_LARGE", "The file is larger than 10 MB.", { field: "file" });
  });
  const fields = Object.fromEntries(
    Object.entries(part.fields).flatMap(([k, v]) => (v && !Array.isArray(v) && "value" in v ? [[k, String(v.value)]] : [])),
  );
  return { file: { buffer, fileName: part.filename ?? "document" }, fields: parse(DocumentFields, fields) };
}

async function sendFile(reply: FastifyReply, found: Awaited<ReturnType<typeof documentFile>>) {
  const { doc, stream } = found;
  reply.header("Content-Type", doc.mimeType);
  if (stream.contentLength) reply.header("Content-Length", String(stream.contentLength));
  reply.header("Content-Disposition", `inline; filename="${doc.fileName.replace(/"/g, "")}"`);
  reply.header("Cache-Control", "private, no-store");
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Content-Security-Policy", FILE_CSP);
  return reply.send(stream.body);
}

export const hrEmployeeDocumentRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: [app.requirePermission("hr_employees", "read"), requireCompanyHr("hr_employees", "read")] };
  const write = { preHandler: [app.requirePermission("hr_employees", "write"), requireCompanyHr("hr_employees", "write")] };
  const full = { preHandler: [app.requirePermission("hr_employees", "full"), requireCompanyHr("hr_employees", "full")] };

  app.get("/documents/expiring", read, async (req) => expiringDocuments(actorOf(req), parse(ExpiringQuery, req.query).days));
  app.get("/:id/documents", read, async (req) => ({ items: await listDocuments(actorOf(req), idOf(req), "hr") }));
  app.post("/:id/documents", write, async (req, reply) => {
    const { file, fields } = await readUpload(req);
    const document = await addDocument(actorOf(req), idOf(req), "hr", file, fields);
    await audit(req, "hr_document_added", document.id, { userId: document.userId, category: document.category }, "hr_document");
    return reply.code(201).send({ document });
  });
  app.get("/documents/:docId/file", read, async (req, reply) => sendFile(reply, await documentFile(actorOf(req), docId(req), "hr")));
  app.patch("/documents/:docId", write, async (req) => {
    const input = parse(EditDocument, req.body);
    const document = await editDocument(actorOf(req), docId(req), "hr", input);
    await audit(req, input.isVerified !== undefined ? "hr_document_verified" : "hr_document_updated", document.id, { fields: Object.keys(input), isVerified: document.isVerified }, "hr_document");
    return { document };
  });
  app.delete("/documents/:docId", full, async (req) => {
    const gone = await removeDocument(actorOf(req), docId(req), "hr");
    await audit(req, "hr_document_deleted", docId(req), { userId: gone.userId }, "hr_document");
    return { ok: true };
  });
};

export const hrSelfDocumentRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: app.requirePermission("hr_self", "read") };
  const write = { preHandler: app.requirePermission("hr_self", "write") };

  app.get("/documents", read, async (req) => ({ items: await listDocuments(actorOf(req), actorOf(req).sub, "self") }));
  app.post("/documents", write, async (req, reply) => {
    const { file, fields } = await readUpload(req);
    const document = await addDocument(actorOf(req), actorOf(req).sub, "self", file, fields);
    await audit(req, "hr_document_added", document.id, { userId: document.userId, category: document.category, own: true }, "hr_document");
    return reply.code(201).send({ document });
  });
  app.get("/documents/:docId/file", read, async (req, reply) => sendFile(reply, await documentFile(actorOf(req), docId(req), "self")));
  app.patch("/documents/:docId", write, async (req) => {
    const document = await editDocument(actorOf(req), docId(req), "self", parse(EditDocument, req.body));
    await audit(req, "hr_document_updated", document.id, { own: true }, "hr_document");
    return { document };
  });
  app.delete("/documents/:docId", write, async (req) => {
    await removeDocument(actorOf(req), docId(req), "self");
    await audit(req, "hr_document_deleted", docId(req), { own: true }, "hr_document");
    return { ok: true };
  });
};
