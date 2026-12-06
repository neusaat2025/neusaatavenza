/** Client for offers, onboarding and exits (`apps/api/src/routes/hr-lifecycle.ts`). */
import { api } from "./apiClient";

type Tone = "neutral" | "info" | "warning" | "brand" | "success" | "danger";
interface Ref { id: string; name: string }
type Page<T> = { items: T[]; total: number; page: number; pageSize: number };
const send = (method: "POST" | "PATCH" | "PUT", body?: object) => ({ method, body: body ?? {} });

/* ------------------------------------------------------------------ offers */

export type OfferStatus = "draft" | "sent" | "accepted" | "rejected" | "revoked" | "expired";
export const OFFER_STATUSES: OfferStatus[] = ["draft", "sent", "accepted", "rejected", "expired", "revoked"];
export const OFFER_LABEL: Record<OfferStatus, string> = { draft: "Draft", sent: "Sent", accepted: "Accepted", rejected: "Declined", revoked: "Revoked", expired: "Expired" };
export const OFFER_TONE: Record<OfferStatus, Tone> = { draft: "neutral", sent: "info", accepted: "success", rejected: "danger", revoked: "danger", expired: "warning" };

export interface Offer {
  id: string; candidateName: string; candidateEmail: string; position: string; department: Ref | null;
  application: { id: string; status: string; job: { id: string; code: string; title: string } } | null;
  status: OfferStatus; offeredCtc: number; currency: string; joiningDate: string | null; expiryDate: string | null; pastExpiry: boolean;
  ctcBreakdown: Record<string, number>; termsConditions: string | null; sentAt: string | null; respondedAt: string | null; revokedAt: string | null;
  onboarding: { id: string; stage: OnboardingStage; status: OnboardingStatus } | null; createdAt: string;
}

export const offers = {
  list: (query: { status?: string; q?: string; page: number; pageSize: number }) => api<Page<Offer> & { byStatus: Record<OfferStatus, number> }>("/hr-offers", { query }),
  get: (id: string) => api<{ offer: Offer }>(`/hr-offers/${id}`),
  save: (id: string | null, body: object) => api<{ offer: Offer }>(id ? `/hr-offers/${id}` : "/hr-offers", send(id ? "PATCH" : "POST", body)),
  send: (id: string) => api<{ offer: Offer }>(`/hr-offers/${id}/send`, send("POST")),
  respond: (id: string, response: "accepted" | "rejected") => api<{ offer: Offer }>(`/hr-offers/${id}/response`, send("POST", { response })),
  expire: (id: string) => api<{ offer: Offer }>(`/hr-offers/${id}/expire`, send("POST")),
  revoke: (id: string) => api<{ offer: Offer }>(`/hr-offers/${id}/revoke`, send("POST")),
};

/** "Basic: 210000" a line, to HRMS's breakdown of yearly amounts. Returns the bad line, if any. */
export function parseBreakdown(text: string): { value: Record<string, number> } | { error: string } {
  const value: Record<string, number> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(.+?)\s*[:=]\s*₹?\s*([0-9][0-9,]*(\.[0-9]{1,2})?)$/.exec(line);
    if (!m) return { error: `Write each line as "Component: amount": ${line}` };
    value[m[1]!.trim()] = Number(m[2]!.replace(/,/g, ""));
  }
  return { value };
}
export const breakdownText = (b: Record<string, number>) => Object.entries(b).map(([k, v]) => `${k}: ${v}`).join("\n");
export const breakdownTotal = (b: Record<string, number>) => Math.round(Object.values(b).reduce((t, n) => t + n, 0) * 100) / 100;

/* -------------------------------------------------------------- onboarding */

export type OnboardingStage = "offer_sent" | "offer_accepted" | "documents" | "verification" | "orientation" | "complete";
export type OnboardingStatus = "pending" | "in_progress" | "completed" | "cancelled";
export const STAGES: OnboardingStage[] = ["offer_sent", "offer_accepted", "documents", "verification", "orientation", "complete"];
export const STAGE_LABEL: Record<OnboardingStage, string> = {
  offer_sent: "Offer sent", offer_accepted: "Offer accepted", documents: "Documents", verification: "Verification", orientation: "Orientation", complete: "Complete",
};
export const ONBOARDING_STATUS_LABEL: Record<OnboardingStatus, string> = { pending: "Pending", in_progress: "In progress", completed: "Completed", cancelled: "Cancelled" };
export const ONBOARDING_TONE: Record<OnboardingStatus, Tone> = { pending: "neutral", in_progress: "info", completed: "success", cancelled: "danger" };
export const nextStage = (s: OnboardingStage) => STAGES[STAGES.indexOf(s) + 1] ?? null;

export interface Onboarding {
  id: string; candidateName: string; candidateEmail: string; position: string; department: Ref | null; stage: OnboardingStage; status: OnboardingStatus;
  startDate: string | null; expectedJoining: string | null; actualJoining: string | null; buddy: Ref | null;
  employee: { id: string; name: string; employeeCode: string | null } | null; offer: { id: string; offeredCtc: number; status: OfferStatus } | null;
  notes: string | null; checklist: { item: string; done: boolean }[]; completedAt: string | null; createdAt: string;
}

