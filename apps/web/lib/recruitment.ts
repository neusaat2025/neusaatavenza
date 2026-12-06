/** Client for recruitment (`apps/api/src/routes/hr-recruitment.ts`) and the public careers page. */
import { API_BASE_URL, api } from "./apiClient";

export type JobStatus = "draft" | "open" | "on_hold" | "closed" | "cancelled";
export type ApplicationStatus = "applied" | "screening" | "shortlisted" | "interview" | "selected" | "rejected" | "offered" | "hired" | "withdrawn";
export type InterviewStatus = "scheduled" | "completed" | "cancelled" | "no_show";
export type InterviewResult = "pass" | "fail" | "on_hold";
export type JobType = "full_time" | "part_time" | "contract" | "intern";
type Tone = "neutral" | "info" | "warning" | "brand" | "success" | "danger";

export const JOB_STATUSES: JobStatus[] = ["draft", "open", "on_hold", "closed", "cancelled"];
export const JOB_LABEL: Record<JobStatus, string> = { draft: "Draft", open: "Open", on_hold: "On hold", closed: "Closed", cancelled: "Cancelled" };
export const JOB_TONE: Record<JobStatus, Tone> = { draft: "neutral", open: "success", on_hold: "warning", closed: "info", cancelled: "danger" };
/** Where a job may go next, as the server allows. Cancelling has its own action. */
export const JOB_NEXT: Record<JobStatus, JobStatus[]> = { draft: ["open"], open: ["on_hold", "closed"], on_hold: ["open", "closed"], closed: [], cancelled: [] };
export const JOB_ACTION: Partial<Record<JobStatus, string>> = { open: "Publish", on_hold: "Put on hold", closed: "Close" };
export const canCancelJob = (s: JobStatus) => s === "draft" || s === "open" || s === "on_hold";

export const APPLICATION_STATUSES: ApplicationStatus[] = ["applied", "screening", "shortlisted", "interview", "selected", "offered", "hired", "rejected", "withdrawn"];
export const APPLICATION_LABEL: Record<ApplicationStatus, string> = {
  applied: "Applied", screening: "Screening", shortlisted: "Shortlisted", interview: "Interview", selected: "Selected",
  rejected: "Rejected", offered: "Offered", hired: "Hired", withdrawn: "Withdrawn",
};
export const APPLICATION_TONE: Record<ApplicationStatus, Tone> = {
  applied: "neutral", screening: "info", shortlisted: "info", interview: "brand", selected: "success",
  rejected: "danger", offered: "warning", hired: "success", withdrawn: "neutral",
};
export const INTERVIEW_LABEL: Record<InterviewStatus, string> = { scheduled: "Scheduled", completed: "Completed", cancelled: "Cancelled", no_show: "No show" };
export const RESULT_LABEL: Record<InterviewResult, string> = { pass: "Pass", fail: "Fail", on_hold: "On hold" };
export const JOB_TYPE_LABEL: Record<JobType, string> = { full_time: "Full time", part_time: "Part time", contract: "Contract", intern: "Intern" };

interface Ref { id: string; name: string }
export interface Job {
  id: string; code: string; title: string; department: Ref; location: (Ref & { city: string | null }) | null; grade: Ref | null;
  employmentType: JobType; experienceMin: number; experienceMax: number | null; salaryMin: number | null; salaryMax: number | null;
  description: string | null; requirements: string | null; responsibilities: string | null; skills: string[]; vacancies: number;
  status: JobStatus; postedAt: string | null; closesAt: string | null; hiringManager: Ref | null; createdAt: string;
  applications: number; filled: number;
}
export interface Interview {
  id: string; applicationId: string; roundNumber: number; roundName: string; interviewer: Ref | null; scheduledAt: string;
  durationMinutes: number; location: string | null; meetingLink: string | null; status: InterviewStatus; result: InterviewResult | null;
  feedback: string | null; rating: number | null; notes: string | null;
}
export interface Application {
  id: string; job: { id: string; code: string; title: string; status: JobStatus; departmentId: string };
  applicantName: string; applicantEmail: string; applicantPhone: string | null; resumeUrl: string | null; coverLetter: string | null;
  experienceYears: number | null; currentCtc: number | null; expectedCtc: number | null; noticePeriodDays: number | null;
  skills: string[]; education: string[]; status: ApplicationStatus; source: string; notes: string | null; rating: number | null;
  consentAt: string | null; createdAt: string; updatedAt: string; interviews?: Interview[];
}
export interface Dashboard {
  overview: { totalJobs: number; openJobs: number; totalApplications: number; activeInterviews: number };
  jobsByStatus: Record<JobStatus, number>; applicationsByStatus: Record<ApplicationStatus, number>;
}
export interface JobOptions { departments: Ref[]; locations: Ref[]; grades: Ref[]; careersSlug: string }
type Page<T> = { items: T[]; total: number; page: number; pageSize: number };

