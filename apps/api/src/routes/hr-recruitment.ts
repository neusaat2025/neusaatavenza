/**
 * Recruitment (Enterprise), moved from HRMS `/recruitment`.
 *
 *   /hr-recruitment      jobs, applications, interviews, dashboard   module hr_recruitment
 *   /careers/:slug       each company's public careers page          no sign-in
 *
 * `/hr-recruitment` is company-wide, so every route also needs a company admin
 * or a custom HR role: read to look, write for the rest, full to cancel a job.
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { publicAssetUrl, requestOrigin } from "../lib/storage.js";
import { HrError } from "../services/hr/employees.service.js";
import {
  AddApplication, ApplicationQuery, CreateJob, JobQuery, MoveJob, PublicApplication, ScheduleInterview, UpdateApplication, UpdateInterview, UpdateJob,
  addApplication, applyPublic, careersCompany, createJob, dashboard, getApplication, getJob, jobOptions, listApplications, listJobs, moveJob, publicJob, publicJobs,
  scheduleInterview, updateApplication, updateInterview, updateJob,
} from "../services/hr/recruitment.service.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";

export const hrRecruitmentRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const guard = (level: "read" | "write" | "full") => ({ preHandler: [app.requirePermission("hr_recruitment", level), requireCompanyHr("hr_recruitment", level)] });
  const read = guard("read"), write = guard("write"), full = guard("full");

  app.get("/dashboard", read, async (req) => dashboard(actorOf(req).tenantId));
  app.get("/options", read, async (req) => jobOptions(actorOf(req).tenantId));

  app.get("/jobs", read, async (req) => listJobs(actorOf(req).tenantId, parse(JobQuery, req.query)));
  app.get("/jobs/:id", read, async (req) => ({ job: await getJob(actorOf(req).tenantId, idOf(req)) }));
  app.post("/jobs", write, async (req, reply) => {
    const job = await createJob(actorOf(req), parse(CreateJob, req.body));
    await audit(req, "job_created", job.id, { code: job.code, title: job.title }, "job");
    return reply.code(201).send({ job });
  });
  app.patch("/jobs/:id", write, async (req) => {
    const input = parse(UpdateJob, req.body);
    const job = await updateJob(actorOf(req), idOf(req), input);
    await audit(req, "job_updated", job.id, { fields: Object.keys(input) }, "job");
    return { job };
  });
  // Publishing, holding and closing need write; cancelling needs full access.
  app.post("/jobs/:id/status", write, async (req) => {
    const { status } = parse(MoveJob, req.body);
    if (status === "cancelled") throw new HrError(400, "USE_CANCEL", "Cancel a job with its Cancel action.");
    const job = await moveJob(actorOf(req), idOf(req), status);
    await audit(req, "job_status_changed", job.id, { status }, "job");
    return { job };
  });
  app.post("/jobs/:id/cancel", full, async (req) => {
    const job = await moveJob(actorOf(req), idOf(req), "cancelled");
    await audit(req, "job_status_changed", job.id, { status: "cancelled" }, "job");
    return { job };
  });

  app.get("/applications", read, async (req) => listApplications(actorOf(req).tenantId, parse(ApplicationQuery, req.query)));
  app.get("/applications/:id", read, async (req) => ({ application: await getApplication(actorOf(req).tenantId, idOf(req)) }));
  app.post("/applications", write, async (req, reply) => {
    const application = await addApplication(actorOf(req), parse(AddApplication, req.body));
    await audit(req, "job_application_added", application.id, { jobId: application.job.id }, "job_application");
    return reply.code(201).send({ application });
  });
  app.patch("/applications/:id", write, async (req) => {
    const input = parse(UpdateApplication, req.body);
    const application = await updateApplication(actorOf(req), idOf(req), input);
    await audit(req, "job_application_updated", application.id, { fields: Object.keys(input), status: input.status }, "job_application");
    return { application };
  });
  app.post("/applications/:id/interviews", write, async (req, reply) => {
    const interview = await scheduleInterview(actorOf(req), idOf(req), parse(ScheduleInterview, req.body));
    await audit(req, "interview_scheduled", interview.id, { applicationId: interview.applicationId }, "interview");
    return reply.code(201).send({ interview });
  });
  app.patch("/interviews/:id", write, async (req) => {
    const input = parse(UpdateInterview, req.body);
    const interview = await updateInterview(actorOf(req), idOf(req), input);
    await audit(req, "interview_updated", interview.id, { fields: Object.keys(input) }, "interview");
    return { interview };
  });
};

const Slug = z.object({ slug: z.string().max(64) });
const SlugJob = z.object({ slug: z.string().max(64), id: z.string().min(1).max(64) });
const notFound = () => new HrError(404, "NOT_FOUND", "This careers page was not found.");

/**
 * Public: no sign-in. Read 60 a minute, apply 10 a minute (HRMS's limit), from
 * one address. Only open jobs of a company whose plan has recruitment.
 */
export const careersRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const reads = { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };
  const applies = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

  app.get("/:slug", reads, async (req) => {
    const company = await careersCompany(parse(Slug, req.params).slug);
    if (!company) throw notFound();
    const branding = (company.settings as { branding?: { title?: unknown; iconUrl?: unknown } } | null)?.branding ?? {};
    return {
      company: {
        name: typeof branding.title === "string" && branding.title ? branding.title : company.name,
        logoUrl: (typeof branding.iconUrl === "string" && publicAssetUrl(branding.iconUrl, requestOrigin(req))) || null,
      },
      jobs: await publicJobs(company.id),
    };
  });
  app.get("/:slug/jobs/:id", reads, async (req) => {
    const p = parse(SlugJob, req.params);
    const company = await careersCompany(p.slug);
    if (!company) throw notFound();
    return { job: await publicJob(company.id, p.id) };
  });
  app.post("/:slug/jobs/:id/apply", applies, async (req, reply) => {
    const p = parse(SlugJob, req.params);
    const company = await careersCompany(p.slug);
    if (!company) throw notFound();
    const result = await applyPublic(company.id, p.id, parse(PublicApplication, req.body));
    return reply.code(201).send(result);
  });
};
