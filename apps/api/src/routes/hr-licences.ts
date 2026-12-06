/**
 * Licences and certifications (Enterprise, feature hrms.compliance), moved from
 * HRMS `/licenses`, module hr_licences as HRMS's `licenses` module.
 *
 * Company-wide, so every route also needs a company admin or a custom HR role:
 * read to look, write to add and change (and switch a licence off), full to
 * delete one entered by mistake.
 */
import type { FastifyPluginAsync } from "fastify";
import { OptionsQuery, lifecycleOptions } from "../services/hr/lifecycle-options.js";
import {
  CertificationQuery, CreateCertification, CreateLicence, LicenceQuery, UpdateCertification, UpdateLicence,
  createCertification, createLicence, deleteCertification, deleteLicence, getCertification, getLicence, listCertifications, listLicences,
  updateCertification, updateLicence,
} from "../services/hr/licences.service.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";

export const hrLicenceRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const guard = (level: "read" | "write" | "full") => ({ preHandler: [app.requirePermission("hr_licences", level), requireCompanyHr("hr_licences", level)] });
  const read = guard("read"), write = guard("write"), full = guard("full");

  app.get("/", read, async (req) => listLicences(actorOf(req).tenantId, parse(LicenceQuery, req.query)));
  // People for the form, so this HR role alone is enough.
  app.get("/options", read, async (req) => { const q = parse(OptionsQuery, req.query); return lifecycleOptions(actorOf(req).tenantId, q.q, q.employed === "true"); });

  app.get("/certifications", read, async (req) => listCertifications(actorOf(req).tenantId, parse(CertificationQuery, req.query)));
  app.get("/certifications/:id", read, async (req) => ({ certification: await getCertification(actorOf(req).tenantId, idOf(req)) }));
  app.post("/certifications", write, async (req, reply) => {
    const certification = await createCertification(actorOf(req), parse(CreateCertification, req.body));
    await audit(req, "certification_added", certification.id, { userId: certification.holder.id }, "certification");
    return reply.code(201).send({ certification });
  });
  app.patch("/certifications/:id", write, async (req) => {
    const input = parse(UpdateCertification, req.body);
    const certification = await updateCertification(actorOf(req), idOf(req), input);
    await audit(req, "certification_updated", certification.id, { fields: Object.keys(input) }, "certification");
    return { certification };
  });
  app.delete("/certifications/:id", full, async (req) => {
    const gone = await deleteCertification(actorOf(req), idOf(req));
    await audit(req, "certification_deleted", gone.id, { userId: gone.userId, certificationName: gone.certificationName }, "certification");
    return { deleted: true };
  });

  app.get("/:id", read, async (req) => ({ licence: await getLicence(actorOf(req).tenantId, idOf(req)) }));
  app.post("/", write, async (req, reply) => {
    const licence = await createLicence(actorOf(req), parse(CreateLicence, req.body));
    await audit(req, "licence_added", licence.id, { userId: licence.holder.id }, "licence");
    return reply.code(201).send({ licence });
  });
  app.patch("/:id", write, async (req) => {
    const input = parse(UpdateLicence, req.body);
    const licence = await updateLicence(actorOf(req), idOf(req), input);
    await audit(req, "licence_updated", licence.id, { fields: Object.keys(input) }, "licence");
    return { licence };
  });
  app.delete("/:id", full, async (req) => {
    const gone = await deleteLicence(actorOf(req), idOf(req));
    await audit(req, "licence_deleted", gone.id, { userId: gone.userId, licenceName: gone.licenceName }, "licence");
    return { deleted: true };
  });
};