const send = (method: "POST" | "PATCH", body?: object) => ({ method, body });

export const recruitment = {
  dashboard: () => api<Dashboard>("/hr-recruitment/dashboard"),
  options: () => api<JobOptions>("/hr-recruitment/options"),
  jobs: (query: { status?: string; q?: string; page: number; pageSize: number }) => api<Page<Job>>("/hr-recruitment/jobs", { query }),
  saveJob: (id: string | null, body: object) => api<{ job: Job }>(id ? `/hr-recruitment/jobs/${id}` : "/hr-recruitment/jobs", send(id ? "PATCH" : "POST", body)),
  moveJob: (id: string, status: JobStatus) => api<{ job: Job }>(`/hr-recruitment/jobs/${id}/status`, send("POST", { status })),
  cancelJob: (id: string) => api<{ job: Job }>(`/hr-recruitment/jobs/${id}/cancel`, send("POST", {})),
  applications: (query: { jobId?: string; status?: string; q?: string; page: number; pageSize: number }) => api<Page<Application>>("/hr-recruitment/applications", { query }),
  application: (id: string) => api<{ application: Application }>(`/hr-recruitment/applications/${id}`),
  addApplication: (body: object) => api<{ application: Application }>("/hr-recruitment/applications", send("POST", body)),
  updateApplication: (id: string, body: object) => api<{ application: Application }>(`/hr-recruitment/applications/${id}`, send("PATCH", body)),
  schedule: (applicationId: string, body: object) => api<{ interview: Interview }>(`/hr-recruitment/applications/${applicationId}/interviews`, send("POST", body)),
  updateInterview: (id: string, body: object) => api<{ interview: Interview }>(`/hr-recruitment/interviews/${id}`, send("PATCH", body)),
};

/* ------------------------------------------------------ public careers page */

export interface PublicJob {
  id: string; code: string; title: string; department: string; location: string | null; employmentType: JobType;
  experienceMin: number; experienceMax: number | null; salaryMin: number | null; salaryMax: number | null; vacancies: number;
  skills: string[]; postedAt: string | null; closesAt: string | null;
  description?: string | null; requirements?: string | null; responsibilities?: string | null;
}
export interface CareersPage { company: { name: string; logoUrl: string | null }; jobs: PublicJob[] }

export class CareersError extends Error {
  constructor(readonly status: number, message: string, readonly field?: string) { super(message); }
}

/** Plain fetch, with no session: the careers page is for people who are not signed in. */
async function publicCall<T>(path: string, init?: { method: "POST"; body: object }): Promise<T> {
  const res = await fetch(`${API_BASE_URL}/careers${path}`, {
    method: init?.method ?? "GET", credentials: "omit", cache: "no-store",
    headers: init ? { "content-type": "application/json" } : undefined, body: init ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = res.status === 429 ? "Too many tries. Please wait a minute and try again." : typeof data.message === "string" ? data.message.replace(/^[a-zA-Z.]+: /, "") : "Something went wrong. Please try again.";
    throw new CareersError(res.status, message, typeof data.field === "string" ? data.field : undefined);
  }
  return data as T;
}
export const careers = {
  page: (slug: string) => publicCall<CareersPage>(`/${encodeURIComponent(slug)}`),
  job: (slug: string, id: string) => publicCall<{ job: PublicJob }>(`/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(id)}`),
  apply: (slug: string, id: string, body: object) => publicCall<{ received: true }>(`/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(id)}/apply`, { method: "POST", body }),
};

/* ---------------------------------------------------------------- display */

/** "2–5 years", "3+ years", "Freshers welcome". */
export function experienceText(min: number, max: number | null) {
  if (max === null) return min === 0 ? "Freshers welcome" : `${min}+ years`;
  if (max === min) return `${min} year${min === 1 ? "" : "s"}`;
  return `${min}–${max} years`;
}

/** HRMS's careers page: lakhs from ₹1 lakh up, otherwise thousands. Yearly. */
export function lakhs(amount: number) {
  if (amount >= 100000) return `${Number((amount / 100000).toFixed(2))} L`;
  return `${Number((amount / 1000).toFixed(1))} K`;
}
export function salaryText(min: number | null, max: number | null) {
  if (!min && !max) return null;
  if (min && max) return min === max ? `₹${lakhs(min)} a year` : `₹${lakhs(min)} – ₹${lakhs(max)} a year`;
  return min ? `From ₹${lakhs(min)} a year` : `Up to ₹${lakhs(max!)} a year`;
}

/** Text to a clean list, as the server keeps skills (comma or line) and education (one a line: "B.Pharm, 2021"). */
export function splitList(text: string, max: number, linesOnly = false) {
  return [...new Set(text.split(linesOnly ? /\n/ : /[\n,]/).map((s) => s.trim()).filter(Boolean))].slice(0, max);
}