export const onboarding = {
  list: (query: { status?: string; q?: string; page: number; pageSize: number }) =>
    api<Page<Onboarding> & { byStatus: Record<OnboardingStatus, number>; openByStage: Record<OnboardingStage, number> }>("/hr-onboarding", { query }),
  get: (id: string) => api<{ onboarding: Onboarding }>(`/hr-onboarding/${id}`),
  create: (body: object) => api<{ onboarding: Onboarding }>("/hr-onboarding", send("POST", body)),
  update: (id: string, body: object) => api<{ onboarding: Onboarding }>(`/hr-onboarding/${id}`, send("PATCH", body)),
  advance: (id: string) => api<{ onboarding: Onboarding }>(`/hr-onboarding/${id}/advance`, send("POST")),
  cancel: (id: string) => api<{ onboarding: Onboarding }>(`/hr-onboarding/${id}/cancel`, send("POST")),
};

/* ------------------------------------------------------------------- exits */

export type ExitType = "resignation" | "termination" | "retirement" | "contract_end" | "mutual";
export type ExitStatus = "initiated" | "in_progress" | "completed" | "cancelled";
export const EXIT_TYPE_LABEL: Record<ExitType, string> = { resignation: "Resignation", termination: "Termination", retirement: "Retirement", contract_end: "Contract end", mutual: "Mutual separation" };
export const EXIT_STATUS_LABEL: Record<ExitStatus, string> = { initiated: "Initiated", in_progress: "In progress", completed: "Completed", cancelled: "Cancelled" };
export const EXIT_TONE: Record<ExitStatus, Tone> = { initiated: "neutral", in_progress: "info", completed: "success", cancelled: "danger" };
export const CLEARANCES = [
  ["clearanceHr", "HR"], ["clearanceIt", "IT"], ["clearanceFinance", "Finance"], ["clearanceAdmin", "Admin"], ["clearanceManager", "Manager"],
] as const;
export type ClearanceKey = (typeof CLEARANCES)[number][0];
export const FNF_LABEL = { pending: "Pending", processing: "Processing", paid: "Paid" } as const;
export type FnfStatus = keyof typeof FNF_LABEL;

export interface Exit extends Record<ClearanceKey, boolean> {
  id: string; exitType: ExitType; status: ExitStatus;
  employee: { id: string; name: string; designation: string | null; manager: Ref | null; employeeCode: string | null; department: string | null; employmentStatus: string | null };
  resignationDate: string | null; lastWorkingDate: string | null; noticePeriodDays: number; noticePeriodWaived: boolean; reason: string | null;
  assetsReturned: string[]; fnfStatus: FnfStatus; fnfAmount: number | null; fnfProcessedAt: string | null;
  exitInterviewDone: boolean; experienceLetterSent: boolean; experienceLetterDate: string | null; relievingDate: string | null; completedAt: string | null; createdAt: string;
  exitInterview: { interviewer: Ref | null; interviewDate: string | null; overallRating: number | null; reasonForLeaving: string | null; feedback: string | null; wouldRejoin: boolean | null; suggestions: string | null } | null;
}
export const clearancesDone = (e: Exit) => CLEARANCES.filter(([k]) => e[k]).length;

export const exits = {
  list: (query: { status?: string; exitType?: string; q?: string; page: number; pageSize: number }) => api<Page<Exit> & { byStatus: Record<ExitStatus, number> }>("/hr-offboarding", { query }),
  get: (id: string) => api<{ offboarding: Exit }>(`/hr-offboarding/${id}`),
  start: (body: object) => api<{ offboarding: Exit }>("/hr-offboarding", send("POST", body)),
  update: (id: string, body: object) => api<{ offboarding: Exit }>(`/hr-offboarding/${id}`, send("PATCH", body)),
  interview: (id: string, body: object) => api<{ offboarding: Exit }>(`/hr-offboarding/${id}/exit-interview`, send("PUT", body)),
  complete: (id: string) => api<{ offboarding: Exit; employment: { to?: string; movedReports?: number; unchanged?: true } }>(`/hr-offboarding/${id}/complete`, send("POST")),
  cancel: (id: string) => api<{ offboarding: Exit }>(`/hr-offboarding/${id}/cancel`, send("POST")),
};

/* ----------------------------------------------------------------- options */

export interface Person { id: string; name: string; designation: string | null; employeeCode: string | null }
export type LifecycleModule = "hr-offers" | "hr-onboarding" | "hr-offboarding" | "hr-licences";
/** Departments and a people search, served by each module so its HR role is enough. */
export const lifecycleOptions = (module: LifecycleModule, q?: string, employed = false) =>
  api<{ departments: Ref[]; people: Person[] }>(`/${module}/options`, { query: { q: q || undefined, employed: employed ? "true" : undefined } });
