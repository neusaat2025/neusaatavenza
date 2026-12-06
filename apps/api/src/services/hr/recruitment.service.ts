import { EmploymentType, HrApplicationStatus, HrInterviewResult, HrInterviewStatus, HrJobStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { appendNotification } from "../../routes/notifications.js";
import { getTenantEntitlements } from "../entitlements/entitlements.service.js";
import { HrError } from "./employees.service.js";
import { dayText, tenantToday, toDate } from "./leave.service.js";

/**
 * Recruitment, moved from HRMS `recruitment`: openings (HRMS job requisitions),
 * applications, interview rounds and the dashboard, plus each company's public
 * careers page.
 *
 * Kept from HRMS: the fields, the statuses, JOB-0001 codes, the hiring manager
 * defaulting to whoever opens the job, publishing only from draft or on hold,
 * and applications only to open jobs.
 *
 * HRMS faults fixed:
 *  - its careers page read jobs through a signed-in route, so it could never
 *    show any; here `/careers/:slug` is public, one company per address;
 *  - the careers form sent `noticePeriod` (dropped) and skills and education
 *    as JSON text (refused); here they are the fields the server reads;
 *  - a job's status could be set to anything at any time; here it moves only
 *    along the steps below, and a closed or cancelled job is no longer edited;
 *  - an interview could be scheduled for a rejected or hired applicant, with
 *    anybody (even outside the company) as the interviewer;
 *  - the same person could apply to the same job any number of times.
 */

type Tx = Prisma.TransactionClient;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");
const id = z.string().min(1).max(64);
/** Plain text: trimmed, control characters other than new lines and tabs removed. */
const clean = (v: string) => v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
const text = (max: number) => z.string().max(max * 2).transform(clean).pipe(z.string().max(max));
const optionalText = (max: number) => text(max).transform((v) => v || null).nullable().optional();
const money = z.number().min(0).max(1e12).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use two decimals at most");
const list = (items: number, max: number) => z.array(text(max).pipe(z.string().min(1))).max(items);
const httpsUrl = z.string().trim().max(1000).url("Enter a full link, starting https://").refine((v) => /^https:\/\//i.test(v), "Use a link starting https://");

const jobFields = {
  title: text(200).pipe(z.string().min(1, "Give the job a title")),
  departmentId: id,
  locationId: id.nullable().optional(),
  gradeId: id.nullable().optional(),
  employmentType: z.nativeEnum(EmploymentType).refine((v) => v !== "wage", "Wage workers are added in the wage register").default("full_time"),
  experienceMin: z.number().int().min(0).max(60).default(0),
  experienceMax: z.number().int().min(0).max(60).nullable().optional(),
  salaryMin: money.nullable().optional(),
  salaryMax: money.nullable().optional(),
  description: optionalText(10000),
  requirements: optionalText(10000),
  responsibilities: optionalText(10000),
  skills: list(50, 60).default([]),
  vacancies: z.number().int().min(1).max(10000).default(1),
  closesAt: day.nullable().optional(),
  hiringManagerId: id.nullable().optional(),
};
const rangesInOrder = (v: { experienceMin?: number; experienceMax?: number | null; salaryMin?: number | null; salaryMax?: number | null }) =>
  (v.experienceMax == null || v.experienceMin === undefined || v.experienceMax >= v.experienceMin) &&
  (v.salaryMax == null || v.salaryMin == null || v.salaryMax >= v.salaryMin);
const rangeMessage = { message: "The most must not be below the least", path: ["experienceMax"] };
export const CreateJob = z.object(jobFields).strict().refine(rangesInOrder, rangeMessage);
export const UpdateJob = z.object(jobFields).partial().strict().refine(rangesInOrder, rangeMessage);
export const JobQuery = z.object({
  status: z.nativeEnum(HrJobStatus).optional(), departmentId: id.optional(), q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export const MoveJob = z.object({ status: z.nativeEnum(HrJobStatus) }).strict();

const applicantFields = {
  applicantName: text(200).pipe(z.string().min(2, "Enter the applicant's name")),
  applicantEmail: z.string().trim().toLowerCase().max(255).email("Enter a valid email address"),
  applicantPhone: z.string().trim().max(20).regex(/^\+?[0-9 ()-]{6,20}$/, "Enter a valid phone number").nullable().optional(),
  resumeUrl: httpsUrl.nullable().optional(),
  coverLetter: optionalText(5000),
  experienceYears: z.number().min(0).max(60).refine((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-9, "Use one decimal at most").nullable().optional(),
  currentCtc: money.nullable().optional(),
  expectedCtc: money.nullable().optional(),
  noticePeriodDays: z.number().int().min(0).max(365).nullable().optional(),
  skills: list(30, 60).default([]),
  education: list(10, 300).default([]),
};
/** HR adding somebody who applied elsewhere: a referral, a job board, walk-in. */
export const AddApplication = z.object({ ...applicantFields, jobId: id, source: text(100).pipe(z.string().min(1, "Say where the application came from")) }).strict();
/** The public careers form. `website` is a trap for robots: people never see it. */
export const PublicApplication = z.object({
  ...applicantFields,
  consent: z.literal(true, { errorMap: () => ({ message: "Please agree so the company can keep your details" }) }),
  website: z.string().max(200).optional(),
}).strict();
export const ApplicationQuery = z.object({
  jobId: id.optional(), status: z.nativeEnum(HrApplicationStatus).optional(), q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export const UpdateApplication = z.object({
  status: z.nativeEnum(HrApplicationStatus), notes: optionalText(5000), rating: z.number().int().min(1).max(5).nullable(),
}).partial().strict();

export const ScheduleInterview = z.object({
  roundNumber: z.number().int().min(1).max(50).optional(),
  roundName: text(100).pipe(z.string().min(1, "Name the round, such as Technical")),
  interviewerId: id.nullable().optional(),
  scheduledAt: z.string().datetime({ offset: true, message: "Choose a date and time" }),
  durationMinutes: z.number().int().min(5).max(1440).default(60),
  location: optionalText(200),
  meetingLink: httpsUrl.nullable().optional(),
}).strict();
export const UpdateInterview = z.object({
  roundName: text(100).pipe(z.string().min(1)),
  interviewerId: id.nullable(),
  scheduledAt: z.string().datetime({ offset: true }),
  durationMinutes: z.number().int().min(5).max(1440),
  location: optionalText(200),
  meetingLink: httpsUrl.nullable(),
  status: z.nativeEnum(HrInterviewStatus),
  result: z.nativeEnum(HrInterviewResult).nullable(),
  feedback: optionalText(5000),
  rating: z.number().int().min(1).max(5).nullable(),
  notes: optionalText(5000),
}).partial().strict();

/* ------------------------------------------------------------------- jobs */

/** Where a job may go next. HRMS only held publishing to this; the rest it let through. */
export const JOB_STEPS: Record<HrJobStatus, HrJobStatus[]> = {
  draft: ["open", "cancelled"],
  open: ["on_hold", "closed", "cancelled"],
  on_hold: ["open", "closed", "cancelled"],
  closed: [],
  cancelled: [],
};
const EDITABLE_JOB: HrJobStatus[] = ["draft", "open", "on_hold"];
/** Applications that can still move. A hire is final. */
const OPEN_APPLICATION: HrApplicationStatus[] = ["applied", "screening", "shortlisted", "interview", "selected", "offered"];

const JOB_INCLUDE = {
  department: { select: { id: true, name: true } },
  location: { select: { id: true, name: true, city: true } },
  grade: { select: { id: true, name: true } },
  hiringManager: { select: { id: true, name: true } },
} satisfies Prisma.HrJobInclude;
type JobRow = Prisma.HrJobGetPayload<{ include: typeof JOB_INCLUDE }>;

const num = (v: Prisma.Decimal | null) => (v === null ? null : Number(v));
function presentJob(j: JobRow, counts?: { applications: number; hired: number }) {
  return {
    id: j.id, code: j.code, title: j.title, department: j.department, location: j.location, grade: j.grade,
    employmentType: j.employmentType, experienceMin: j.experienceMin, experienceMax: j.experienceMax,
    salaryMin: num(j.salaryMin), salaryMax: num(j.salaryMax), description: j.description, requirements: j.requirements,
    responsibilities: j.responsibilities, skills: j.skills, vacancies: j.vacancies, status: j.status,
    postedAt: j.postedAt?.toISOString() ?? null, closesAt: j.closesAt && dayText(j.closesAt), hiringManager: j.hiringManager,
    createdAt: j.createdAt.toISOString(),
    ...(counts ? { applications: counts.applications, filled: counts.hired } : {}),
  };
}

async function jobRow(tenantId: string, jobId: string) {
  const j = await prisma.hrJob.findFirst({ where: { id: jobId, tenantId }, include: JOB_INCLUDE });
  if (!j) throw new HrError(404, "NOT_FOUND", "That job was not found.");
  return j;
}

async function countsFor(tenantId: string, jobIds: string[]) {
  const rows = await prisma.hrJobApplication.groupBy({ by: ["jobId", "status"], where: { tenantId, jobId: { in: jobIds } }, _count: true });
  const out = new Map<string, { applications: number; hired: number }>();
  for (const r of rows) {
    const c = out.get(r.jobId) ?? { applications: 0, hired: 0 };
    c.applications += r._count;
    if (r.status === "hired") c.hired += r._count;
    out.set(r.jobId, c);
  }
  return (jobId: string) => out.get(jobId) ?? { applications: 0, hired: 0 };
}

export async function listJobs(tenantId: string, query: z.output<typeof JobQuery>) {
  const { page, pageSize, q, ...filters } = query;
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.HrJobWhereInput = {
    tenantId, ...filters, ...(contains ? { OR: [{ title: contains }, { code: contains }, { department: { name: contains } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.hrJob.count({ where }),
    prisma.hrJob.findMany({ where, include: JOB_INCLUDE, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  const counts = await countsFor(tenantId, rows.map((r) => r.id));
  return { total, page, pageSize, items: rows.map((r) => presentJob(r, counts(r.id))) };
}

export async function getJob(tenantId: string, jobId: string) {
  const j = await jobRow(tenantId, jobId);
  return presentJob(j, (await countsFor(tenantId, [j.id]))(j.id));
}

/** The department, location, grade and hiring manager must be this company's, and in use. */
async function assertJobLinks(db: Tx, tenantId: string, v: { departmentId?: string; locationId?: string | null; gradeId?: string | null; hiringManagerId?: string | null }) {
  if (v.departmentId && !(await db.hrDepartment.findFirst({ where: { id: v.departmentId, tenantId, isActive: true }, select: { id: true } })))
    throw new HrError(400, "UNKNOWN_DEPARTMENT", "Choose one of your active departments.", { field: "departmentId" });
  if (v.locationId && !(await db.hrWorkLocation.findFirst({ where: { id: v.locationId, tenantId, isActive: true }, select: { id: true } })))
    throw new HrError(400, "UNKNOWN_LOCATION", "Choose one of your active work locations.", { field: "locationId" });
  if (v.gradeId && !(await db.hrGrade.findFirst({ where: { id: v.gradeId, tenantId, isActive: true }, select: { id: true } })))
    throw new HrError(400, "UNKNOWN_GRADE", "Choose one of your active grades.", { field: "gradeId" });
  if (v.hiringManagerId && !(await db.user.findFirst({ where: { id: v.hiringManagerId, tenantId, accountStatus: "ACTIVE" }, select: { id: true } })))
    throw new HrError(400, "UNKNOWN_MANAGER", "Choose an active person in your organisation as the hiring manager.", { field: "hiringManagerId" });
}

const jobData = (v: z.output<typeof UpdateJob>) => {
  const { closesAt, ...rest } = v;
  return { ...rest, ...(closesAt === undefined ? {} : { closesAt: closesAt === null ? null : toDate(closesAt) }) };
};

export async function createJob(actor: AuthContext, input: z.output<typeof CreateJob>) {
  const { tenantId } = actor;
  const jobId = await prisma.$transaction(async (tx) => {
    await assertJobLinks(tx, tenantId, input);
    const seq = await tx.codeSequence.upsert({
      where: { tenantId_entity: { tenantId, entity: "hr_job" } },
      create: { tenantId, entity: "hr_job", counter: 1 }, update: { counter: { increment: 1 } },
    });
    const j = await tx.hrJob.create({
      data: {
        ...jobData(input), tenantId, code: `JOB-${String(seq.counter).padStart(4, "0")}`, status: "draft",
        hiringManagerId: input.hiringManagerId === undefined ? actor.sub : input.hiringManagerId, createdById: actor.sub,
      } as Prisma.HrJobUncheckedCreateInput,
      select: { id: true },
    });
    return j.id;
  });
  return getJob(tenantId, jobId);
}

export async function updateJob(actor: AuthContext, jobId: string, input: z.output<typeof UpdateJob>) {
  const { tenantId } = actor;
  const j = await jobRow(tenantId, jobId);
  if (!EDITABLE_JOB.includes(j.status)) throw new HrError(409, "JOB_FINISHED", "A closed or cancelled job cannot be changed.");
  const merged = {
    experienceMin: input.experienceMin ?? j.experienceMin, experienceMax: input.experienceMax === undefined ? j.experienceMax : input.experienceMax,
    salaryMin: input.salaryMin === undefined ? num(j.salaryMin) : input.salaryMin, salaryMax: input.salaryMax === undefined ? num(j.salaryMax) : input.salaryMax,
  };
  if (!rangesInOrder(merged)) throw new HrError(400, "RANGE", "The most must not be below the least.", { field: "experienceMax" });
  await prisma.$transaction(async (tx) => {
    await assertJobLinks(tx, tenantId, input);
    const { count } = await tx.hrJob.updateMany({ where: { id: j.id, tenantId, status: { in: EDITABLE_JOB } }, data: jobData(input) });
    if (count !== 1) throw new HrError(409, "JOB_FINISHED", "A closed or cancelled job cannot be changed.");
  });
  return getJob(tenantId, jobId);
}

/** Publishing (to open) stamps the posting time, as HRMS did, every time. */
export async function moveJob(actor: AuthContext, jobId: string, to: HrJobStatus) {
  const { tenantId } = actor;
  const j = await jobRow(tenantId, jobId);
  if (!JOB_STEPS[j.status].includes(to)) throw new HrError(409, "BAD_STEP", `A job that is ${j.status.replace("_", " ")} cannot be moved to ${to.replace("_", " ")}.`);
  if (to === "open" && j.closesAt && dayText(j.closesAt) < (await tenantToday(prisma, tenantId)))
    throw new HrError(409, "CLOSES_IN_PAST", "The closing date has passed. Change it before publishing.", { field: "closesAt" });
  const { count } = await prisma.hrJob.updateMany({ where: { id: j.id, tenantId, status: j.status }, data: { status: to, ...(to === "open" ? { postedAt: new Date() } : {}) } });
  if (count !== 1) throw new HrError(409, "CHANGED", "Somebody else changed this job. Reload and try again.");
  return getJob(tenantId, jobId);
}

/* ------------------------------------------------------------ applications */

const APPLICATION_INCLUDE = { job: { select: { id: true, code: true, title: true, status: true, departmentId: true } } } satisfies Prisma.HrJobApplicationInclude;
type ApplicationRow = Prisma.HrJobApplicationGetPayload<{ include: typeof APPLICATION_INCLUDE }>;

function presentApplication(a: ApplicationRow) {
  return {
    id: a.id, job: a.job, applicantName: a.applicantName, applicantEmail: a.applicantEmail, applicantPhone: a.applicantPhone,
    resumeUrl: a.resumeUrl, coverLetter: a.coverLetter, experienceYears: num(a.experienceYears), currentCtc: num(a.currentCtc),
    expectedCtc: num(a.expectedCtc), noticePeriodDays: a.noticePeriodDays, skills: a.skills, education: a.education,
    status: a.status, source: a.source, notes: a.notes, rating: a.rating, consentAt: a.consentAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(), updatedAt: a.updatedAt.toISOString(),
  };
}

async function applicationRow(tenantId: string, applicationId: string) {
  const a = await prisma.hrJobApplication.findFirst({ where: { id: applicationId, tenantId }, include: APPLICATION_INCLUDE });
  if (!a) throw new HrError(404, "NOT_FOUND", "That application was not found.");
  return a;
}

export async function listApplications(tenantId: string, query: z.output<typeof ApplicationQuery>) {
  const { page, pageSize, q, ...filters } = query;
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.HrJobApplicationWhereInput = {
    tenantId, ...filters, ...(contains ? { OR: [{ applicantName: contains }, { applicantEmail: contains }, { job: { title: contains } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.hrJobApplication.count({ where }),
    prisma.hrJobApplication.findMany({ where, include: APPLICATION_INCLUDE, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { total, page, pageSize, items: rows.map(presentApplication) };
}

export async function getApplication(tenantId: string, applicationId: string) {
  const a = await applicationRow(tenantId, applicationId);
  return { ...presentApplication(a), interviews: await interviewsOf(tenantId, a.id) };
}

const applicantData = (v: z.output<typeof AddApplication> | z.output<typeof PublicApplication>) => ({
  applicantName: v.applicantName, applicantEmail: v.applicantEmail, applicantPhone: v.applicantPhone ?? null, resumeUrl: v.resumeUrl ?? null,
  coverLetter: v.coverLetter ?? null, experienceYears: v.experienceYears ?? null, currentCtc: v.currentCtc ?? null, expectedCtc: v.expectedCtc ?? null,
  noticePeriodDays: v.noticePeriodDays ?? null, skills: v.skills, education: v.education,
});

export async function addApplication(actor: AuthContext, input: z.output<typeof AddApplication>) {
  const { tenantId } = actor;
  const job = await jobRow(tenantId, input.jobId);
  if (job.status !== "open" && job.status !== "on_hold") throw new HrError(409, "JOB_NOT_OPEN", "Applications can be added to open or on-hold jobs only.");
  try {
    const a = await prisma.hrJobApplication.create({
      data: { ...applicantData(input), tenantId, jobId: job.id, source: input.source, createdById: actor.sub }, select: { id: true },
    });
    return getApplication(tenantId, a.id);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new HrError(409, "ALREADY_APPLIED", "This email address has already applied for this job.", { field: "applicantEmail" });
    throw e;
  }
}

export async function updateApplication(actor: AuthContext, applicationId: string, input: z.output<typeof UpdateApplication>) {
  const { tenantId } = actor;
  const a = await applicationRow(tenantId, applicationId);
  if (input.status !== undefined && input.status !== a.status && a.status === "hired")
    throw new HrError(409, "FINAL", "A hired applicant's status cannot be changed.");
  const { count } = await prisma.hrJobApplication.updateMany({
    where: { id: a.id, tenantId, status: a.status },
    data: { ...input, reviewedById: actor.sub },
  });
  if (count !== 1) throw new HrError(409, "CHANGED", "Somebody else changed this application. Reload and try again.");
  return getApplication(tenantId, a.id);
}

/* -------------------------------------------------------------- interviews */

const INTERVIEW_INCLUDE = { interviewer: { select: { id: true, name: true } } } satisfies Prisma.HrInterviewInclude;
type InterviewRow = Prisma.HrInterviewGetPayload<{ include: typeof INTERVIEW_INCLUDE }>;
const presentInterview = (i: InterviewRow) => ({
  id: i.id, applicationId: i.applicationId, roundNumber: i.roundNumber, roundName: i.roundName, interviewer: i.interviewer,
  scheduledAt: i.scheduledAt.toISOString(), durationMinutes: i.durationMinutes, location: i.location, meetingLink: i.meetingLink,
  status: i.status, result: i.result, feedback: i.feedback, rating: i.rating, notes: i.notes,
});

async function interviewsOf(tenantId: string, applicationId: string) {
  const rows = await prisma.hrInterview.findMany({ where: { tenantId, applicationId }, include: INTERVIEW_INCLUDE, orderBy: [{ roundNumber: "asc" }, { scheduledAt: "asc" }] });
  return rows.map(presentInterview);
}

async function assertInterviewer(tenantId: string, interviewerId: string | null | undefined) {
  if (interviewerId && !(await prisma.user.findFirst({ where: { id: interviewerId, tenantId, accountStatus: "ACTIVE" }, select: { id: true } })))
    throw new HrError(400, "UNKNOWN_INTERVIEWER", "Choose an active person in your organisation as the interviewer.", { field: "interviewerId" });
}

function tellInterviewer(tenantId: string, interviewerId: string | null | undefined, title: string, body: string, interviewId: string) {
  if (!interviewerId) return;
  void appendNotification({ tenantId, userId: interviewerId, title, body, category: "reminder", type: "interview", sourceType: "interview", sourceEntityId: interviewId }).catch(() => {});
}
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

export async function scheduleInterview(actor: AuthContext, applicationId: string, input: z.output<typeof ScheduleInterview>) {
  const { tenantId } = actor;
  const a = await applicationRow(tenantId, applicationId);
  if (!OPEN_APPLICATION.includes(a.status)) throw new HrError(409, "APPLICATION_CLOSED", "Interviews are for applications still in progress.");
  await assertInterviewer(tenantId, input.interviewerId);
  const roundNumber = input.roundNumber ?? (await prisma.hrInterview.count({ where: { tenantId, applicationId: a.id } })) + 1;
  const scheduledAt = new Date(input.scheduledAt);
  const i = await prisma.hrInterview.create({
    data: { ...input, roundNumber, scheduledAt, tenantId, applicationId: a.id, createdById: actor.sub },
    include: INTERVIEW_INCLUDE,
  });
  tellInterviewer(tenantId, i.interviewerId, "Interview scheduled", `${a.applicantName} for ${a.job.title}, ${i.roundName}: ${when(scheduledAt)}.`, i.id);
  return presentInterview(i);
}

/** A result or rating belongs to an interview that took place. */
export async function updateInterview(actor: AuthContext, interviewId: string, input: z.output<typeof UpdateInterview>) {
  const { tenantId } = actor;
  const i = await prisma.hrInterview.findFirst({ where: { id: interviewId, tenantId }, include: { application: { select: { applicantName: true, job: { select: { title: true } } } } } });
  if (!i) throw new HrError(404, "NOT_FOUND", "That interview was not found.");
  const status = input.status ?? i.status;
  const result = input.result === undefined ? i.result : input.result;
  const rating = input.rating === undefined ? i.rating : input.rating;
  if (status !== "completed" && (result !== null || rating !== null))
    throw new HrError(400, "NOT_HELD", "Mark the interview completed to give a result or rating.", { field: "status" });
  if (input.interviewerId !== undefined) await assertInterviewer(tenantId, input.interviewerId);
  const { scheduledAt, ...rest } = input;
  const updated = await prisma.hrInterview.update({
    where: { id: i.id }, include: INTERVIEW_INCLUDE,
    data: { ...rest, ...(scheduledAt ? { scheduledAt: new Date(scheduledAt) } : {}) },
  });
  if (input.interviewerId && input.interviewerId !== i.interviewerId)
    tellInterviewer(tenantId, updated.interviewerId, "Interview scheduled", `${i.application.applicantName} for ${i.application.job.title}, ${updated.roundName}: ${when(updated.scheduledAt)}.`, i.id);
  return presentInterview(updated);
}

/* --------------------------------------------------------------- dashboard */

/**
 * What the job form chooses from, and the careers address. A recruiter may hold
 * no HR Setup access, so the active departments, locations and grades come here.
 */
export async function jobOptions(tenantId: string) {
  const active = { where: { tenantId, isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" as const } };
  const [departments, locations, grades, tenant] = await Promise.all([
    prisma.hrDepartment.findMany(active), prisma.hrWorkLocation.findMany(active), prisma.hrGrade.findMany(active),
    prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { slug: true } }),
  ]);
  return { departments, locations, grades, careersSlug: tenant.slug };
}

export async function dashboard(tenantId: string) {
  const [jobs, applications, activeInterviews] = await Promise.all([
    prisma.hrJob.groupBy({ by: ["status"], where: { tenantId }, _count: true }),
    prisma.hrJobApplication.groupBy({ by: ["status"], where: { tenantId }, _count: true }),
    prisma.hrInterview.count({ where: { tenantId, status: "scheduled" } }),
  ]);
  const jobsByStatus = Object.fromEntries(Object.values(HrJobStatus).map((s) => [s, jobs.find((r) => r.status === s)?._count ?? 0])) as Record<HrJobStatus, number>;
  const applicationsByStatus = Object.fromEntries(Object.values(HrApplicationStatus).map((s) => [s, applications.find((r) => r.status === s)?._count ?? 0])) as Record<HrApplicationStatus, number>;
  return {
    overview: {
      totalJobs: Object.values(jobsByStatus).reduce((a, b) => a + b, 0), openJobs: jobsByStatus.open,
      totalApplications: Object.values(applicationsByStatus).reduce((a, b) => a + b, 0), activeInterviews,
    },
    jobsByStatus, applicationsByStatus,
  };
}

/* ------------------------------------------------------ public careers page */

/** Open, and the closing day (if any) not passed, by the company's own date. */
const listedWhere = async (tenantId: string): Promise<Prisma.HrJobWhereInput> =>
  ({ tenantId, status: "open", OR: [{ closesAt: null }, { closesAt: { gte: toDate(await tenantToday(prisma, tenantId)) } }] });

/**
 * The company behind a careers address, if its page is live: the company is
 * active and its plan has recruitment. Anything else is "not found", so the
 * page never tells a stranger which companies use the product or on which plan.
 */
export async function careersCompany(slug: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return null;
  const t = await prisma.tenant.findUnique({ where: { slug }, select: { id: true, name: true, settings: true } });
  if (!t) return null;
  const ent = await getTenantEntitlements(t.id);
  if (!ent || ent.status === "suspended" || ent.status === "expired" || !ent.features.has("hrms.lifecycle")) return null;
  return t;
}

function presentPublicJob(j: JobRow, full: boolean) {
  return {
    id: j.id, code: j.code, title: j.title, department: j.department.name, location: j.location ? (j.location.city ? `${j.location.name}, ${j.location.city}` : j.location.name) : null,
    employmentType: j.employmentType, experienceMin: j.experienceMin, experienceMax: j.experienceMax,
    salaryMin: num(j.salaryMin), salaryMax: num(j.salaryMax), vacancies: j.vacancies, skills: j.skills,
    postedAt: j.postedAt?.toISOString() ?? null, closesAt: j.closesAt && dayText(j.closesAt),
    ...(full ? { description: j.description, requirements: j.requirements, responsibilities: j.responsibilities } : {}),
  };
}

export async function publicJobs(tenantId: string) {
  const rows = await prisma.hrJob.findMany({ where: await listedWhere(tenantId), include: JOB_INCLUDE, orderBy: [{ postedAt: "desc" }, { id: "asc" }], take: 200 });
  return rows.map((j) => presentPublicJob(j, false));
}

export async function publicJob(tenantId: string, jobId: string) {
  const j = await prisma.hrJob.findFirst({ where: { ...(await listedWhere(tenantId)), id: jobId }, include: JOB_INCLUDE });
  if (!j) throw new HrError(404, "NOT_FOUND", "This job is not open for applications.");
  return presentPublicJob(j, true);
}

/**
 * An application from the careers page. A second application from the same
 * address, or one that filled the hidden trap field, gets the same thank-you
 * as a real one, so the form cannot be used to learn who has applied.
 */
export async function applyPublic(tenantId: string, jobId: string, input: z.output<typeof PublicApplication>) {
  const j = await prisma.hrJob.findFirst({ where: { ...(await listedWhere(tenantId)), id: jobId }, select: { id: true, title: true, hiringManagerId: true } });
  if (!j) throw new HrError(404, "NOT_FOUND", "This job is not open for applications.");
  if (input.website) return { received: true };
  try {
    const a = await prisma.hrJobApplication.create({
      data: { ...applicantData(input), tenantId, jobId: j.id, source: "career_portal", consentAt: new Date() }, select: { id: true },
    });
    if (j.hiringManagerId)
      void appendNotification({
        tenantId, userId: j.hiringManagerId, title: "New application", body: `${input.applicantName} applied for ${j.title}.`,
        deepLink: `/people/recruitment?tab=applications&jobId=${j.id}`, category: "reminder", type: "recruitment", sourceType: "job_application", sourceEntityId: a.id,
      }).catch(() => {});
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
  }
  return { received: true };
}
