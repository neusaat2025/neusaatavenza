/**
 * Real API layer — proxies the Fastify backend at NEXT_PUBLIC_API_URL.
 * Function signatures and exported types are stable: UI components consume
 * these without knowing whether data comes from a mock or the real API.
 */
import type { TravelDiagnostics } from "./travelSummary";
import type { RepPresence } from "./repPresence";
import type { PendingClientChange } from "./clientApproval";
import { api, apiForm, apiBlob, ApiError, API_BASE_URL, ensureAccessToken } from "./apiClient";

/* -------------------------------------------------------------------------- */
/*  Types — locked contract used by existing UI components                    */
/* -------------------------------------------------------------------------- */

export interface DashboardStats {
  visitsToday: number;
  visitsTodayDelta: number;
  visitsMonth: number;
  /**
   * Absent by design: `/dashboard/stats` returns a 7-day daily series and
   * nothing from the previous month, so a month-over-month change cannot be
   * computed. This used to reuse the daily visits delta, which described the
   * last week while sitting under a month total.
   */
  visitsMonthDelta?: number;
  activeReps: number;
  activeRepsDelta: number;
  pendingDcrs: number;
  pendingDcrsDelta: number;
  sparkVisits: number[];
  sparkVisitsMonth: number[];
  sparkActiveReps: number[];
  sparkPendingDcrs: number[];
  /** Whose numbers these are: the caller, their team, or the whole tenant. */
  scope: "self" | "team" | "tenant";
  /** Decision queue. All zero for a rep, who approves nothing. */
  approvals: { dcrs: number; expenses: number; tourPlans: number; total: number };
  /** Today's round plus attendance (field days open right now). */
  today: { planned: number; completed: number; onDuty: number; workType: string | null; planStatus: string;
    plannedTotal: number; plannedCompleted: number; plannedRemaining: number; additionalCompleted: number; attendanceRequired: boolean };
}

export interface Doctor {
  qualification?: string | null;
  id: string;
  name: string;
  specialty?: string;
  city?: string;
  district?: string | null;
  state?: string | null;
  pincode?: string | null;
  /** Territory master reference; null on rows predating the master. */
  territoryId?: string | null;
  headquarter?: ClientOrgUnitRef | null;
  orgPlacement?: ClientOrgPlacement;
  hospital: string;
  address?: string;
  latitude?: number | null;
  longitude?: number | null;
  geofenceRadiusMeters?: number | null;
  potential: "A" | "B" | "C";
  lastVisit: string;
  dateOfBirth?: string | null;
  anniversary?: string | null;
}

export interface Visit {
  id: string;
  doctor: string;
  rep: string;
  city: string;
  scheduledAt: string;
  date: string;
  time: string;
  status: "planned" | "in_progress" | "completed" | "missed";
  /** Doctor / chemist / stockist / farm — so the list stops calling every
   *  visit a doctor visit. */
  entityType: "doctor" | "chemist" | "stockist" | "farm";
  entityCode: string | null;
}

export interface Dcr {
  id: string;
  rep: string;
  repId: string;
  date: string;
  visits: number;
  /** `hold` remains only for rolling-deployment compatibility. */
  status: "draft" | "submitted" | "approved" | "rejected" | "hold";
  doctorName: string | null;
  specialty: string | null;
  /** Set when the rep did not submit the day and it was submitted the next morning. */
  autoSubmittedAt?: string | null;
  submissionDueAt?: string | null;
  submissionSource?: "manual" | "automatic" | null;
  workflowVersion: number;
  integrityReviewRequired: boolean;
  currentApproverId: string | null;
  currentReviewer: { id: string; name: string } | null;
  assignmentState: "assigned" | "unassigned" | "not_applicable";
  allowedActions: Array<"submit" | "approve" | "reject" | "reassign" | "approve_amendment" | "reject_amendment">;
}

export interface DcrListResult {
  items: Dcr[];
  total: number;
  page: number;
  totalPages: number;
}

export const EXPENSE_CATEGORIES = ["travel_fares", "meals", "lodging", "samples", "entertainment", "misc"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export interface Expense {
  id: string;
  repId: string;
  rep: string;
  visitId?: string | null;
  doctorName?: string | null;
  city?: string | null;
  category: string;
  amount: number;
  date: string;
  status: "submitted" | "approved" | "rejected" | "withdrawn";
  notes?: string | null;
  approverComment?: string | null;
  receiptUrl?: string | null;
  submittedAt?: string;
  approvalRevision?: number;
  withdrawalReason?: string | null;
  currentApproverId?: string | null;
  payrollStatus?:{status:string;lastErrorCode:string|null;financialState:unknown}|null;
  /** Built-in payroll: in a payslip, paid separately, or held for HR set-up. */
  payment?:{state:'held'|'waiting'|'in_payroll'|'paid';label:string;amount:number;month:number|null;year:number|null;paidAt:string|null}|null;
  approvalRoute?: {policyVersion:number;stages:{stage:string;userId:string;name:string}[]}|null;
  approvalStage?:number;
  approvalVersion?:number;
  approvalHistory?:{revision:number;action:string;stages:string[];actorId:string;at:string;comment:string|null}[];
}

export interface ExpenseListResult {
  items: Expense[];
  total: number;
  page: number;
  totalPages: number;
}

export interface Activity {
  id: string;
  who: string;
  what: string;
  when: string;
}

export interface Insight {
  id: string;
  title: string;
  body: string;
  tag: "growth" | "risk" | "opportunity";
}

export interface AlertItem {
  id: string;
  type: string;
  severity: "critical" | "warning" | "info";
  title: string;
  body: string;
  entityId: string | null;
  isRead: boolean;
  createdAt: string;
  deepLink?: string | null;
}

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                   */
/* -------------------------------------------------------------------------- */

function relTime(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const ts = new Date(d).getTime();
  const diff = Math.max(0, Date.now() - ts);
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const days = Math.floor(h / 24);
  return `${days}d ago`;
}

function isoDate(d: Date | string): string {
  return new Date(d).toISOString().slice(0, 10);
}

function hhmm(d: Date | string): string {
  const dt = new Date(d);
  return dt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
}

function trendDelta(arr: number[]): number {
  if (arr.length < 2) return 0;
  const first = arr[0] ?? 0;
  const last = arr[arr.length - 1] ?? 0;
  if (first === 0) return last > 0 ? 100 : 0;
  return Math.round(((last - first) / first) * 100);
}

/* -------------------------------------------------------------------------- */
/*  Dashboard                                                                 */
/* -------------------------------------------------------------------------- */

interface StatsApi {
  todayVisits: number;
  monthVisits: number;
  activeReps: number;
  pendingDCRs: number;
  scope?: "self" | "team" | "tenant";
  approvals?: { dcrs: number; expenses: number; tourPlans: number; total: number };
  today?: { planned: number; completed: number; onDuty: number };
  sparklines: { visits: number[]; expenses: number[]; repActivity: number[]; dcrActivity: number[] };
}

export async function fetchDashboardStats(): Promise<DashboardStats> {
  const s = await api<StatsApi>("/dashboard/stats");
  const sparkVisits = s.sparklines.visits;
  return {
    visitsToday: s.todayVisits,
    visitsTodayDelta: trendDelta(sparkVisits),
    visitsMonth: s.monthVisits,
    activeReps: s.activeReps,
    activeRepsDelta: trendDelta(s.sparklines.repActivity),
    pendingDcrs: s.pendingDCRs,
    pendingDcrsDelta: trendDelta(s.sparklines.dcrActivity),
    sparkVisits,
    sparkVisitsMonth: sparkVisits,
    sparkActiveReps: s.sparklines.repActivity,
    sparkPendingDcrs: s.sparklines.dcrActivity,
    // An older API build omits these; `self` with empty queues renders as
    // "nothing pending" rather than breaking the page.
    scope: s.scope ?? "self",
    approvals: s.approvals ?? { dcrs: 0, expenses: 0, tourPlans: 0, total: 0 },
    today: {
      planned: 0,
      completed: 0,
      onDuty: 0,
      workType: null,
      planStatus: "none",
      plannedTotal: 0,
      plannedCompleted: 0,
      plannedRemaining: 0,
      additionalCompleted: 0,
      attendanceRequired: false,
      ...(s.today ?? {}),
    },
  };
}

interface ActivityApi { id: string; who: string; what: string; where: string; at: string }
export async function fetchActivity(): Promise<Activity[]> {
  const items = await api<ActivityApi[]>("/dashboard/activity");
  return items.map((a) => ({ id: a.id, who: a.who, what: a.what, when: a.at }));
}

interface UpcomingApi {
  id: string;
  doctor: string;
  specialty: string;
  city: string;
  rep: string;
  scheduledAt: string;
  status: Visit["status"];
}
export async function fetchUpcomingVisits(): Promise<Visit[]> {
  const items = await api<UpcomingApi[]>("/dashboard/upcoming");
  return items.map((v) => ({
    id: v.id,
    doctor: v.doctor,
    // `/dashboard/upcoming` does not return an entity type. Defaulting rather
    // than inventing one; the dashboard shows a name, not a type badge.
    entityType: "doctor" as const,
    entityCode: null,
    rep: v.rep,
    city: v.city,
    scheduledAt: v.scheduledAt,
    date: fmtVisitDate(v.scheduledAt),
    time: hhmm(v.scheduledAt),
    status: v.status,
  }));
}

/* -------------------------------------------------------------------------- */
/*  Doctors                                                                   */
/* -------------------------------------------------------------------------- */

interface DoctorApi {
  id: string;
  name: string;
  specialty: string;
  hospital: string | null;
  city: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  tier: "A" | "B" | "C";
  lastVisitAt: string | null;
  dateOfBirth?: string | null;
  anniversary?: string | null;
  territoryId?: string | null;
  headquarter?: ClientOrgUnitRef | null;
  orgPlacement?: ClientOrgPlacement;
}
interface ListApi<T> { items: T[]; page: number; limit: number; total: number; totalPages: number; summary?: VisitSummary }

function mapDoctorApi(d: DoctorApi): Doctor {
  return {
    id: d.id,
    name: d.name,
    specialty: d.specialty,
    city: d.city,
    hospital: d.hospital ?? "—",
    address: d.address ?? undefined,
    latitude: d.latitude ?? null,
    longitude: d.longitude ?? null,
    potential: d.tier,
    lastVisit: d.lastVisitAt ? isoDate(d.lastVisitAt) : "—",
    dateOfBirth: d.dateOfBirth ?? null,
    anniversary: d.anniversary ?? null,
    territoryId: d.territoryId ?? null,
    headquarter: d.headquarter ?? null,
    orgPlacement: d.orgPlacement,
  };
}

export async function fetchDoctors(): Promise<Doctor[]> {
  const data = await api<ListApi<DoctorApi>>("/doctors", { query: { limit: 100 } });
  return data.items.map(mapDoctorApi);
}

export interface DoctorListResult { items: Doctor[]; total: number; page: number; totalPages: number }

export async function fetchDoctorList(params?: {
  page?: number;
  limit?: number;
  search?: string;
  tier?: "A" | "B" | "C";
  /**
   * Sent as `speciality` — note the spelling. `GET /doctors` validates
   * `speciality` (British) while the doctor record's own field is `specialty`
   * (American), so the two are deliberately not the same string.
   */
  specialty?: string;
  /** Only clients with no map location yet. */
  location?: "missing";
  headquarterId?: string;
  routeId?: string;
  areaId?: string;
}): Promise<DoctorListResult> {
  const data = await api<ListApi<DoctorApi>>("/doctors", {
    query: {
      page: params?.page ?? 1,
      limit: params?.limit ?? 25,
      ...(params?.search ? { search: params.search } : {}),
      ...(params?.tier ? { tier: params.tier } : {}),
      ...(params?.specialty ? { speciality: params.specialty } : {}),
      ...(params?.location ? { location: params.location } : {}),
      ...(params?.headquarterId ? { headquarterId: params.headquarterId } : {}),
      ...(params?.routeId ? { routeId: params.routeId } : {}),
      ...(params?.areaId ? { areaId: params.areaId } : {}),
    },
  });
  return { items: data.items.map(mapDoctorApi), total: data.total, page: data.page, totalPages: data.totalPages };
}

export async function fetchOperationalClientOptions(type: "doctor" | "chemist" | "stockist" | "farm", search?: string, territoryId?: string): Promise<{ items: Doctor[] }> {
  return api<{ items: Doctor[] }>("/clients/options", { query: { type, scope: "operational", ...(search ? { search } : {}), ...(territoryId ? { territoryId } : {}), limit: 100 } });
}

export interface CreateDoctorInput {
  validationVersion?: 2;
  name?: string;
  salutation?: "mr" | "mrs" | "miss" | "dr";
  firstName?: string;
  lastName?: string;
  specialty?: string;
  qualification?: string;
  gender?: "male" | "female" | "other";
  email?: string;
  city?: string;
  /** Required by the API: must be a Territory id from the master. */
  territoryId?: string;
  orgPlacement?: ClientOrgPlacementInput;
  hospital?: string;
  address?: string;
  street1?: string;
  street2?: string;
  landmark?: string;
  taluk?: string;
  district?: string;
  state?: string;
  pincode?: string;
  headquarter?: string;
  territory?: string;
  division?: "human" | "veterinary";
  doctorType?: "prescriber" | "non_prescriber";
  category?: "A" | "B" | "C";
  expectedBusiness?: string;
  phone?: string;
  latitude?: number;
  longitude?: number;
  geofenceRadiusMeters?: number;
  tier?: "A" | "B" | "C";
  dateOfBirth?: string | null;
  anniversary?: string | null;
}

export async function createDoctor(input: CreateDoctorInput): Promise<{ id: string } | PendingClientChange> {
  return api<{ id: string }>("/doctors", { method: "POST", body: input });
}

export async function bulkCreateDoctors(
  rows: Array<Partial<CreateDoctorInput> & { firstName?: string; name?: string }>,
): Promise<{ created: number; failed: number; results: Array<{ index: number; status: string; id?: string; error?: string }> }> {
  return api("/doctors/bulk", { method: "POST", body: { rows } });
}

export async function updateDoctor(id: string, input: Partial<CreateDoctorInput>): Promise<void | PendingClientChange> {
  return api(`/doctors/${id}`, { method: "PATCH", body: input });
}

export async function deleteDoctor(id: string): Promise<void> {
  await api(`/doctors/${id}`, { method: "DELETE" });
}

/* -------------------------------------------------------------------------- */
/*  Doctor celebrations (birthdays / anniversaries)                          */
/* -------------------------------------------------------------------------- */

export interface Celebration {
  doctorId: string;
  name: string;
  specialty: string;
  city: string;
  type: "birthday" | "anniversary";
  date: string;
  inDays: number;
}

export async function fetchCelebrations(within = 7): Promise<Celebration[]> {
  const data = await api<{ within: number; items: Celebration[] }>("/doctors/celebrations", {
    query: { within },
  });
  return data.items;
}

/* -------------------------------------------------------------------------- */
/*  Visits                                                                    */
/* -------------------------------------------------------------------------- */

interface VisitApi {
  id: string;
  /** Whichever entity the visit points at, whatever its type. Superseded by
   *  `targetName`, kept because it is still populated for back-compat. */
  doctorName: string;
  targetName?: string;
  targetType?: Visit["entityType"];
  targetCode?: string | null;
  visitType?: Visit["entityType"];
  repName: string;
  city: string;
  scheduledAt: string;
  status: Visit["status"];
}
function fmtVisitDate(d: Date | string): string {
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export interface VisitSummary {
  total: number; planned: number; in_progress: number; completed: number; missed: number;
}
export interface VisitListResult {
  items: Visit[]; total: number; page: number; totalPages: number;
  /** Grouped over the same filters as the rows, so the two cannot disagree. */
  summary?: VisitSummary;
}

export async function fetchVisits(): Promise<Visit[]> {
  const data = await api<ListApi<VisitApi>>("/visits", { query: { limit: 100 } });
  return data.items.map((v) => ({
    id: v.id,
    doctor: v.targetName ?? v.doctorName,
    entityType: v.targetType ?? v.visitType ?? "doctor",
    entityCode: v.targetCode ?? null,
    rep: v.repName,
    city: v.city,
    scheduledAt: v.scheduledAt,
    date: fmtVisitDate(v.scheduledAt),
    time: hhmm(v.scheduledAt),
    status: v.status,
  }));
}

/**
 * Every filter goes to the server.
 *
 * The Visits page used to fetch a page and then `Array.filter` it in the
 * browser, so a status or city filter only ever searched the rows already
 * loaded — 20 of 76 — and reported the rest as absent.
 */
export async function fetchVisitList(params?: {
  page?: number;
  limit?: number;
  from?: string;
  to?: string;
  status?: string;
  visitType?: string;
  entityId?: string;
  city?: string;
  q?: string;
  mrId?: string;
}): Promise<VisitListResult> {
  const data = await api<ListApi<VisitApi>>("/visits", {
    query: {
      page: params?.page ?? 1,
      limit: params?.limit ?? 20,
      ...(params?.from ? { from: params.from } : {}),
      ...(params?.to ? { to: params.to } : {}),
      ...(params?.status ? { status: params.status } : {}),
      ...(params?.visitType ? { visitType: params.visitType } : {}),
      ...(params?.entityId ? { entityId: params.entityId } : {}),
      ...(params?.city ? { city: params.city } : {}),
      ...(params?.q ? { q: params.q } : {}),
      ...(params?.mrId ? { mrId: params.mrId } : {}),
    },
  });
  return {
    items: data.items.map((v) => ({
      id: v.id,
      // `targetName` where the API offers it: `doctorName` carries whichever
      // entity the visit points at, which is why chemist, farm and stockist
      // calls all read as doctor visits.
      doctor: v.targetName ?? v.doctorName,
      entityType: v.targetType ?? v.visitType ?? "doctor",
      entityCode: v.targetCode ?? null,
      rep: v.repName,
      city: v.city,
      scheduledAt: v.scheduledAt,
      date: fmtVisitDate(v.scheduledAt),
      time: hhmm(v.scheduledAt),
      status: v.status,
    })),
    total: data.total,
    page: data.page,
    totalPages: data.totalPages,
    summary: data.summary,
  };
}

export interface CreateVisitInput {
  visitType?: "doctor" | "chemist" | "stockist" | "farm";
  doctorId?: string;
  chemistId?: string;
  stockistId?: string;
  farmId?: string;
  scheduledAt: string;
  notes?: string;
}

export async function createVisit(input: CreateVisitInput): Promise<{ id: string }> {
  return api<{ id: string }>("/visits", { method: "POST", body: input });
}

export async function updateVisit(
  id: string,
  data: { doctorId?: string; scheduledAt?: string; notes?: string | null },
): Promise<{ id: string }> {
  return api<{ id: string }>(`/visits/${id}`, { method: "PATCH", body: data });
}

export async function deleteVisit(id: string): Promise<void> {
  await api<void>(`/visits/${id}`, { method: "DELETE" });
}

export interface VisitDetail {
  id: string;
  scheduledAt: string;
  completedAt: string | null;
  status: Visit["status"];
  notes: string | null;
  latitude: number | null;
  longitude: number | null;
  feedbackScore: number | null;
  doctor: {
    id: string;
    name: string;
    specialty: string;
    city: string;
    hospital: string | null;
  };
  rep: {
    id: string;
    name: string;
    email: string;
  };
  accompaniedBy?: { id: string; name: string } | null;
  samples: Array<{
    id: string;
    quantity: number;
    unitSnapshot?: importProductUnits;
    product: { id: string; name: string; category?: string | null };
  }>;
  expenses: Array<{
    id: string;
    category: string;
    amount: number;
    status: string;
  }>;
  dcr: { id: string; date: string; status: Dcr["status"] } | null;
}

export async function fetchVisitDetail(id: string): Promise<VisitDetail> {
  return api<VisitDetail>(`/visits/${id}`);
}

/* -------------------------------------------------------------------------- */
/*  DCRs                                                                      */
/* -------------------------------------------------------------------------- */

interface DcrApiItem {
  id: string;
  date: string;
  repId: string;
  repName: string;
  status: Dcr["status"];
  visitsCount: number;
  doctorName: string | null;
  specialty: string | null;
  autoSubmittedAt?: string | null;
  submissionDueAt?: string | null;
  submissionSource?: "manual" | "automatic" | null;
  workflowVersion: number;
  integrityReviewRequired: boolean;
  currentApproverId: string | null;
  currentReviewer: { id: string; name: string } | null;
  assignmentState: "assigned" | "unassigned" | "not_applicable";
  allowedActions: Dcr["allowedActions"];
}

export async function fetchDcrs(params?: {
  status?: Dcr["status"];
  mrId?: string;
  doctorId?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
  scope?: "mine" | "assigned" | "team" | "unassigned";
}): Promise<DcrListResult> {
  const data = await api<ListApi<DcrApiItem>>("/dcr", {
    query: {
      limit: params?.limit ?? 20,
      page: params?.page ?? 1,
      ...(params?.status ? { status: params.status } : {}),
      ...(params?.mrId ? { mrId: params.mrId } : {}),
      ...(params?.doctorId ? { doctorId: params.doctorId } : {}),
      ...(params?.from ? { from: params.from } : {}),
      ...(params?.to ? { to: params.to } : {}),
      ...(params?.scope ? { scope: params.scope } : {}),
    },
  });
  return {
    items: data.items.map((d) => ({
      id: d.id,
      rep: d.repName,
      repId: d.repId,
      date: isoDate(d.date),
      visits: d.visitsCount,
      status: d.status,
      doctorName: d.doctorName ?? null,
      specialty: d.specialty ?? null,
      autoSubmittedAt: d.autoSubmittedAt ?? null,
      submissionDueAt: d.submissionDueAt ?? null,
      submissionSource: d.submissionSource ?? null,
      workflowVersion: d.workflowVersion,
      integrityReviewRequired: d.integrityReviewRequired,
      currentApproverId: d.currentApproverId,
      currentReviewer: d.currentReviewer,
      assignmentState: d.assignmentState,
      allowedActions: d.allowedActions,
    })),
    total: (data as any).total ?? data.items.length,
    page: (data as any).page ?? 1,
    totalPages: (data as any).totalPages ?? 1,
  };
}

/** One visit as the day view reports it — any entity type, not just doctors. */
export interface DcrDayVisit {
  id: string;
  targetType: "doctor" | "chemist" | "stockist" | "farm";
  targetId: string | null;
  targetName: string;
  targetCode: string | null;
  city: string | null;
  status: "planned" | "in_progress" | "completed" | "missed";
  scheduledAt: string;
  completedAt: string | null;
  durationMinutes: number | null;
  latitude: number | null;
  longitude: number | null;
  hasLocation: boolean;
  isPlanned: boolean;
  notes: string | null;
  sampleCount: number;
  expenseTotal: number;
  detailings: DcrDetailingRow[];
}

export interface DcrDetailingRow {
  id: string; visitId: string | null; targetType: string; targetId: string | null; targetName: string;
  assetId: string; assetTitle: string; productName: string | null; assetVersion: number;
  status: "presented" | "skipped"; source: "visit" | "standalone";
  classification: "planned" | "additional" | "repeat" | "standalone";
  occurredAt: string; secondsViewed: number; slidesViewed: number | null;
  reaction: string | null; skipReason: string | null;
}

/**
 * The day the report describes, derived server-side from the source records.
 *
 * The detail endpoint used to return only counts plus `visit` — the legacy
 * per-visit link, which is null on every day-level report. That is why this
 * screen rendered empty.
 */
export interface DcrDay {
  date: string;
  session: {
    id: string;
    checkInAt: string;
    checkOutAt: string | null;
    status: string;
    distanceKm: number;
    hasStartSelfie: boolean;
    hasEndSelfie: boolean;
    minutesWorked: number;
  } | null;
  counts: {
    plannedStops: number;
    visits: number;
    completed: number;
    completedPlanned?: number;
    completedAdditional?: number;
    missed: number;
    additional: number;
    notAttempted: number;
    byType: Record<string, { completed: number; missed: number; planned: number; total: number }>;
  };
  visits: DcrDayVisit[];
  integrity?: { reviewRequired: boolean; warningCount: number; maxFraudScore: number; warnings: Array<{ visitId: string; targetName: string; fraudScore: number; flags: string[]; clearedAt: string | null; clearReason: string | null }> };
  samples: Array<{ id: string; quantity: number; unitSnapshot?:importProductUnits; product: { id: string; name: string }; visitId: string }>;
  /**
   * Planned against given, per doctor and product — only the lines that differ.
   *
   * A read-model, not a stock movement: under "a plan is only a plan" the units
   * never left the territory shelf, so approving the DCR returns nothing. What
   * a reviewer needs is to see the difference.
   */
  sampleVariance?: Array<{
    unitSnapshot?: importProductUnits;
    doctorId: string;
    doctorName: string | null;
    productId: string;
    productName: string;
    planned: number;
    given: number;
    /** Negative means short of plan; positive means extra or unplanned. */
    difference: number;
  }>;
  detailingSummary?: { planned: number; plannedPresented: number; plannedSkipped: number;
    plannedUnresolved: number; additionalPresented: number; repeatedPresented: number; standalonePresented: number };
  detailings?: DcrDetailingRow[];
  detailingVariance?: Array<{ targetType: string; targetId: string; assetId: string; assetVersion: number;
    assetTitle: string; productName?: string | null; outcome: "presented" | "skipped" | "unresolved";
    sessionId: string | null; skipReason: string | null }>;
  rcpa: Array<{ id: string; brand: string; company: string; qtyPerMonth: number; source: string; visitId: string }>;
  orders: Array<{ id: string; status: string; createdAt: string; orderType?: "primary" | "secondary"; reference?: string; workDate?: string; customerType?: string; customer?: { id: string; name: string } | null; chemist: { id: string; name: string } | null }>;
  expenses: Array<{ id: string; category: string; amount: number; status: string; visitId: string | null }>;
  expenseTotal: number;
  events: Array<{ id: string; title: string; startsAt: string }>;
  /** What still needs attention before the day reads as finished. */
  gaps: string[];
}

export interface DcrDetail {
  id: string;
  date: string;
  createdAt: string;
  visitsCount: number;
  plannedCount: number;
  missedCount: number;
  approvedById: string | null;
  day: DcrDay;
  revision?: { number: number; kind: string; status: string; submittedAt: string | null; visitIds: string[]; detailingSessionIds: string[]; decidedById: string | null; decidedAt: string | null; decisionComment: string | null } | null;
  amendments?: Array<{ id: string; revision: number; status: string; visitIds: string[]; detailingSessionIds: string[]; submittedAt: string | null; currentApproverId: string | null; decidedById: string | null; decidedAt: string | null; decisionComment: string | null }>;
  postSubmissionActivity?: DcrDayVisit[];
  postSubmissionDetailings?: DcrDetailingRow[];
  status: Dcr["status"];
  isJointWork: boolean;
  jointWith: Array<{ id: string; name: string }>;
  hasDeviation: boolean;
  deviationReason: string | null;
  /** Who this report is waiting on, or null once decided. */
  currentApproverId: string | null;
  approverComment: string | null;
  approvedAt: string | null;
  /** Set when the rep did not submit the day and it was submitted the next morning. */
  autoSubmittedAt?: string | null;
  submissionDueAt?: string | null;
  submissionSource?: "manual" | "automatic" | null;
  workflowVersion: number;
  integrityReviewRequired: boolean;
  currentReviewer: { id: string; name: string } | null;
  assignmentState: "assigned" | "unassigned" | "not_applicable";
  allowedActions: Dcr["allowedActions"];
  blockingReason?: "FIELD_DAY_ACTIVE" | null;
  activeSession?: { sessionId: string; segmentId: string } | null;
  activeVisitId?: string | null;
  rep: { id: string; name: string };
  visit: {
    id: string;
    scheduledAt: string;
    completedAt: string | null;
    notes: string | null;
    latitude: number | null;
    longitude: number | null;
    doctor: { id: string; name: string; specialty: string; city: string };
    samples: Array<{ id: string; quantity: number; unitSnapshot?:importProductUnits; product: { id: string; name: string } }>;
    expenses: Array<{ id: string; category: string; amount: number; status: string }>;
  } | null;
}

export async function fetchDcrDetail(id: string): Promise<DcrDetail> {
  return api<DcrDetail>(`/dcr/${id}`);
}

export async function approveDcr(id: string, comment?: string, expectedWorkflowVersion?: number): Promise<void> {
  await api<unknown>(`/dcr/${id}/approve`, { method: "PATCH", body: { comment, expectedWorkflowVersion } });
}
export async function rejectDcr(id: string, comment?: string, expectedWorkflowVersion?: number): Promise<void> {
  await api<unknown>(`/dcr/${id}/reject`, { method: "PATCH", body: { comment, expectedWorkflowVersion } });
}
export async function submitDcr(id: string, expectedWorkflowVersion?: number): Promise<void> {
  await api<unknown>(`/dcr/${id}/submit`, { method: "PATCH", body: { expectedWorkflowVersion } });
}

export async function reassignDcr(id: string, reviewerId: string, reason: string, expectedWorkflowVersion: number): Promise<void> {
  await api<unknown>(`/dcr/${id}/reassign`, { method: "PATCH", body: { reviewerId, reason, expectedWorkflowVersion } });
}

export async function fetchDcrReviewers(): Promise<Array<{ id: string; name: string; designation: string | null }>> {
  const result = await api<{ items: Array<{ id: string; name: string; designation: string | null }> }>("/dcr/reviewers");
  return result.items;
}
export async function submitDcrAmendment(id: string, revision: number): Promise<void> {
  await api<unknown>(`/dcr/${id}/amendments/${revision}/submit`, { method: "PATCH" });
}
export async function approveDcrAmendment(id: string, revision: number, comment?: string): Promise<void> {
  await api<unknown>(`/dcr/${id}/amendments/${revision}/approve`, { method: "PATCH", body: { comment } });
}
export async function rejectDcrAmendment(id: string, revision: number, comment?: string): Promise<void> {
  await api<unknown>(`/dcr/${id}/amendments/${revision}/reject`, { method: "PATCH", body: { comment } });
}
export async function editDcr(id: string, data: {
  visitsCount?: number;
  isJointWork?: boolean;
  jointWithIds?: string[];
  hasDeviation?: boolean;
  deviationReason?: string | null;
}): Promise<void> {
  await api<unknown>(`/dcr/${id}`, { method: "PATCH", body: data });
}
export async function bulkApproveDcrs(dcrIds: string[]): Promise<{ count: number }> {
  return api<{ count: number }>("/dcr/bulk-approve", { method: "PATCH", body: { dcrIds } });
}
export async function bulkRejectDcrs(dcrIds: string[], comment?: string): Promise<{ count: number }> {
  return api<{ count: number }>("/dcr/bulk-reject", { method: "PATCH", body: { dcrIds, comment } });
}

/* -------------------------------------------------------------------------- */
/*  Expenses                                                                  */
/* -------------------------------------------------------------------------- */

interface ExpenseApi {
  id: string;
  repId: string;
  repName: string;
  visitId?: string | null;
  doctorName?: string | null;
  city?: string | null;
  category: string;
  amount: number;
  date: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  notes?: string | null;
  approverComment?: string | null;
  receiptUrl?: string | null;
  submittedAt?: string;
  approvalRevision?: number;
  withdrawalReason?: string | null;
  currentApproverId?: string | null;
  payrollStatus?:{status:string;lastErrorCode:string|null;financialState:unknown}|null;
  /** Built-in payroll: in a payslip, paid separately, or held for HR set-up. */
  payment?:{state:'held'|'waiting'|'in_payroll'|'paid';label:string;amount:number;month:number|null;year:number|null;paidAt:string|null}|null;
  approvalRoute?: {policyVersion:number;stages:{stage:string;userId:string;name:string}[]}|null;
  approvalStage?:number;
  approvalVersion?:number;
  approvalHistory?:{revision:number;action:string;stages:string[];actorId:string;at:string;comment:string|null}[];
}
function mapExpense(e: ExpenseApi): Expense {
  return {
    id: e.id,
    repId: e.repId,
    rep: e.repName,
    visitId: e.visitId ?? null,
    doctorName: e.doctorName ?? null,
    city: e.city ?? null,
    category: e.category.charAt(0).toUpperCase() + e.category.slice(1),
    amount: e.amount,
    date: isoDate(e.date),
    status: e.status === "pending" ? "submitted" : e.status,
    notes: e.notes ?? null,
    approverComment: e.approverComment ?? null,
    receiptUrl: e.receiptUrl ?? null,
    submittedAt: e.submittedAt,
    approvalRevision: e.approvalRevision,
    withdrawalReason: e.withdrawalReason ?? null,
    currentApproverId: e.currentApproverId ?? null,
    payment:e.payment??null,payrollStatus:e.payrollStatus,approvalRoute:e.approvalRoute,approvalStage:e.approvalStage,approvalVersion:e.approvalVersion,approvalHistory:e.approvalHistory,
  };
}
export async function fetchExpense(id: string): Promise<Expense> {
  return mapExpense(await api<ExpenseApi>(`/expenses/${id}`));
}
export async function requestExpenseInformation(id:string,body:{comment:string;expectedRevision:number;expectedApprovalVersion:number}):Promise<Expense>{
 return mapExpense(await api<ExpenseApi>(`/expenses/${id}/request-information`,{method:'PATCH',body}));
}
export async function reassignExpense(id: string, body: {reviewerId:string;reason:string;expectedRevision:number;expectedApprovalVersion:number}): Promise<Expense> {
  return mapExpense(await api<ExpenseApi>(`/expenses/${id}/reassign`, {method:'POST',body}));
}
export async function fetchExpenses(params?: {
  scope?: "mine" | "assigned" | "team";
  status?: "pending" | "approved" | "rejected" | "withdrawn";
  mrId?: string;
  doctorId?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}): Promise<ExpenseListResult> {
  const data = await api<ListApi<ExpenseApi>>("/expenses", {
    query: {
      limit: params?.limit ?? 20,
      page: params?.page ?? 1,
      scope: params?.scope ?? "mine",
      ...(params?.status ? { status: params.status } : {}),
      ...(params?.mrId ? { mrId: params.mrId } : {}),
      ...(params?.doctorId ? { doctorId: params.doctorId } : {}),
      ...(params?.from ? { from: params.from } : {}),
      ...(params?.to ? { to: params.to } : {}),
    },
  });
  return {
    items: data.items.map(mapExpense),
    total: data.total,
    page: data.page,
    totalPages: data.totalPages,
  };
}
export async function createExpense(input: {
  category: string;
  amount?: number;
  date: string;
  visitId?: string;
  dcrId?: string;
  notes?: string;
  receiptUrl?: string;
  isAllowance?: boolean;
  distanceKm?: number;
}): Promise<Expense> {
  const e = await api<ExpenseApi>("/expenses", { method: "POST", body: input });
  return mapExpense(e);
}

export interface AllowanceRate {
  id: string;
  designation: string;
  perKmRate: number;
  dailyAllowance: number;
  isActive: boolean;
}

export async function fetchAllowanceRates(): Promise<{ items: AllowanceRate[] }> {
  return api<{ items: AllowanceRate[] }>("/expenses/allowance-rates");
}

export async function upsertAllowanceRate(input: {
  designation: string;
  perKmRate: number;
  dailyAllowance: number;
  isActive?: boolean;
}): Promise<AllowanceRate> {
  return api<AllowanceRate>("/expenses/allowance-rates", { method: "PUT", body: input });
}
export async function editExpense(id: string, data: {
  resubmit?:boolean;expectedRevision?:number;
  category?: string;
  amount?: number;
  date?: string;
  notes?: string;
  visitId?: string | null;
  receiptUrl?: string;
}): Promise<Expense> {
  const e = await api<ExpenseApi>(`/expenses/${id}`, { method: "PATCH", body: data });
  return mapExpense(e);
}
export async function approveExpense(id: string, comment?: string, token?:{expectedRevision:number;expectedApprovalVersion:number}): Promise<Expense> {
  const e = await api<ExpenseApi>(`/expenses/${id}/approve`, { method: "PATCH", body: {comment,...token} });
  return mapExpense(e);
}
export async function rejectExpense(id: string, comment?: string, token?:{expectedRevision:number;expectedApprovalVersion:number}): Promise<Expense> {
  const e = await api<ExpenseApi>(`/expenses/${id}/reject`, { method: "PATCH", body: {comment,...token} });
  return mapExpense(e);
}
export async function withdrawExpense(id: string, expectedRevision: number, reason: string): Promise<Expense> {
  const e = await api<ExpenseApi>(`/expenses/${id}/withdraw`, { method: "PATCH", body: { expectedRevision, reason } });
  return mapExpense(e);
}
export async function bulkApproveExpenses(ids: string[], comment?: string, tokens?:Record<string,{expectedRevision:number;expectedApprovalVersion:number}>): Promise<{ count: number }> {
  return api<{ count: number }>("/expenses/bulk-approve", { method: "PATCH", body: { ids, tokens, ...(comment ? { comment } : {}) } });
}
export async function bulkRejectExpenses(ids: string[], comment?: string, tokens?:Record<string,{expectedRevision:number;expectedApprovalVersion:number}>): Promise<{ count: number }> {
  return api<{ count: number }>("/expenses/bulk-reject", { method: "PATCH", body: { ids, tokens, ...(comment ? { comment } : {}) } });
}
export async function uploadExpenseReceipt(file: File): Promise<{ receiptUrl: string }> {
  const form = new FormData();
  form.append("file", file);
  return apiForm<{ receiptUrl: string }>("/expenses/receipt-upload", form);
}

/** Fetch a receipt image/PDF as a viewable blob: URL (receiptUrl itself isn't browser-reachable). */
export async function fetchExpenseReceiptBlobUrl(expenseId: string): Promise<string> {
  const blob = await apiBlob(`/expenses/${expenseId}/receipt`);
  return URL.createObjectURL(blob);
}

/* -------------------------------------------------------------------------- */
/*  Insights — pulled from /ai/insights (may be empty)                        */
/* -------------------------------------------------------------------------- */

interface InsightItemApi { type?: "success" | "warning" | "info"; title: string; body: string }
// /ai/insights now returns an array. Legacy single-briefing shape kept here
// for documentation only; consumed via narrowed unknown in fetchInsights.
type _InsightsApi = { generatedAt: string | null; insights: InsightItemApi[] | unknown };
export type __InsightsApiUnused = _InsightsApi;

function mapInsightTag(t: string | undefined): Insight["tag"] {
  if (t === "success") return "growth";
  if (t === "warning") return "risk";
  return "opportunity";
}

export async function fetchInsights(): Promise<Insight[]> {
  // Pick the most recent normalized briefing for the dashboard panel.
  const list = await fetchAiBriefings();
  const items = list[0]?.insights ?? [];
  return items.map((it, i) => ({
    id: `ai-${i}`,
    title: it.title,
    body: it.body,
    tag: mapInsightTag(it.type),
  }));
}

/* -------------------------------------------------------------------------- */
/*  Alerts                                                                    */
/* -------------------------------------------------------------------------- */

export async function fetchAlerts(): Promise<AlertItem[]> {
  const res = await api<{ rows: Array<{ id: string; type?: string | null; category?: string | null; severity?: string | null; title: string; body: string; deepLink?: string | null; sourceEntityId?: string | null; read: boolean; createdAt: string }>; unreadCount: number }>("/notifications", { query: { limit: 40 } });
  return res.rows.map(row => ({
    id: row.id,
    type: row.type || row.category || "general",
    severity: row.severity === "critical" || row.severity === "warning" ? row.severity : "info",
    title: row.title,
    body: row.body,
    entityId: row.sourceEntityId ?? null,
    isRead: row.read,
    createdAt: row.createdAt,
    deepLink: row.deepLink,
  }));
}

export async function fetchAlertCount(): Promise<{ unread: number }> {
  const res = await api<{ unreadCount: number }>("/notifications", { query: { limit: 1 } });
  return { unread: res.unreadCount };
}

export async function markAlertRead(id: string): Promise<void> {
  await api(`/notifications/${id}/read`, { method: "PATCH" });
}

export async function markAllAlertsRead(): Promise<void> {
  await api("/notifications/read-all", { method: "PATCH" });
}

/* -------------------------------------------------------------------------- */
/*  Team / Analytics — exported for the new pages                             */
/* -------------------------------------------------------------------------- */

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  territory: string | null;
  todayVisits: number;
  lastCheckInAt: string | null;
  status: "online" | "stale" | "offline";
  lastVisit: { doctorName: string; at: string; latitude: number | null; longitude: number | null } | null;
}
export async function fetchTeam(): Promise<TeamMember[]> {
  return api<TeamMember[]>("/team");
}

export interface AnalyticsPeriodParams { from?: string; to?: string }

export interface AnalyticsOverview {
  weeks: Array<{ weekStart: string; visits: number }>;
  topDoctors: Array<{ id: string; name: string; specialty: string; visits: number }>;
  leaderboard: Array<{ id: string; name: string; visits: number; dcrTotal: number; approvalRate: number }>;
  productCoverage: Array<{ id: string; name: string; category: string; samplesGiven: number; issueCount?: number; unitBreakdown?: { quantity: number; label: string }[] }>;
}
export async function fetchAnalyticsOverview(params?: AnalyticsPeriodParams): Promise<AnalyticsOverview> {
  return api<AnalyticsOverview>("/analytics/overview", { query: params ? { from: params.from, to: params.to } : undefined });
}

export interface TerritoryStat {
  id: string;
  name: string;
  city: string;
  visits: number;
  dcrs: number;
  expenses: number;
  activeReps: number;
}
export async function fetchTerritoryStats(params?: AnalyticsPeriodParams): Promise<TerritoryStat[]> {
  return api<TerritoryStat[]>("/analytics/territory", { query: params ? { from: params.from, to: params.to } : undefined });
}

export interface ExecutiveSummary {
  bullets: string[];
  generatedAt: string;
}
export async function fetchExecutiveSummary(): Promise<ExecutiveSummary> {
  return api<ExecutiveSummary>("/analytics/executive-summary");
}

export interface RepRoiEntry {
  userId: string;
  name: string;
  tierAVisits: number;
  tierBVisits: number;
  tierCVisits: number;
}
export async function fetchRepRoi(): Promise<{ reps: RepRoiEntry[] }> {
  return api<{ reps: RepRoiEntry[] }>("/analytics/rep-roi");
}

export interface CompetitorSpecialty {
  specialty: string;
  metrics: Array<{ competitor: string; shareOfVoice: number }>;
}
export async function fetchCompetitorSummary(): Promise<{ specialties: CompetitorSpecialty[] }> {
  return api<{ specialties: CompetitorSpecialty[] }>("/analytics/competitor-summary");
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: "super_admin" | "admin" | "manager" | "mr" | "employee";
  managedTerritories?: Array<{ id: string; name: string }>;
}

export async function fetchAdminUsers(): Promise<{ users: AdminUser[] }> {
  return api<{ users: AdminUser[] }>("/admin/users");
}

// Non-MR users (manager/admin/super_admin) — accessible to managers. Used for pickers.
export async function fetchAssignableUsers(): Promise<{ users: AdminUser[] }> {
  return api<{ users: AdminUser[] }>("/admin/assignable-users");
}

/* -------------------------------------------------------------------------- */
/*  Auth                                                                      */
/* -------------------------------------------------------------------------- */

interface LoginResponse {
  accessToken: string;
  user: {
    id: string;
    name: string;
    email: string;
    role: "super_admin" | "admin" | "manager" | "mr" | "employee";
    tenantId: string;
    tenantName: string;
    designation?: string | null;
    departmentName?: string | null;
    roleDashboardEnabled?: boolean;
    accessScopeRevision?: string;
    effectiveAccess?: "full" | "restricted";
    complianceStatus?: string;
  };
}
export async function login(email: string, password: string): Promise<LoginResponse> {
  return api<LoginResponse>("/auth/login", { method: "POST", body: { email, password } });
}
export async function logout(): Promise<void> {
  await api<unknown>("/auth/logout", { method: "POST" });
}

/* -------------------------------------------------------------------------- */
/*  Reports                                                                   */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/*  Reports                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The report catalogue is served by the API, not declared here.
 *
 * This file used to hold a hardcoded union of five report ids, duplicated again
 * in the reports page and a third time in the mobile Dart enum. Adding one
 * report meant three edits in three languages, which is why the catalogue never
 * grew past five. `GET /reports/catalogue` is now the contract, and it returns
 * only the reports the signed-in user may actually run.
 */

export type ReportFormat = "xlsx" | "pdf" | "csv";

export interface ReportCategory {
  id: string;
  label: string;
}

export interface CatalogueEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  categoryLabel: string;
  keywords: string[];
  formats: ReportFormat[];
  defaultFormat: ReportFormat;
  /** Which filter controls this report takes; the UI renders them generically. */
  filters: string[];
  /** Runs on the queue rather than streaming. */
  heavy: boolean;
  workspace?: "standard" | "warehouse" | "both";
  statusOptions?: Array<{ value: string; label: string }>;
}

export interface ReportCatalogue {
  categories: ReportCategory[];
  reports: CatalogueEntry[];
}

export interface ReportFilterValues {
  month?: string;
  from?: string;
  to?: string;
  fy?: number;
  repIds?: string[];
  territoryIds?: string[];
  productIds?: string[];
  batchIds?: string[];
  movementTypes?: string[];
  locationTypes?: string[];
  exceptionState?: string;
  status?: string;
  doctorClass?: string;
}

export interface ReportAuditEntry {
  id: string;
  reportId: string;
  name: string;
  by: string;
  createdAt: string;
  meta: Record<string, unknown> | null;
}

export interface ReportJob {
  id: string;
  reportId: string;
  name: string;
  status: string;
  from: string;
  to: string;
  rowCount: number | null;
  ready: boolean;
  error: string | null;
  createdAt: string;
}

export async function fetchReportCatalogue(query?: string, workspace: "standard" | "warehouse" = "standard"): Promise<ReportCatalogue> {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (workspace !== "standard") params.set("workspace", workspace);
  const qs = params.size ? `?${params}` : "";
  return api<ReportCatalogue>(`/reports/catalogue${qs}`);
}

export async function fetchReportAudit(workspace: "standard" | "warehouse" = "standard"): Promise<ReportAuditEntry[]> {
  return api<ReportAuditEntry[]>(`/reports/audit${workspace === "warehouse" ? "?workspace=warehouse" : ""}`);
}

export async function fetchReportJobs(workspace: "standard" | "warehouse" = "standard"): Promise<ReportJob[]> {
  return api<ReportJob[]>(`/reports/jobs${workspace === "warehouse" ? "?workspace=warehouse" : ""}`);
}

export async function fetchReportJob(id: string): Promise<ReportJob> {
  return api<ReportJob>(`/reports/jobs/${id}`);
}

/** Queue a heavy report. Returns the job id to poll. */
export async function queueReport(
  id: string,
  format: ReportFormat,
  filters: ReportFilterValues,
  workspace: "standard" | "warehouse" = "standard",
): Promise<{ reportId: string; status: string }> {
  const qs = reportQuery(id, format, filters, workspace);
  return api<{ reportId: string; status: string }>(`/reports/jobs?${qs}`, { method: "POST" });
}

/** The query string shared by the streaming and queued endpoints. */
function reportQuery(id: string, format: ReportFormat, filters: ReportFilterValues, workspace: "standard" | "warehouse" = "standard"): string {
  const qs = new URLSearchParams({ id, format });
  if (workspace !== "standard") qs.set("workspace", workspace);
  if (filters.month) qs.set("month", filters.month);
  if (filters.fy) qs.set("fy", String(filters.fy));
  if (filters.from) qs.set("from", filters.from);
  if (filters.to) qs.set("to", filters.to);
  if (filters.repIds?.length) qs.set("repIds", filters.repIds.join(","));
  if (filters.territoryIds?.length) qs.set("territoryIds", filters.territoryIds.join(","));
  if (filters.productIds?.length) qs.set("productIds", filters.productIds.join(","));
  if (filters.batchIds?.length) qs.set("batchIds", filters.batchIds.join(","));
  if (filters.movementTypes?.length) qs.set("movementTypes", filters.movementTypes.join(","));
  if (filters.locationTypes?.length) qs.set("locationTypes", filters.locationTypes.join(","));
  if (filters.exceptionState) qs.set("exceptionState", filters.exceptionState);
  if (filters.status) qs.set("status", filters.status);
  if (filters.doctorClass) qs.set("doctorClass", filters.doctorClass);
  return qs.toString();
}

/**
 * Download a file the API streams back.
 *
 * Deliberately a raw `fetch` rather than a react-query hook: the body is binary,
 * and caching a workbook in the query client would hold megabytes in memory for
 * no benefit. The filename comes from `content-disposition` so the server stays
 * in charge of naming — it knows the report's real name and the period.
 */
async function downloadBlob(path: string, fallbackName: string): Promise<void> {
  const { useAuthStore } = await import("@/stores/authStore");
  const token = useAuthStore.getState().accessToken;

  const res = await fetch(`${API_BASE_URL}${path}`, {
    credentials: "include",
    headers: token && token !== "demo-token" ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    // The error body of a binary endpoint may itself be binary, so a readable
    // message is not guaranteed; fall back to something a person can act on.
    const msg = await res.text().catch(() => "");
    throw new Error(msg || `Download failed (${res.status})`);
  }

  const cd = res.headers.get("content-disposition") ?? "";
  const filename = /filename="?([^"]+)"?/.exec(cd)?.[1] ?? fallbackName;

  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Build and stream a report in one request. */
export async function downloadReport(
  id: string,
  format: ReportFormat,
  filters: ReportFilterValues,
  workspace: "standard" | "warehouse" = "standard",
): Promise<void> {
  await downloadBlob(`/reports/run?${reportQuery(id, format, filters, workspace)}`, `${id}.${format}`);
}

/** Fetch a finished queued report. */
export async function downloadReportJob(jobId: string, name: string, workspace: "standard" | "warehouse" = "standard"): Promise<void> {
  await downloadBlob(`/reports/jobs/${jobId}/download${workspace === "warehouse" ? "?workspace=warehouse" : ""}`, `${name}.xlsx`);
}

/* -------------------------------------------------------------------------- */
/*  Leaderboard                                                               */
/* -------------------------------------------------------------------------- */

export type LeaderboardMetric = "visits" | "dcr_approval" | "samples" | "expenses";
export type LeaderboardPeriod = "week" | "month" | "quarter" | "custom";

export interface LeaderboardEntry {
  id: string;
  name: string;
  territory: string | null;
  score: number;
  rank: number;
  badges: Array<{ type: string; earnedAt: string }>;
}

export interface LeaderboardResponse {
  period: LeaderboardPeriod;
  metric: LeaderboardMetric;
  from: string;
  to: string;
  rankings: LeaderboardEntry[];
  previousRankings?: Array<{ id: string; rank: number; score: number }>;
}

export async function fetchLeaderboard(params: {
  period: LeaderboardPeriod;
  metric: LeaderboardMetric;
  territoryId?: string | null;
  from?: string;
  to?: string;
  compare?: boolean;
}): Promise<LeaderboardResponse> {
  return api<LeaderboardResponse>("/leaderboard", {
    query: {
      period:      params.period,
      metric:      params.metric,
      // pass only when truthy — buildUrl skips undefined, and z.coerce.boolean()
      // treats any non-empty string as true (Boolean("false") === true), so we
      // must omit the param entirely instead of sending "false"
      territoryId: params.territoryId ?? undefined,
      from:        params.from        ?? undefined,
      to:          params.to          ?? undefined,
      compare:     params.compare     ? true : undefined,
    },
  });
}

/* -------------------------------------------------------------------------- */
/*  AI Insights — extended                                                    */
/* -------------------------------------------------------------------------- */

export interface AiBriefing {
  id: string;
  generatedAt: string;
  insights: Array<{ type: "success" | "warning" | "info"; title: string; body: string }>;
}

type AiInsightType = AiBriefing["insights"][number]["type"];

function normalizeAiInsightType(type: unknown): AiInsightType {
  return type === "success" || type === "warning" || type === "info" ? type : "info";
}

function normalizeAiInsights(value: unknown): AiBriefing["insights"] {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (raw && typeof raw === "object" && "insights" in raw) {
    raw = (raw as { insights?: unknown }).insights;
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => item !== null && typeof item === "object")
    .map((item) => ({
      type: normalizeAiInsightType(item.type),
      title: typeof item.title === "string" ? item.title : "Insight",
      body: typeof item.body === "string" ? item.body : "",
    }))
    .filter((item) => item.title.trim() || item.body.trim());
}

function normalizeAiBriefing(item: unknown, index: number): AiBriefing | null {
  if (!item || typeof item !== "object") return null;
  const row = item as Record<string, unknown>;
  const generatedAt = typeof row.generatedAt === "string" ? row.generatedAt : new Date().toISOString();
  return {
    id: typeof row.id === "string" ? row.id : `ai-briefing-${index}`,
    generatedAt,
    insights: normalizeAiInsights(row.insights),
  };
}

export async function fetchAiBriefings(): Promise<AiBriefing[]> {
  const data = await api<unknown>("/ai/insights");
  const list = Array.isArray(data) ? data : data ? [data] : [];
  return list.map(normalizeAiBriefing).filter((item): item is AiBriefing => item !== null);
}

export async function generateAiBriefing(): Promise<{ jobId: string }> {
  return api("/ai/generate", { method: "POST" });
}

/* -------------------------------------------------------------------------- */
/*  Routes (Route Planner)                                                    */
/* -------------------------------------------------------------------------- */

export interface RouteWaypoint {
  id: string;
  order: number;
  doctorId: string;
  doctorName: string;
  specialty: string;
  tier: string;
  visited: boolean;
  lat: number | null;
  lng: number | null;
}

export interface Route {
  id: string;
  mrId: string;
  mrName: string;
  date: string;
  status: "planned" | "approved" | "active" | "completed" | "rejected";
  estimatedKm: number | null;
  estimatedMinutes: number | null;
  managerNote: string | null;
  waypoints: RouteWaypoint[];
}

export async function fetchRoutes(): Promise<Route[]> {
  return api<Route[]>("/routes");
}

export async function planRoute(input: {
  date: string;
  doctorIds: string[];
  optimize: boolean;
}): Promise<{
  id: string;
  date: string;
  estimatedKm: number;
  estimatedMinutes: number;
  orderedDoctors: Array<{ id: string; name: string; specialty: string; tier: string; order: number }>;
}> {
  return api("/routes/plan", { method: "POST", body: input });
}

export async function startRoute(id: string): Promise<void> {
  await api(`/routes/${id}/start`, { method: "POST" });
}
export async function updateRoute(id: string, input: { date?: string; doctorIds?: string[]; optimize?: boolean }): Promise<void> {
  await api(`/routes/${id}`, { method: "PATCH", body: input });
}
export async function approveRoute(id: string): Promise<void> {
  await api(`/routes/${id}/approve`, { method: "PATCH" });
}
export async function completeRoute(id: string): Promise<void> {
  await api(`/routes/${id}/complete`, { method: "PATCH" });
}
export async function deleteRoute(id: string): Promise<void> {
  await api(`/routes/${id}`, { method: "DELETE" });
}
export async function rejectRoute(id: string, note?: string): Promise<void> {
  await api(`/routes/${id}/reject`, { method: "PATCH", body: { note } });
}

/* -------------------------------------------------------------------------- */
/*  Samples + RCPA                                                            */
/* -------------------------------------------------------------------------- */

type importProductUnits = import('./product-units').ProductUnits;
export const fetchUnitCatalogue = () => api<import('./product-units').UnitCatalogue>('/products/unit-catalogue');
export const createUnitCatalogueEntry = (input:{kind:'count'|'form';singular:string;plural:string}) => api('/products/unit-catalogue',{method:'POST',body:input});
export interface InventoryItem extends importProductUnits {
  id: string;
  name: string;
  category: string;
  mrp: number;
  purchaseRate: number | null;
  pts: number | null;
  ptr: number | null;
  hsnCode: string | null;
  gstPercent: number | null;
  packSize: number;
  stock: number;
  reorderThreshold: number;
  imageUrl: string | null;
  status: "ok" | "low" | "critical";
}

export async function fetchInventory(params?: { page?: number; limit?: number; search?: string }): Promise<{
  items: InventoryItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}> {
  return api("/samples/inventory", { query: { page: params?.page ?? 1, limit: params?.limit ?? 24, ...(params?.search ? { search: params.search } : {}) } });
}

export async function uploadProductImage(id: string, file: File): Promise<{ imageUrl: string }> {
  const form = new FormData();
  form.append("file", file);
  return apiForm<{ imageUrl: string }>(`/products/${id}/image`, form);
}

export interface ProductWithPricing extends importProductUnits {
  id: string;
  name: string;
  category: string | null;
  mrp: number;
  pts: number | null;
  ptr: number | null;
  hsnCode: string | null;
  gstPercent: number | null;
  packSize: number;
  stock: number;
}

export async function fetchProducts(): Promise<{ products: ProductWithPricing[] }> {
  const result = await api<{ items: ProductWithPricing[] }>("/inventory/company");
  return { products: result.items };
}

export interface ManagedProduct extends importProductUnits {
  id: string;
  name: string;
  category: string;
  mrp: number;
  purchaseRate: number | null;
  pts: number | null;
  ptr: number | null;
  hsnCode: string | null;
  gstPercent: number | null;
  packSize: number;
  reorderThreshold: number;
  stock: number;
  principalId: string | null;
  imageUrl: string | null;
  samplePackSize: number;
  maxSamplePacksPerIssue: number;
  maxSamplePacksRollingYear: number;
  sampleUnitValue: number | null;
  sampleValuationBasis: string | null;
  sampleRestricted: boolean;
  /** "Available as sample": listed on the Samples page and may receive sample stock. */
  sampleEnabled: boolean;
  createdAt: string;
}

export async function fetchManagedProducts(query?: { q?: string; category?: string; limit?: number }): Promise<{ items: ManagedProduct[]; total: number }> {
  return api<{ items: ManagedProduct[]; total: number }>("/products", { query: { limit: query?.limit ?? 100, ...query } });
}

export async function fetchAllProductsForExport(): Promise<ManagedProduct[]> {
  const result = await api<{ items: ManagedProduct[]; total: number }>("/products", { query: { limit: 500, page: 1 } });
  return result.items;
}

async function downloadWorkbook(path: string, filename: string): Promise<void> {
  const blob = await apiBlob(path);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export const downloadProductMasterTemplate = () => downloadWorkbook("/products/bulk/template", "avenza-products-template-v5.xlsx");
/** Samples page: the batch receipt template limited to sample products, every row a free sample. */
export const downloadSampleReceiptTemplate = () => downloadWorkbook("/batches/bulk/template?stockClass=free_sample", "avenza-sample-receipts-template-v1.xlsx");
export const downloadBatchReceiptTemplate = () => downloadWorkbook("/batches/bulk/template", "avenza-batch-receipts-template-v3.xlsx");

export async function createProduct(input: importProductUnits & {
  name: string; category: string; mrp: number;
  purchaseRate?: number | null;
  pts?: number | null; ptr?: number | null; hsnCode?: string | null;
  gstPercent?: number | null; packSize?: number; reorderThreshold?: number;
  stock?: number; principalId?: string | null; samplePackSize?: number;
  maxSamplePacksPerIssue?: number; maxSamplePacksRollingYear?: number;
  sampleUnitValue?: number | null; sampleValuationBasis?: string | null; sampleRestricted?: boolean;
  sampleEnabled?: boolean;
}): Promise<ManagedProduct> {
  return api<ManagedProduct>("/products", { method: "POST", body: input });
}

export async function updateProduct(id: string, input: importProductUnits & Partial<{
  name: string; category: string; mrp: number;
  purchaseRate: number | null;
  pts: number | null; ptr: number | null; hsnCode: string | null;
  gstPercent: number | null; packSize: number; reorderThreshold: number;
  stock: number; principalId: string | null; samplePackSize: number;
  maxSamplePacksPerIssue: number; maxSamplePacksRollingYear: number;
  sampleUnitValue: number | null; sampleValuationBasis: string | null; sampleRestricted: boolean;
  sampleEnabled: boolean;
}>): Promise<ManagedProduct> {
  return api<ManagedProduct>(`/products/${id}`, { method: "PATCH", body: input });
}

export async function deleteProduct(id: string): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>(`/products/${id}`, { method: "DELETE" });
}

export async function bulkUploadProducts(rows: Array<importProductUnits & {
  id?: string; name: string; category: string; mrp: number;
  purchaseRate?: number;
  pts?: number; ptr?: number; hsnCode?: string;
  gstPercent?: number; packSize?: number; reorderThreshold?: number; stock?: number;
  samplePackSize?: number; maxSamplePacksPerIssue?: number; maxSamplePacksRollingYear?: number;
  sampleUnitValue?: number; sampleValuationBasis?: string; sampleRestricted?: boolean;
  availableAsSample?: boolean;
}>): Promise<{ total: number; created: number; updated: number; errors: Array<{ name: string; error: string }> }> {
  return api("/products/bulk", { method: "POST", body: { rows } });
}

export async function validateBulkProducts(rows: Parameters<typeof bulkUploadProducts>[0]): Promise<{
  valid: Array<{ row: number; name: string; action: "created" | "updated" }>;
  errors: Array<{ row: number; name: string; error: string }>;
  token: string | null;
}> {
  return api("/products/bulk/validate", { method: "POST", body: { rows } });
}

export async function commitBulkProducts(rows: Parameters<typeof bulkUploadProducts>[0], token: string): ReturnType<typeof bulkUploadProducts> {
  return api("/products/bulk/commit", { method: "POST", body: { rows, token } });
}

export async function bulkAdjustSampleStock(rows: Array<{
  productName: string; batchNo: string; delta: number; reason: string;
}>): Promise<{ total: number; ok: number; errors: Array<{ productName: string; error: string }> }> {
  return api("/samples/bulk-adjust", { method: "POST", body: { rows: rows.map(row => ({ ...row, mutationId: crypto.randomUUID() })) } });
}

export interface SampleComplianceSettings {
  enforced: boolean;
  domesticSalesThresholdPercent: number;
  domesticSalesAnnualValue: number | null;
}

export async function fetchSampleComplianceSettings(): Promise<SampleComplianceSettings> {
  return api("/samples/compliance-settings");
}

export async function updateSampleComplianceSettings(input: SampleComplianceSettings & { reason: string }): Promise<SampleComplianceSettings> {
  return api("/samples/compliance-settings", { method: "PUT", body: input });
}

export interface Principal {
  id: string;
  name: string;
  primaryColor: string | null;
}

export async function fetchPrincipals(): Promise<Principal[]> {
  const result = await api<{ items: Principal[] } | Principal[]>("/principals");
  return Array.isArray(result) ? result : result.items;
}

export async function adjustStock(input: {
  productId: string;
  batchId: string;
  delta: number;
  reason: string;
}): Promise<{ id: string; batchId: string; batchAvailableQty: number }> {
  return api("/samples/adjust", { method: "POST", body: { ...input, mutationId: crypto.randomUUID() } });
}

export interface DoctorInventoryBalance extends importProductUnits {
  id: string;
  productId: string;
  productName: string;
  category: string;
  quantity: number;
  warehouseStock: number;
  reorderThreshold: number;
  updatedAt: string;
}

export interface DoctorInventoryTxn {
  unitSnapshot?: importProductUnits;
  id: string;
  type: "issue" | "return" | "adjust";
  quantity: number;
  productId: string;
  productName: string;
  rep: { id: string; name: string } | null;
  note: string | null;
  createdAt: string;
}

export async function fetchDoctorInventory(doctorId: string): Promise<{
  doctor: { id: string; name: string };
  balances: DoctorInventoryBalance[];
  txns: DoctorInventoryTxn[];
}> {
  return api(`/doctor-inventory/${doctorId}`);
}

export async function issueDoctorInventory(input: {
  unitVersion?: number;
  doctorId: string;
  productId: string;
  quantity: number;
  note?: string;
  routeId?: string;
  visitId?: string;
}): Promise<{ ok: boolean }> {
  return api(`/doctor-inventory/issue`, { method: "POST", body: input });
}

export async function returnDoctorInventory(input: {
  unitVersion?: number;
  doctorId: string;
  productId: string;
  quantity: number;
  note?: string;
  routeId?: string;
  visitId?: string;
}): Promise<{ ok: boolean }> {
  return api(`/doctor-inventory/return`, { method: "POST", body: input });
}

export async function fetchDoctorInventoryAlerts(query?: {
  repId?: string;
  territoryId?: string;
}): Promise<{
  alerts: Array<{
    productId: string;
    productName: string;
    stock: number;
    reorderThreshold: number;
    impactedDoctors: number;
  }>;
}> {
  return api(`/doctor-inventory/alerts/low-stock`, { query: query ?? {} });
}

export async function fetchRouteInventorySuggestions(routeId: string): Promise<{
  routeId: string;
  suggestions: Array<{
    doctorId: string;
    doctorName: string;
    suggestion: "starter_kit" | "refill" | "ok";
    items: Array<{
      productId: string;
      productName: string;
      suggestQty?: number;
      currentQty?: number;
    }>;
  }>;
}> {
  return api(`/doctor-inventory/suggestions/route/${routeId}`);
}

export interface SampleHistoryItem {
  unitSnapshot?: importProductUnits;
  id: string;
  createdAt: string;
  productId: string;
  productName: string;
  quantity: number;
  visitId: string;
  repId: string;
  repName: string;
  territory: string | null;
  doctorId: string;
  doctorName: string;
}

export async function fetchSampleHistory(params?: { page?: number; limit?: number; search?: string }): Promise<{
  items: SampleHistoryItem[];
  page: number;
  total: number;
  totalPages: number;
}> {
  return api("/samples/history", { query: { limit: params?.limit ?? 50, page: params?.page ?? 1, ...(params?.search ? { q: params.search } : {}) } });
}

export interface RcpaEntry {
  id: string;
  visitId: string | null;
  doctorId: string;
  doctorName: string;
  brand: string;
  company: string;
  qtyPerMonth: number;
  notes: string | null;
  createdAt: string;
  territoryId: string | null;
  territoryName: string | null;
}

export interface RcpaSummary {
  totalRxPerMonth: number;
  doctorsWithCompetitors: number;
  topCompetitors: { company: string; rxPerMonth: number }[];
}

export async function fetchRcpaEntries(params?: {
  page?: number;
  limit?: number;
  doctorId?: string;
  brand?: string;
  company?: string;
  minRx?: number;
  maxRx?: number;
  q?: string;
  territoryId?: string;
}): Promise<{
  items: RcpaEntry[];
  page: number;
  total: number;
  totalPages: number;
  summary: RcpaSummary;
}> {
  return api("/rcpa", {
    query: {
      page: params?.page ?? 1,
      limit: params?.limit ?? 25,
      ...(params?.doctorId ? { doctorId: params.doctorId } : {}),
      ...(params?.brand ? { brand: params.brand } : {}),
      ...(params?.company ? { company: params.company } : {}),
      ...(params?.minRx !== undefined ? { minRx: params.minRx } : {}),
      ...(params?.maxRx !== undefined ? { maxRx: params.maxRx } : {}),
      ...(params?.q ? { q: params.q } : {}),
      ...(params?.territoryId ? { territoryId: params.territoryId } : {}),
    },
  });
}

export async function createRcpaEntry(input: {
  doctorId: string;
  chemistId?: string | null;
  source?: "own" | "third_party";
  productId?: string | null;
  brand?: string;
  company?: string;
  qtyPerMonth: number;
  notes?: string | null;
  visitId?: string | null;
}): Promise<RcpaEntry> {
  return api("/rcpa", { method: "POST", body: input });
}

export async function updateRcpaEntry(
  id: string,
  input: Partial<{ brand: string; company: string; qtyPerMonth: number; notes: string | null }>,
): Promise<RcpaEntry> {
  return api(`/rcpa/${id}`, { method: "PATCH", body: input });
}

export async function deleteRcpaEntry(id: string): Promise<void> {
  await api(`/rcpa/${id}`, { method: "DELETE" });
}

/* -------------------------------------------------------------------------- */
/*  Territories                                                               */
/* -------------------------------------------------------------------------- */

export interface TerritoryBounds {
  latMin: number | null;
  latMax: number | null;
  lngMin: number | null;
  lngMax: number | null;
}

export interface Territory {
  id: string;
  name: string;
  city: string;
  manager: { id: string; name: string } | null;
  orgUnit: { id: string; name: string; type: string } | null;
  reps: Array<{ id: string; name: string; lastCheckInAt: string | null; isPrimary: boolean }>;
  bounds: TerritoryBounds;
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusMeters: number | null;
  address: string | null;
  source: "manual" | "hrms";
  externalId: string | null;
  state: string | null;
  district: string | null;
  isActive: boolean;
  readiness: "ready" | "setup_required" | "reconciliation_required" | "inactive" | "source_removed";
  lastSeenAt: string | null;
  headSource: "hrms" | "manual" | "unresolved" | null;
  headResolution: string | null;
  headquarterOrgUnit: { id: string; name: string; type: string } | null;
  activeDoctors: number;
  monthVisits: number;
}

/**
 * The territories the signed-in user may file a record under.
 *
 * Deliberately not `fetchTerritories`: that is the management list, which runs
 * a visit count and an active-doctor aggregate per territory and returns the
 * whole tenant regardless of who asks. A rep must only be offered the
 * territories they hold, or the form invites a choice the API then rejects.
 */
export interface AssignableTerritory {
  id: string;
  name: string;
  city: string;
}

export async function fetchAssignableTerritories(): Promise<AssignableTerritory[]> {
  const res = await api<{ territories: AssignableTerritory[] }>("/territories/assignable");
  return res.territories ?? [];
}

export interface OperationalTerritory extends AssignableTerritory {
  isPrimary: boolean;
  isHead: boolean;
  assignmentType: "primary" | "secondary" | "head" | "admin";
}

export async function fetchOperationalTerritories(): Promise<OperationalTerritory[]> {
  const res = await api<{ territories: OperationalTerritory[] }>("/territories/operational");
  return res.territories ?? [];
}

export async function fetchTerritories(): Promise<Territory[]> {
  return api<Territory[]>("/territories");
}

export async function createTerritory(input: {
  name: string;
  city: string;
  managerId?: string;
  orgUnitId?: string | null;
  latitude: number;
  longitude: number;
  geofenceRadiusMeters: number;
  address: string;
}): Promise<Territory> {
  return api("/territories", { method: "POST", body: input });
}

export async function updateTerritory(
  id: string,
  input: {
    name: string;
    city: string;
    managerId?: string | null;
    orgUnitId?: string | null;
    latitude: number;
    longitude: number;
    geofenceRadiusMeters: number;
    address: string;
  },
): Promise<Territory> {
  return api(`/territories/${id}`, { method: "PUT", body: input });
}

export async function reconcileHeadquarter(
  placeholderId: string,
  existingTerritoryId: string,
): Promise<Territory> {
  return api(`/territories/${placeholderId}/reconcile`, {
    method: "POST",
    body: { existingTerritoryId },
  });
}

export interface TerritoryUsage {
  /** Reps assigned through the join table. Removed with the territory. */
  assignedReps: number;
  /** Reps still held by the legacy single-territory column. Unassigned. */
  legacyReps: number;
  /** Tour plan days that would lose their territory. */
  tourPlanDays: number;
  hasManager: boolean;
  total: number;
}

/** Raised when a delete is refused because something still points at it. */
export class TerritoryInUseError extends Error {
  constructor(message: string, readonly usage: TerritoryUsage) {
    super(message);
    this.name = "TerritoryInUseError";
  }
}

/**
 * Delete a territory.
 *
 * Without `force` the API refuses with 409 when reps or tour plan days still
 * reference it, and says what they are. That is the point: the schema detaches
 * them silently, so the refusal is the only chance anybody gets to see what
 * deleting would take with it. Show the counts, then call again with force.
 */
export async function deleteTerritory(
  id: string,
  options: { force?: boolean } = {},
): Promise<{ ok: true; detached: TerritoryUsage }> {
  try {
    return await api(`/territories/${id}${options.force ? "?force=true" : ""}`, { method: "DELETE" });
  } catch (err) {
    // `details` is the parsed error body — where the route puts its counts.
    const body = err instanceof ApiError ? (err.details as { usage?: TerritoryUsage; message?: string } | undefined) : undefined;
    if (err instanceof ApiError && err.status === 409 && body?.usage) {
      throw new TerritoryInUseError(body.message ?? "This territory is in use.", body.usage);
    }
    throw err;
  }
}

export async function setTerritoryAssignments(
  territoryId: string,
  assignments: Array<{ repId: string; isPrimary: boolean }>,
): Promise<void> {
  return api(`/territories/${territoryId}/assignments`, { method: "PUT", body: { assignments } });
}

// ---------------------------------------------------------------------------
// Territory sample stock
// ---------------------------------------------------------------------------

export interface SampleShelfLine extends importProductUnits {
  productId: string;
  productName: string;
  batchId: string;
  batchNo: string;
  expiryDate: string;
  onHand: number;
  /** Planned but not yet handed over. Derived from plans, never stored. */
  reserved: number;
  /** `onHand - reserved`, floored at zero. */
  available: number;
}

export interface TerritoryShelf {
  territoryId: string;
  territoryName: string | null;
  territoryCity: string | null;
  lines: SampleShelfLine[];
  products?: Array<importProductUnits & {
    productId: string;
    productName: string;
    onHand: number;
    reserved: number;
    available: number;
    batches: SampleShelfLine[];
  }>;
  totalOnHand: number;
  totalAvailable: number;
}

export interface SampleLedgerEntry {
  unitSnapshot?: importProductUnits;
  id: string;
  type: "transfer_in" | "transfer_out" | "issue" | "return" | "adjust" | "write_off";
  quantity: number;
  /** Issued beyond what the shelf held — only reachable via an offline replay. */
  unbacked: boolean;
  note: string | null;
  createdAt: string;
  territoryId: string;
  territoryName: string;
  productId: string;
  productName: string;
  batchId: string;
  batchNo: string;
  expiryDate: string;
  byUserId: string | null;
  byUserName: string | null;
  visitId: string | null;
}

export interface SampleAvailabilityProduct {
  productId: string;
  productName: string;
  onHand: number;
  reserved: number;
  available: number;
  unitVersion?: number;
}

/** The one Headquarter shelf a plan for this date and doctor draws on. */
export async function fetchSampleAvailability(params: { date: string; doctorId: string }): Promise<{
  territoryId: string | null;
  territoryName: string | null;
  products?: SampleAvailabilityProduct[];
  message: string | null;
}> {
  return api("/samples/availability", { query: { date: new Date(`${params.date}T00:00:00`).toISOString(), doctorId: params.doctorId } });
}

export async function fetchSampleStock(params?: {
  territoryId?: string;
  productId?: string;
}): Promise<{ items: TerritoryShelf[] }> {
  return api("/samples/stock", {
    query: {
      ...(params?.territoryId ? { territoryId: params.territoryId } : {}),
      ...(params?.productId ? { productId: params.productId } : {}),
    },
  });
}

/**
 * Move stock from the master warehouse onto a territory shelf.
 *
 * Admin-only server-side. Shelves start empty by design, so this is the only
 * way stock reaches the field — which makes every opening balance a deliberate,
 * auditable act rather than a migration's guess at a number that has never been
 * reconciled.
 */
export async function transferSampleStock(input: {
  unitVersion?: number;
  territoryId: string;
  productId: string;
  /** Omit to let the server allocate one or more free-sample batches by FEFO. */
  batchId?: string;
  quantity: number;
  note?: string;
  overrideFefo?: boolean;
  overrideReason?: string;
}): Promise<{ ok: true; onHand: number }> {
  return api("/samples/transfer", { method: "POST", body: input });
}

/** Territory shelf → master warehouse, or written off when it cannot be used. */
export async function returnSampleStock(input: {
  unitVersion?: number;
  territoryId: string;
  productId: string;
  batchId: string;
  quantity: number;
  note?: string;
  discard?: boolean;
}): Promise<{ ok: true }> {
  return api("/samples/return", { method: "POST", body: input });
}

export async function fetchSampleLedger(params?: {
  territoryId?: string;
  productId?: string;
  page?: number;
  limit?: number;
}): Promise<{ items: SampleLedgerEntry[]; total: number; page: number; totalPages: number }> {
  return api("/samples/ledger", {
    query: {
      page: params?.page ?? 1,
      limit: params?.limit ?? 50,
      ...(params?.territoryId ? { territoryId: params.territoryId } : {}),
      ...(params?.productId ? { productId: params.productId } : {}),
    },
  });
}

export interface PlannedSample {
  id: string;
  plannedDate: string;
  plannedQty: number;
  doctorId: string;
  doctorName: string;
  territoryId: string;
  productId: string;
  productName: string;
  batchId: string;
  batchNo: string;
  expiryDate: string;
}

export async function fetchSamplePlans(params?: {
  repId?: string;
  doctorId?: string;
  from?: string;
  to?: string;
}): Promise<{ items: PlannedSample[] }> {
  return api("/samples/plans", { query: { ...(params ?? {}) } });
}

/**
 * Set what a rep will hand to one doctor on one day.
 *
 * Upserted per line, and a quantity of zero removes it — so the tour-plan
 * screen can save the same day repeatedly without stacking duplicates, which is
 * exactly what it does on every edit.
 *
 * Nothing is deducted here. A plan is only a plan: the units stay on the shelf
 * until the visit, and availability subtracts these rows at read time.
 */
export async function saveSamplePlan(input: {
  doctorId: string;
  date: string;
  lines: Array<{ productId: string; batchId: string; quantity: number }>;
}): Promise<{ ok: true; territoryId: string; plannedDate: string }> {
  return api("/samples/plans", { method: "PUT", body: input });
}

// ---------------------------------------------------------------------------
// HRMS Integration
// ---------------------------------------------------------------------------

export interface HrmsFieldMappings {
  id: string;
  name: string;
  email: string;
  phone: string;
  designation: string;
  status: string;
  role: string;
  roles: string;
  privileges: string;
  activeValue: string;
}

/** A department or division an administrator can choose to onboard. */
export interface HrmsOrgOption {
  id: string;
  name: string;
  code: string | null;
  employeeCount: number | null;
}

export interface HrmsOrgResponse {
  departments: HrmsOrgOption[];
  divisions: HrmsOrgOption[];
  headquarters: Array<{
    id: string; name: string; state: string | null; district: string | null;
    isActive: boolean; employeeCount: number | null;
  }>;
  /** Surfaced rather than swallowed: an empty picker needs an explanation. */
  errors: { departments: string | null; divisions: string | null; headquarters: string | null };
}

export interface HrmsIntegration {
  providerName: string;
  baseUrl: string;
  /** Masked key from server: "••••••••xxxx" */
  apiKey: string;
  fieldMappings: HrmsFieldMappings;
  /**
   * Which HRMS departments and divisions are onboarded into this app.
   *
   * Ids, never names -- both are free text in HRMS, so matching on names would
   * mean a rename there silently changing who has access here.
   */
  onboardDepartmentIds: string[];
  onboardDivisionIds: string[];
  /** Departments whose members run inventory and samples. */
  custodyDepartmentIds: string[];
  /** Email -> role, for people whose authority does not follow the org chart. */
  roleExceptions: Record<string, string>;
  lastSyncStatus?: string | null;
  lastSyncError?: string | null;
  isEnabled: boolean;
  /** 0 = manual only; 1/6/12/24/168 = auto-sync every N hours */
  syncIntervalHours: number;
  lastSyncAt: string | null;
  lastSyncCount: number | null;
  lastHeadquarterSyncCount: number | null;
  sourceFingerprint: string | null;
  createdAt?: string;
  updatedAt?: string;
  /** Present on a save response when the HRMS endpoint was replaced. */
  sourceChanged?: boolean;
}

export interface HrmsSaveInput {
  providerName: string;
  baseUrl: string;
  apiKey: string;
  fieldMappings: HrmsFieldMappings;
  onboardDepartmentIds: string[];
  onboardDivisionIds: string[];
  /** Departments whose members run inventory and samples. */
  custodyDepartmentIds: string[];
  roleExceptions: Record<string, string>;
  isEnabled: boolean;
  syncIntervalHours: number;
}

/** The live department and division lists to choose from. */
export async function fetchHrmsOrg(): Promise<HrmsOrgResponse> {
  return api<HrmsOrgResponse>("/integrations/hrms/org");
}

export async function fetchHrmsIntegration(): Promise<HrmsIntegration> {
  const res = await api<{ integration: HrmsIntegration }>("/integrations/hrms");
  return res.integration;
}

export async function saveHrmsIntegration(input: HrmsSaveInput): Promise<HrmsIntegration> {
  const res = await api<{ integration: HrmsIntegration }>("/integrations/hrms", {
    method: "PUT",
    body: input,
  });
  return res.integration;
}

export async function testHrmsConnection(): Promise<{ ok: boolean; employeeCount?: number; error?: string }> {
  return api("/integrations/hrms/test", { method: "POST" });
}

export interface HrmsSyncResult {
  synced: number;
  skipped: number;
  total: number;
  created: number;
  updated: number;
  relinked: number;
  roleChanged: number;
  deactivated: number;
  headquartersCreated: number;
  headquartersUpdated: number;
  headquartersReactivated: number;
  headquartersInactivated: number;
  headquartersSetupRequired: number;
  headquartersReconciliationRequired: number;
  unresolvedHeads: number;
  runId: string | null;
}

export async function syncHrmsEmployees(options: { acceptRosterChange?: boolean; dryRun?: boolean } = {}): Promise<HrmsSyncResult> {
  return api("/integrations/hrms/sync", {
    method: "POST",
    body: {
      acceptRosterChange: options.acceptRosterChange === true,
      dryRun: options.dryRun === true,
    },
  });
}

export async function deleteHrmsIntegration(): Promise<{ ok: boolean; archivedUsers: number }> {
  return api("/integrations/hrms", { method: "DELETE" });
}


export async function assignRep(territoryId: string, repId: string): Promise<void> {
  await api(`/territories/${territoryId}/assign`, {
    method: "POST",
    body: { repId },
  });
}

/* Phase 6 - location compliance */
export interface ComplianceItem {
  id: string;
  visitId: string;
  fraudScore: number;
  flags: string[];
  repName: string;
  doctorName: string;
  visitDate: string;
  clearedAt: string | null;
}
export interface ComplianceSummary {
  totalFlagged: number;
  totalOpen: number;
  totalCleared: number;
  topFlags: { flag: string; count: number }[];
}
export async function fetchComplianceItems(status: 'open' | 'cleared' | 'all' = 'open'): Promise<ComplianceItem[]> {
  const r = await api<{ items: ComplianceItem[] }>(`/fraud/visits?status=${status}&limit=100`);
  return r.items ?? [];
}
export async function fetchComplianceSummary(): Promise<ComplianceSummary> {
  return api<ComplianceSummary>('/fraud/summary');
}
export async function clearComplianceItem(id: string, reason: string): Promise<void> {
  await api(`/fraud/visit/${id}/clear`, { method: 'POST', body: { reason } });
}

export interface ComplianceTrailPoint {
  lat: number;
  lng: number;
  accuracy: number;
  speed: number | null;
  timestamp: string;
}
export interface ComplianceTrail {
  visitId: string;
  fraudScore: number;
  flags: string[];
  checkIn: { lat: number; lng: number } | null;
  doctor: { name: string; lat: number | null; lng: number | null };
  trail: ComplianceTrailPoint[];
}
export async function fetchComplianceTrail(id: string): Promise<ComplianceTrail> {
  return api<ComplianceTrail>(`/fraud/visit/${id}/trail`);
}

/* -------------------------------------------------------------------------- */
/*  HRMS Employees (Team page)                                                */
/* -------------------------------------------------------------------------- */

export interface HrmsPrivilege {
  module: string;
  access: string;
}

export interface HrmsReportingManager {
  id: string;
  employeeId: string;
  name: string;
  email: string;
}

export interface HrmsEmployee {
  id: string;
  userId?: string | null;
  name: string;
  email: string;
  phone?: string | null;
  designation?: string | null;
  reporting_manager_id: string | null;
  reporting_manager_name?: string | null;
  reporting_manager_email?: string | null;
  reportingManager?: HrmsReportingManager | null;
  status: string;
  roles: string[];
  privileges?: HrmsPrivilege[];
  relationshipStatus?: "top_level" | "linked" | "manager_outside_view" | "missing_manager" | "cycle";
}

export interface HrmsEmployeesResponse {
  employees: HrmsEmployee[];
  provider: string;
  lastSyncAt: string | null;
  source: "local" | "hrms_snapshot";
  stale: boolean;
  syncRequired: boolean;
  hierarchy?: {
    rows: Array<{ userId: string; parentUserId: string | null; depth: number; directReportCount: number }>;
    warnings: string[];
  };
}

export async function fetchHrmsEmployees(): Promise<HrmsEmployeesResponse> {
  return api<HrmsEmployeesResponse>("/team/directory");
}

export async function fetchCompanyOrg(): Promise<Pick<HrmsEmployeesResponse, "employees" | "hierarchy">> {
  return api<Pick<HrmsEmployeesResponse, "employees" | "hierarchy">>("/team/company-org");
}

/* -------------------------------------------------------------------------- */
/*  RBAC — permission matrix management                                       */
/* -------------------------------------------------------------------------- */

export type AccessLevel = "full" | "write" | "read" | "none";
export type AppRole = "super_admin" | "admin" | "manager" | "mr" | "employee";

export interface ModuleMeta {
  id: string;
  label: string;
  group: string;
  description: string;
}

export interface RbacMatrix {
  /** matrix[role][module] = access */
  matrix: Record<string, Record<string, AccessLevel>>;
  modules: ModuleMeta[];
  roles: AppRole[];
  accessLevels: AccessLevel[];
}

export interface EffectivePermissions {
  workspace?: "standard" | "warehouse";
  role: AppRole;
  permissions: Record<string, AccessLevel>;
  ai?: { enabled: boolean; policyVersion: number };
  /** People modules handled for the whole company: an admin, or a custom HR role. */
  companyHr?: string[];
  /** Modules the company's plan leaves out. */
  notInPlan?: string[];
  /** The company's plan. `daysLeft` is counted in its time zone; 0 is the last paid day. */
  subscription?: { status: string; planName: string | null; validUntil: string | null; daysLeft: number | null } | null;
}

export async function fetchRbacMatrix(): Promise<RbacMatrix> {
  return api<RbacMatrix>("/rbac/matrix");
}

export async function saveRbacPermissions(
  permissions: Array<{ module: string; role: Exclude<AppRole, "super_admin">; access: AccessLevel }>,
): Promise<RbacMatrix> {
  return api<RbacMatrix>("/rbac/matrix", { method: "PUT", body: { permissions } });
}

export async function fetchEffectivePermissions(): Promise<EffectivePermissions> {
  return api<EffectivePermissions>("/rbac/effective");
}


/* -------------------------------------------------------------------------- */
/*  Phase 7 - DR Score                                                        */
/* -------------------------------------------------------------------------- */

export interface DrScoreEntry {
  id: string;
  mrId: string;
  doctorId: string;
  score: number;
  band: string;
  breakdown: Record<string, number>;
  computedAt: string;
}

export async function fetchMyDrScores(): Promise<DrScoreEntry[]> {
  return api<DrScoreEntry[]>("/dr-score/me");
}

export async function fetchTeamDrScores(): Promise<DrScoreEntry[]> {
  return api<DrScoreEntry[]>("/dr-score/team");
}

/* -------------------------------------------------------------------------- */
/*  Phase 7 - Account integrity                                               */
/* -------------------------------------------------------------------------- */

export type UnlockResolution = "FORWARD" | "CLEAR" | "BLOCK";
export type UnlockStatus = "PENDING" | "ESCALATED" | "FINAL_BLOCKED" | "REVIEWED" | "CLOSED";

export interface UnlockCase {
  availableActions?: UnlockResolution[];
  caseId: string;
  repId: string;
  status: string;
  createdAt: string;
  lockReason: Record<string, unknown>;
  strikeIds: string[];
  appeal?: { message: string; submittedAt: string; updates?: Array<{ message: string; submittedAt: string }> } | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  unlockReason?: string | null;
  resolution?: string | null;
  version?: number;
  currentStage?: number;
  finalDecision?: string | null;
  hrmsDeliveryStatus?: string | null;
  currentApproverId?: string | null;
  reviewSteps?: Array<{ id: string; level: number; label: string; approverId: string; status: string; recommendation?: string | null; comment?: string | null; actedAt?: string | null }>;
  events?: Array<{ id: string; type: string; title: string; detail?: string | null; createdAt: string }>;
  restorationRequests?: Array<{ id: string; status: string; message: string; hrmsApprovalStatus?: string | null; hrmsCurrentStep?: string | null; requestedAt: string }>;
  rep?: { id: string; name: string; email: string };
  reviewer?: { id: string; name: string; email: string } | null;
}

export interface MyAccessStatus {
  user: {
    accountStatus: string;
    complianceStatus: string;
    hrmsStatus?: string | null;
    lockedAt?: string | null;
    lockReason?: unknown;
    currentCaseId?: string | null;
  } | null;
  strikes: StrikeRecord[];
  openRequest: UnlockCase | null;
}

export async function fetchMyAccessStatus(): Promise<MyAccessStatus> {
  return api<MyAccessStatus>("/account-integrity/me");
}

export async function submitAccessAppeal(message: string): Promise<{ ok: boolean; caseId: string }> {
  return api<{ ok: boolean; caseId: string }>("/account-integrity/appeal", {
    method: "POST",
    body: { message },
  });
}

export async function requestAccessRestoration(message: string): Promise<{ ok: boolean; deduplicated: boolean }> {
  return api<{ ok: boolean; deduplicated: boolean }>("/account-integrity/restoration-request", {
    method: "POST",
    body: { message },
  });
}

export interface StrikeRecord {
  id: string;
  reason: string;
  fraudScore: number | null;
  visitId: string | null;
  issuedAt: string;
  expiresAt: string;
  isExpired: boolean;
  issuedBy: string;
  user?: { id: string; name: string; email: string };
}

export interface UnlockCaseRecentVisit {
  id: string;
  fraudScore: number;
  flags: string[];
  createdAt: string;
  visit: {
    id: string;
    scheduledAt: string | null;
    latitude: number | null;
    longitude: number | null;
    doctorId: string | null;
  } | null;
}

export interface UnlockCaseDetail {
  case: UnlockCase;
  strikes: StrikeRecord[];
  recentVisits: UnlockCaseRecentVisit[];
}

export async function fetchPendingUnlockRequests(
  status: UnlockStatus = "PENDING",
): Promise<UnlockCase[]> {
  return api<UnlockCase[]>("/account-integrity/unlock-requests", {
    query: { status },
  });
}

export async function fetchUnlockCase(caseId: string): Promise<UnlockCaseDetail> {
  return api<UnlockCaseDetail>(`/account-integrity/unlock-requests/${caseId}`);
}

export async function reviewUnlockCase(
  caseId: string,
  body: { action: UnlockResolution; unlockReason: string; version: number; confirmed: true; recommendation?: "CLEAR" | "BLOCK" },
): Promise<void> {
  await api<unknown>(`/account-integrity/unlock-requests/${caseId}/review`, {
    method: "POST",
    body,
  });
}

export interface ComplianceReviewParticipant { id: string; name: string; email: string; role: "manager" | "admin" | "super_admin" }
export interface ComplianceReviewSettings {
  reviewerIds: string[];
  finalAdminId: string | null;
  maxIntermediateReviewers: number;
}
export interface StrikeLimit { limit: number; max: number }
export interface ComplianceReviewResponse { review: ComplianceReviewSettings; users: ComplianceReviewParticipant[]; strikes: StrikeLimit }
export async function fetchComplianceReviewSettings(): Promise<ComplianceReviewResponse> {
  return api<ComplianceReviewResponse>("/account-integrity/review-settings");
}
export async function updateStrikeLimit(limit: number): Promise<{ strikes: StrikeLimit }> {
  return api<{ strikes: StrikeLimit }>("/account-integrity/strike-limit", { method: "PUT", body: { limit } });
}
export async function updateComplianceReviewSettings(input: { reviewerIds: string[]; finalAdminId: string }): Promise<{ review: ComplianceReviewSettings }> {
  return api<{ review: ComplianceReviewSettings }>("/account-integrity/review-settings", { method: "PUT", body: input });
}

export interface AiAvailabilityPolicy { enabled: boolean; policyVersion: number }
export async function fetchAiAvailabilityPolicy(): Promise<{ ai: AiAvailabilityPolicy }> {
  return api<{ ai: AiAvailabilityPolicy }>("/admin/ai-policy");
}
export async function updateAiAvailabilityPolicy(enabled: boolean): Promise<{ ai: AiAvailabilityPolicy }> {
  return api<{ ai: AiAvailabilityPolicy }>("/admin/ai-policy", { method: "PUT", body: { enabled } });
}

/* -------------------------------------------------------------------------- */
/*  Phase 7 - Predictive insights                                             */
/* -------------------------------------------------------------------------- */

export interface VisitPrediction {
  id: string;
  mrId: string;
  mrName: string;
  doctorId: string;
  doctorName: string;
  score: number;
  reason: string;
  bestTime: string;
  weekOf: string;
  computedAt: string;
}

export interface ChurnPrediction {
  id: string;
  mrId: string;
  mrName: string;
  doctorId: string;
  doctorName: string;
  band: "HIGH" | "MEDIUM" | "LOW";
  score: number;
  signals: string[];
  computedAt: string;
}

export interface CoachingCard {
  id: string;
  mrId: string;
  mrName: string;
  month: string;
  strengths: string[];
  gaps: string[];
  actions: string[];
  computedAt: string;
}

export interface PredictionPage<T> { items: T[]; total: number; page: number; totalPages: number }

export async function fetchVisitPredictions(query?: {
  weekOf?: string;
  minScore?: number;
  page?: number;
  limit?: number;
}): Promise<PredictionPage<VisitPrediction>> {
  return api<PredictionPage<VisitPrediction>>("/predictions/visits", { query: { page: 1, limit: 25, ...query } });
}

export async function fetchChurnPredictions(query?: {
  band?: "HIGH" | "MEDIUM" | "LOW";
  page?: number;
  limit?: number;
}): Promise<PredictionPage<ChurnPrediction>> {
  return api<PredictionPage<ChurnPrediction>>("/predictions/churn", { query: { page: 1, limit: 25, ...query } });
}

export async function fetchCoachingCards(query?: {
  month?: string;
  mrId?: string;
  page?: number;
  limit?: number;
}): Promise<PredictionPage<CoachingCard>> {
  return api<PredictionPage<CoachingCard>>("/predictions/coaching", { query: { page: 1, limit: 12, ...query } });
}

/* -------------------------------------------------------------------------- */
/*  Phase 7 - Webhook configuration                                           */
/* -------------------------------------------------------------------------- */

export const WEBHOOK_EVENTS = [
  "visit.completed",
  "expense.approved",
  "expense.rejected",
  "order.placed",
  "dcr.submitted",
  "account.locked",
  "unlock.requested",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface WebhookConfig {
  id: string;
  url: string;
  events: string[];
  isActive: boolean;
  createdAt: string;
}

export interface WebhookDelivery {
  id: string;
  event: string;
  status: string;
  statusCode: number | null;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

export async function fetchWebhookConfigs(): Promise<WebhookConfig[]> {
  return api<WebhookConfig[]>("/webhook-config");
}

export async function createWebhookConfig(body: {
  url: string;
  events: string[];
}): Promise<{ id: string; url: string; events: string[]; secret: string }> {
  return api<{ id: string; url: string; events: string[]; secret: string }>("/webhook-config", {
    method: "POST",
    body,
  });
}

export async function updateWebhookConfig(
  id: string,
  body: { url?: string; events?: string[]; isActive?: boolean },
): Promise<WebhookConfig> {
  return api<WebhookConfig>(`/webhook-config/${id}`, { method: "PATCH", body });
}

export async function deleteWebhookConfig(id: string): Promise<void> {
  await api<{ ok: boolean }>(`/webhook-config/${id}`, { method: "DELETE" });
}

export async function fetchWebhookDeliveries(): Promise<WebhookDelivery[]> {
  return api<WebhookDelivery[]>("/webhook-config/deliveries");
}

export async function testWebhook(id: string): Promise<void> {
  await api<unknown>(`/webhook-config/${id}/test`, { method: "POST", body: {} });
}

/* -------------------------------------------------------------------------- */
/*  Notice board — announcements                                              */
/* -------------------------------------------------------------------------- */

export type AnnouncementAudience = "all" | "managers" | "mrs";

export interface Announcement {
  id: string;
  title: string;
  body: string;
  audience: AnnouncementAudience;
  pinned: boolean;
  isPublished: boolean;
  createdBy: string;
  authorName: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnnouncementInput {
  title: string;
  body: string;
  audience?: AnnouncementAudience;
  pinned?: boolean;
  isPublished?: boolean;
}

export async function fetchAnnouncements(): Promise<Announcement[]> {
  return api<Announcement[]>("/announcements");
}

export async function createAnnouncement(body: AnnouncementInput): Promise<Announcement> {
  return api<Announcement>("/announcements", { method: "POST", body });
}

export async function updateAnnouncement(
  id: string,
  body: Partial<AnnouncementInput>,
): Promise<Announcement> {
  return api<Announcement>(`/announcements/${id}`, { method: "PATCH", body });
}

export async function deleteAnnouncement(id: string): Promise<void> {
  await api<{ ok: boolean }>(`/announcements/${id}`, { method: "DELETE" });
}

/* -- Sample budget -- */
export interface SampleAllocationApi {
  unitSnapshot?: importProductUnits;
  id: string; mrId: string; doctorId: string; month: string; productId: string;
  allocatedUnits: number; usedUnits: number;
  /**
   * Joined server-side. `SampleAllocation` stores bare ids with no Prisma
   * relation, so the names come from a lookup in `SampleBudgetService`. Null
   * when the doctor or product has since been removed — render the UI's own
   * "Unknown", never a fabricated name.
   */
  doctorName: string | null;
  productName: string | null;
  repName?: string | null;
  territoryId?: string | null;
  territoryName?: string | null;
}
export async function fetchMySampleBudget(): Promise<SampleAllocationApi[]> { return api<SampleAllocationApi[]>('/sample-budget/me'); }
export interface SamplePlanUsageItem extends importProductUnits {
  approvedBreakdown?: Array<{label:string}>; reservedBreakdown?: Array<{label:string}>; remainingBreakdown?: Array<{label:string}>; givenBreakdown?: Array<{label:string}>;
  productId: string;
  productName: string;
  approvedPlanned: number;
  upcomingReserved: number;
  samplesGiven: number;
  remainingApprovedPlan: number;
  usableTerritoryBalance: number;
}
export interface SamplePlanUsageResponse {
  month: string;
  territoryCount: number;
  items: SamplePlanUsageItem[];
}
export async function fetchMySamplePlanUsage(month?: string): Promise<SamplePlanUsageResponse> {
  return api<SamplePlanUsageResponse>('/sample-budget/plan-usage', month ? { query: { month } } : undefined);
}
export async function fetchTerritorySampleBudget(territoryId?: string): Promise<SampleAllocationApi[]> {
  return api<SampleAllocationApi[]>('/sample-budget/territories', territoryId ? { query: { territoryId } } : undefined);
}


/* -- Targets -- */
export interface TargetPacing { month: string; target: { visitTarget: number; tierATarget: number; dcrTarget: number; expenseBudget: number; } | null; actual: { visits: number; tierAVisits: number; dcrs: number; expenseAmount: number; }; pacing: { visits: 'ahead'|'on-track'|'behind'; dcrs: 'ahead'|'on-track'|'behind'; expensesUtilizationPct: number; daysElapsed: number; daysTotal: number; expectedPct: number; }; }
export async function fetchMyTarget(month?: string): Promise<TargetPacing> { return api<TargetPacing>('/targets/me', month ? { query: { month } } : undefined); }

/* -------------------------------------------------------------------------- */
/*  Primary Sales — Stockists                                                 */
/* -------------------------------------------------------------------------- */

export interface Stockist {
  id: string;
  name: string;
  ownerName: string | null;
  contactName: string | null;
  contactPerson: string | null;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  gstNo: string | null;
  dlNo: string | null;
  foodLicenseNo: string | null;
  address: string;
  city: string;
  territory: string | null;
  /** Territory master reference; null on rows predating the master. */
  territoryId?: string | null;
  headquarter?: ClientOrgUnitRef | null;
  orgPlacement?: ClientOrgPlacement;
  creditLimit: number | null;
  creditDays: number | null;
  outstandingBalance: number;
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusMeters: number | null;
  orderCount: number;
  createdAt: string;
}

export async function fetchStockists(query?: {
  q?: string; city?: string; page?: number; limit?: number; location?: "missing"; isActive?: boolean;
  headquarterId?: string; routeId?: string; areaId?: string;
}): Promise<{ items: Stockist[]; total: number; totalPages: number }> {
  return api<{ items: Stockist[]; total: number; totalPages: number }>("/stockists", { query: { limit: 30, isActive: true, ...query } });
}

export async function createStockist(input: {
  name: string;
  ownerName?: string;
  contactName?: string;
  contactPerson?: string;
  phone?: string;
  phone2?: string;
  email?: string;
  gstNo?: string;
  dlNo?: string;
  foodLicenseNo?: string;
  address: string;
  city: string;
  territoryId?: string;
  orgPlacement?: ClientOrgPlacementInput;
  territory?: string;
  creditLimit?: number;
  creditDays?: number;
  latitude?: number;
  longitude?: number;
}): Promise<Stockist | PendingClientChange> {
  return api<Stockist>("/stockists", { method: "POST", body: input });
}

export async function updateStockist(id: string, input: Partial<{
  name: string;
  ownerName: string;
  contactName: string;
  contactPerson: string;
  phone: string;
  phone2: string;
  email: string;
  gstNo: string;
  dlNo: string;
  foodLicenseNo: string;
  address: string;
  city: string;
  territoryId: string;
  orgPlacement: ClientOrgPlacementInput;
  territory: string;
  creditLimit: number;
  creditDays: number;
  latitude: number;
  longitude: number;
}>): Promise<Stockist | PendingClientChange> {
  return api<Stockist>(`/stockists/${id}`, { method: "PATCH", body: input });
}

export async function deleteStockist(id: string): Promise<{ ok: boolean }> {
  return api(`/stockists/${id}`, { method: "DELETE" });
}

/* -------------------------------------------------------------------------- */
/*  Primary Sales — Orders                                                    */
/* -------------------------------------------------------------------------- */

export type OrderStatus = "draft" | "confirmed" | "dispatched" | "delivered" | "cancelled";

export interface OrderItem {
  unitSnapshot?:importProductUnits;
  id: string;
  quantity: number;
  freeQty: number;
  unitPrice: number;
  discount: number;
  schemeDiscount: number;
  product: { id: string; name: string; category: string };
}

export interface OrderSchemeBenefit {
  payableSavings: number;
  freeGoodsValue: number;
  totalBenefit: number;
  lines: Array<{ productId: string; schemeDiscount: number; freeQty: number; payableSavings: number; freeGoodsValue: number; totalBenefit: number }>;
}

export type PaymentMode = "cash" | "cheque" | "dd" | "rtgs" | "neft" | "upi" | "credit_note";
export type PaymentStatus = "unpaid" | "partial" | "paid";

export interface Order {
  id: string;
  orderNumber: string;
  version: number;
  orderDate: string;
  deliveryDate: string | null;
  status: OrderStatus;
  invoiceNo: string | null;
  notes: string | null;
  cancelReason: string | null;
  totalValue: number;
  taxableValue: number | null;
  totalGst: number | null;
  totalValueWithGst: number | null;
  paidAmount: number;
  stockistCreditBalance: number;
  payments: Array<{ id: string; amount: number; appliedAmount: number; creditAmount: number; source: string; mode: PaymentMode; collectionDate: string; reference: string | null }>;
  outstandingAmount: number;
  paymentStatus: PaymentStatus;
  paymentMode: PaymentMode | null;
  paymentDate: string | null;
  paymentRef: string | null;
  repId: string;
  repName: string;
  repEmail: string;
  schemeId: string | null;
  schemeVersion: number | null;
  schemeSnapshot: unknown;
  scheme: { id: string; name: string; version: number } | null;
  schemeBenefit: OrderSchemeBenefit | null;
  stockist: { id: string; name: string; city: string };
  items: OrderItem[];
  createdAt: string;
  approvalStatus: string;
  fulfilmentStatus: string;
  currentApproverId: string | null;
  resolutionReason: string | null;
  allowedActions: string[];
  workflow: { phase: string; stage: string; holder?: { name?: string } | null; reason?: string | null };
}

export interface OrderSummary {
  totalOrders: number;
  monthOrders: number;
  totalValue: number;
  totalOutstanding: number;
  statusBreakdown: Array<{ status: OrderStatus; count: number; value: number }>;
}

export async function fetchOrders(query?: {
  status?: OrderStatus;
  repId?: string;
  stockistId?: string;
  q?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}): Promise<{ items: Order[]; total: number; totalPages: number }> {
  return api<{ items: Order[]; total: number; totalPages: number }>("/orders", {
    query: { limit: 50, ...query },
  });
}

export async function fetchOrderSummary(): Promise<OrderSummary> {
  return api<OrderSummary>("/orders/summary");
}

export async function createOrder(input: {
  stockistId: string;
  schemeMode?: "best" | "specific";
  schemeId?: string | null;
  orderDate?: string;
  notes?: string;
  items: Array<{ productId: string; quantity: number; freeQty?: number; unitPrice: number; discount?: number }>;
}): Promise<Order> {
  return api<Order>("/orders", { method: "POST", body: input });
}

export async function updateOrder(
  id: string,
  input: { schemeMode?: "best" | "specific"; schemeId?: string | null; notes?: string; orderDate?: string; items: Array<{ productId: string; quantity: number; freeQty?: number; unitPrice: number; discount?: number }> },
): Promise<Order> {
  return api<Order>(`/orders/${id}`, { method: "PATCH", body: input });
}

export async function deleteOrder(id: string): Promise<{ ok: boolean }> {
  return api(`/orders/${id}`, { method: "DELETE" });
}

export async function updateOrderStatus(
  id: string,
  status: OrderStatus,
  options?: { invoiceNo?: string; cancelReason?: string; otp?: string },
): Promise<Order> {
  return api<Order>(`/orders/${id}/status`, { method: "PATCH", body: { status, ...options } });
}

export async function runPrimaryOrderAction(
  id: string,
  action: string,
  input: { version: number; reason?: string; mutationId?: string },
): Promise<Order> {
  return api<Order>(`/orders/${id}/actions/${action}`, {
    method: "POST",
    body: { ...input, mutationId: input.mutationId ?? `${action}:${id}:${Date.now()}` },
  });
}

export async function recordOrderPayment(
  id: string,
  input: { amount: number; mode: PaymentMode; date: string; ref?: string; proofKey?: string; mutationId?: string },
): Promise<Order> {
  return api<Order>(`/orders/${id}/payment`, {
    method: "POST",
    body: { ...input, mutationId: input.mutationId ?? `payment:${id}:${Date.now()}` },
  });
}

export async function fetchOutstandingOrders(): Promise<{ items: Order[]; totalOutstanding: number }> {
  return api<{ items: Order[]; totalOutstanding: number }>("/orders/outstanding");
}

export async function fetchStockistLedger(stockistId: string): Promise<{
  stockist: Stockist & { creditLimit: number | null; creditDays: number | null; outstandingBalance: number; dlNo: string | null };
  creditSummary: { creditLimit: number | null; outstandingBalance: number; totalBilled: number; totalPaid: number; totalOutstanding: number; utilizationPct: number | null };
  orders: Array<Order & { totalValueWithGst: number; outstanding: number; paymentStatus: PaymentStatus }>;
}> {
  return api(`/stockists/${stockistId}/ledger`);
}

/* -------------------------------------------------------------------------- */
/*  Chemists                                                                  */
/* -------------------------------------------------------------------------- */

export type ChemistTier = "A" | "B" | "C";

export interface Chemist {
  id: string;
  name: string;
  ownerName: string | null;
  stockistId: string | null;
  stockistName: string | null;
  contactName: string | null;
  contactPerson: string | null;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  dlNo: string | null;
  gstNo: string | null;
  foodLicenseNo: string | null;
  address: string;
  city: string;
  district: string | null;
  state: string | null;
  pincode: string | null;
  territory: string | null;
  /** Territory master reference; null on rows predating the master. */
  territoryId?: string | null;
  headquarter?: ClientOrgUnitRef | null;
  orgPlacement?: ClientOrgPlacement;
  tier: ChemistTier;
  creditLimit: number | null;
  creditDays: number | null;
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusMeters: number | null;
  isActive: boolean;
  orderCount: number;
  createdAt: string;
}

export async function fetchChemists(query?: {
  q?: string; city?: string; territory?: string; stockistId?: string;
  tier?: ChemistTier; isActive?: boolean; page?: number; limit?: number; location?: "missing";
  headquarterId?: string; routeId?: string; areaId?: string;
}): Promise<{ items: Chemist[]; total: number; totalPages: number }> {
  return api("/chemists", { query: { limit: 50, isActive: true, ...query } });
}

export async function fetchClientAddressOptions(field: "state" | "district", state?: string): Promise<string[]> {
  const result = await api<{ items: string[] }>("/client-address-options", { query: { field, state: state || undefined, limit: 100 } });
  return result.items;
}

export interface ChemistRecentOrder {
  id: string; orderDate: string; status: string; totalValue: number; repName: string;
}

export interface ChemistInventoryItem {
  productId: string; productName: string; category: string | null; quantity: number; updatedAt: string;
}

export interface ChemistDetail extends Chemist {
  recentOrders: ChemistRecentOrder[];
  inventory: ChemistInventoryItem[];
}

export async function fetchChemist(id: string): Promise<ChemistDetail> {
  return api(`/chemists/${id}`);
}

export async function createChemist(input: Omit<Partial<Chemist>, "orgPlacement" | "headquarter"> & { name: string; orgPlacement?: ClientOrgPlacementInput }): Promise<Chemist | PendingClientChange> {
  return api("/chemists", { method: "POST", body: input });
}

export async function updateChemist(id: string, input: Omit<Partial<Chemist>, "orgPlacement" | "headquarter"> & { orgPlacement?: ClientOrgPlacementInput }): Promise<Chemist | PendingClientChange> {
  return api(`/chemists/${id}`, { method: "PATCH", body: input });
}

export async function deleteChemist(id: string): Promise<{ ok: boolean }> {
  return api(`/chemists/${id}`, { method: "DELETE" });
}

/* -------------------------------------------------------------------------- */
/*  Secondary Orders                                                          */
/* -------------------------------------------------------------------------- */

export type SecondaryOrderStatus =
  | "draft" | "booked" | "invoiced" | "dispatched" | "delivered" | "returned" | "cancelled";

export interface SecondaryOrderItem {
  unitSnapshot?:importProductUnits;
  id: string;
  quantity: number;
  freeQty: number;
  ptr: number;
  discount: number;
  schemeDiscount: number;
  gstPercent: number | null;
  cgst: number | null;
  sgst: number | null;
  product: { id: string; name: string; category: string | null };
}

export interface SecondaryOrder {
  allowedActions?: string[];
  customerType?: "doctor" | "chemist" | "farm";
  customerId?: string;
  customer?: { id: string; name: string; city: string; territoryId?: string };
  customLines?: Array<{ name: string; pack: string; quantity: number; manufacturer?: string; notes?: string }>;
  documentAvailable?: boolean;
  id: string;
  orderNumber: string;
  orderDate: string;
  deliveryDate: string | null;
  status: SecondaryOrderStatus;
  invoiceNo: string | null;
  notes: string | null;
  cancelReason: string | null;
  totalValue: number;
  totalGst: number | null;
  schemeId: string | null;
  schemeVersion?: number | null;
  scheme: { id: string; name: string; type: string } | null;
  schemeBenefit: OrderSchemeBenefit | null;
  repId: string;
  repName: string;
  chemist: { id: string; name: string; city: string; tier: string };
  stockist: { id: string; name: string; city: string; phone?: string | null };
  items: SecondaryOrderItem[];
  createdAt: string;
}

export interface SecondaryOrderSummary {
  totalOrders: number;
  monthOrders: number;
  totalMonthValue: number;
  pendingBooking: number;
  statusBreakdown: Record<string, number>;
}

export async function fetchSecondaryOrders(query?: {
  customerType?: string;
  chemistId?: string; stockistId?: string; repId?: string;
  status?: SecondaryOrderStatus; from?: string; to?: string;
  page?: number; limit?: number;
}): Promise<{ items: SecondaryOrder[]; total: number; totalPages: number }> {
  return api("/secondary-orders", { query: { limit: 20, ...query } });
}

export async function fetchSecondaryOrderSummary(): Promise<SecondaryOrderSummary> {
  return api("/secondary-orders/summary");
}

export async function createSecondaryOrder(input: {
  replacesOrderId?: string;
  chemistId?: string; customerType?: string; customerId?: string; customLines?: Array<{ name: string; pack: string; quantity: number; manufacturer?: string; notes?: string }>; stockistId: string; schemeMode?: "best" | "specific"; schemeId?: string | null;
  orderDate?: string; deliveryDate?: string; notes?: string;
  items: Array<{ productId: string; quantity: number; ptr: number; discount?: number; freeQty?: number }>;
}): Promise<SecondaryOrder> {
  return api("/secondary-orders", { method: "POST", body: input });
}

export async function updateSecondaryOrder(
  id: string,
  input: {
    chemistId?: string; customerType?: string; customerId?: string; customLines?: Array<{ name: string; pack: string; quantity: number; manufacturer?: string; notes?: string }>; stockistId: string; schemeMode?: "best" | "specific"; schemeId?: string | null;
    orderDate?: string; deliveryDate?: string; notes?: string;
    items: Array<{ productId: string; quantity: number; ptr: number; discount?: number; freeQty?: number }>;
  },
): Promise<SecondaryOrder> {
  return api(`/secondary-orders/${id}`, { method: "PATCH", body: input });
}

export async function updateSecondaryOrderStatus(
  id: string,
  status: SecondaryOrderStatus,
  options?: { invoiceNo?: string; cancelReason?: string; otp?: string },
): Promise<SecondaryOrder> {
  return api(`/secondary-orders/${id}/status`, { method: "PATCH", body: { status, ...options } });
}

/* ── Customer confirmation codes ─────────────────────────────────────────────
 *
 * An order leaves draft only once the customer reads back a code texted to the
 * number on their master record. Nothing here can see or choose that code or
 * that number: the server generates one and resolves the other, and the only
 * thing a client ever learns is which phone it went to, masked.
 */

export interface OtpChallenge {
  /** Last two digits only — enough to say which phone, not enough to redirect. */
  maskedPhone: string;
  customerName: string;
  expiresAt: string;
  attemptsRemaining: number;
  resendsRemaining: number;
  /** Seconds until another send is allowed. Zero when one is allowed now. */
  resendAfterSeconds: number;
}

/** Send (or resend) the code that lets a draft order advance. */
export async function sendOrderConfirmationCode(
  kind: "primary" | "secondary",
  id: string,
  status: string,
): Promise<{ challenge: OtpChallenge }> {
  const base = kind === "primary" ? "orders" : "secondary-orders";
  return api<{ challenge: OtpChallenge }>(`/${base}/${id}/otp`, {
    method: "POST",
    body: { status },
  });
}

/** The code already outstanding for this order, if any — so a reload does not resend. */
export async function fetchOrderConfirmationCode(
  kind: "primary" | "secondary",
  id: string,
  status: string,
): Promise<{ challenge: OtpChallenge | null }> {
  const base = kind === "primary" ? "orders" : "secondary-orders";
  return api<{ challenge: OtpChallenge | null }>(`/${base}/${id}/otp`, { query: { status } });
}

export interface OrderOtpSetting {
  enabled: boolean;
  /** Null when the SMS provider is ready; why it is not, otherwise. */
  providerIssue: string | null;
}

export async function fetchOrderOtpSetting(): Promise<{ orderOtp: OrderOtpSetting }> {
  return api<{ orderOtp: OrderOtpSetting }>("/admin/order-otp");
}

/** Super-admin only, server-side. */
export async function updateOrderOtpSetting(enabled: boolean): Promise<{ orderOtp: OrderOtpSetting }> {
  return api<{ orderOtp: OrderOtpSetting }>("/admin/order-otp", { method: "PUT", body: { enabled } });
}

export async function deleteSecondaryOrder(id: string): Promise<{ ok: boolean }> {
  return api(`/secondary-orders/${id}`, { method: "DELETE" });
}

/* -------------------------------------------------------------------------- */
/*  Inventory                                                                 */
/* -------------------------------------------------------------------------- */

export interface StockistInventoryItem extends importProductUnits {
  id: string;
  stockistId: string;
  stockistName: string;
  stockistCity: string;
  productId: string;
  productName: string;
  productCategory: string | null;
  batchId: string | null;
  batchNo: string | null;
  batchExpiry: string | null;
  quantity: number;
  updatedAt: string;
}

export interface ChemistInventoryItem extends importProductUnits {
  id: string;
  chemistId: string;
  chemistName: string;
  chemistCity: string;
  productId: string;
  productName: string;
  category: string | null;
  quantity: number;
  note: string | null;
  repId: string | null;
  updatedAt: string;
}

export interface ExpiryBatch extends importProductUnits {
  id: string;
  batchNo: string;
  productId: string;
  productName: string;
  productCategory: string | null;
  expiryDate: string;
  daysLeft: number;
  severity: "critical" | "warning" | "info";
  availableQty: number;
  status: string;
}

export interface GapItem {
  productId: string;
  productName: string;
  category: string | null;
  primarySales: number;
  secondarySales: number;
  gap: number;
  trend: "loading" | "stockout_risk" | "balanced";
}

export async function fetchStockistInventory(query?: { stockistId?: string; productId?: string; q?: string }): Promise<{ items: StockistInventoryItem[] }> {
  return api("/inventory/stockist", { query });
}

export async function fetchChemistInventory(query?: { chemistId?: string; repId?: string; productId?: string }): Promise<{ items: ChemistInventoryItem[] }> {
  return api("/inventory/chemist", { query });
}

export async function updateChemistInventory(chemistId: string, productId: string, data: { quantity: number; note?: string; unitVersion?: number }): Promise<ChemistInventoryItem> {
  return api(`/inventory/chemist/${chemistId}/product/${productId}`, { method: "PATCH", body: data });
}

export async function fetchExpiryTracker(days?: number): Promise<{ items: ExpiryBatch[] }> {
  return api("/inventory/expiry", { query: { days: days ?? 90 } });
}

export async function receiveStockistStock(data: { stockistId: string; productId: string; batchId?: string; quantity: number; unitVersion?: number; overrideFefo?: boolean; overrideReason?: string }): Promise<{ ok: boolean }> {
  return api("/inventory/stockist/receive", { method: "POST", body: { ...data, mutationId: crypto.randomUUID() } });
}

export async function receiveCompanyStock(input: {
  unitVersion?: number;
  productId: string;
  batchNo: string;
  expiryDate: string;
  quantity: number;
  manufacturedDate?: string;
  stockClass: InventoryStockClass;
  receiptReference: string;
  supplier?: string;
  notes?: string;
}): Promise<{ ok: boolean; product: { name: string; stock: number }; batch: { id: string; batchNo: string; availableQty: number } }> {
  return api("/inventory/company/receive", { method: "POST", body: { ...input, mutationId: crypto.randomUUID() } });
}

export async function fetchInventoryGap(params?: { month?: string }): Promise<{ month: string; items: GapItem[] }> {
  return api("/inventory/gap", { query: params });
}

export async function fetchCompanyInventory(): Promise<{ items: Array<importProductUnits & { id: string; name: string; category: string | null; stock: number; reorderThreshold: number; mrp: number; pts: number | null; ptr: number | null; hsnCode: string | null; gstPercent: number | null; packSize: number; batches: Array<{ id: string; batchNo: string; availableQty: number; expiryDate: string; daysLeft: number }> }> }> {
  return api("/inventory/company");
}

export async function adjustCompanyStock(data: { productId: string; batchId: string; delta: number; reason: string; unitVersion?: number }): Promise<{ ok: boolean; product: { name: string; stock: number }; adjustment: number }> {
  return api("/inventory/company/adjust", { method: "POST", body: { ...data, mutationId: crypto.randomUUID() } });
}

/* -------------------------------------------------------------------------- */
/*  Batches                                                                   */
/* -------------------------------------------------------------------------- */

export type BatchStatus = "active" | "quarantine" | "expired" | "recalled";
export type InventoryStockClass = "saleable" | "free_sample" | "promotional_input";

export interface ProductBatch extends importProductUnits {
  id: string;
  batchNo: string;
  productId: string;
  productName: string | undefined;
  productCategory: string | null | undefined;
  manufacturedDate: string | null;
  expiryDate: string;
  daysLeft: number;
  quantity: number;
  availableQty: number;
  receivedQty?: number;
  reservedQty?: number;
  physicalOnHand?: number;
  usableAvailable?: number;
  heldQty?: number;
  fefoPosition?: number | null;
  useFirst?: boolean;
  status: BatchStatus;
  stockClass: InventoryStockClass;
  receiptReference: string | null;
  supplier: string | null;
  receiptNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function fetchBatches(query?: { productId?: string; status?: BatchStatus; stockClass?: InventoryStockClass; expiringWithinDays?: number; inStockOnly?: string; page?: number; limit?: number }): Promise<{ items: ProductBatch[]; total: number; totalPages: number }> {
  return api("/batches", { query: { limit: 200, ...query } });
}

export async function createBatch(input: {
  unitVersion?: number;
  productId: string; batchNo: string; expiryDate: string;
  quantity: number; manufacturedDate?: string; stockClass: InventoryStockClass;
  receiptReference: string; supplier?: string; receiptNotes?: string;
}): Promise<ProductBatch> {
  return api("/batches", { method: "POST", body: { ...input, mutationId: crypto.randomUUID() } });
}

export async function updateBatch(id: string, data: { status: BatchStatus; reason: string }): Promise<ProductBatch> {
  return api(`/batches/${id}`, { method: "PATCH", body: { ...data, mutationId: crypto.randomUUID() } });
}

export async function adjustBatch(id: string, data: { delta: number; reason: string }): Promise<ProductBatch> {
  return api(`/batches/${id}/adjust`, { method: "POST", body: { ...data, mutationId: crypto.randomUUID() } });
}

export interface InventoryExceptionItem {
  id: string; type: string; severity: string; status: string; referenceType?: string | null; referenceId?: string | null;
  details?: unknown; createdAt: string; product: { name: string }; batch: { batchNo: string; expiryDate: string; status: BatchStatus; availableQty: number };
}

export async function fetchInventoryExceptions(status: "open" | "resolved" = "open"): Promise<{ items: InventoryExceptionItem[]; total: number }> {
  return api("/batches/exceptions", { query: { status, limit: 100 } });
}

export async function resolveInventoryException(id: string, data: { resolution: "reallocated" | "supplier_return" | "write_off" | "destroyed" | "corrected" | "acknowledged"; quantity?: number; reason: string }) {
  return api(`/batches/exceptions/${id}/resolve`, { method: "POST", body: { ...data, mutationId: crypto.randomUUID() } });
}

export async function fetchInventoryExpirySettings(): Promise<{ thresholds: number[]; fefoEnforced: boolean }> {
  return api("/batches/settings/expiry");
}

export async function updateInventoryExpirySettings(data: { thresholds: number[]; fefoEnforced: boolean; reason: string }): Promise<{ thresholds: number[]; fefoEnforced: boolean }> {
  return api("/batches/settings/expiry", { method: "PUT", body: data });
}

export interface InventoryReconciliationIssue {
  code: string;
  productId: string;
  productName: string;
  batchId?: string;
  batchNo?: string;
  recorded?: number;
  expected?: number;
  quantity?: number;
  availableQty?: number;
  reserved?: number;
  status?: string;
}

export async function fetchInventoryReconciliation(): Promise<{ asOf: string; issueCount: number; issues: InventoryReconciliationIssue[] }> {
  return api("/batches/reconciliation");
}

export async function applyInventoryReconciliation(productId: string, reason: string): Promise<{ ok: boolean; usableStock: number }> {
  return api(`/batches/reconciliation/${productId}/apply`, {
    method: "POST",
    body: { reason, mutationId: crypto.randomUUID() },
  });
}

export async function deleteBatch(id: string): Promise<{ ok: boolean }> {
  return api(`/batches/${id}`, { method: "DELETE" });
}

export async function bulkUploadBatches(rows: Array<{
  productId?: string; productName?: string; batchNo: string; expiryDate: string; quantity: number;
  manufacturedDate?: string; stockClass: InventoryStockClass; receiptReference: string;
  supplier?: string; receiptNotes?: string;
}>): Promise<{ created: number; errors: Array<{ batchNo: string; productName: string; error: string }> }> {
  return api("/batches/bulk", { method: "POST", body: { rows } });
}

export async function validateBulkBatches(rows: Parameters<typeof bulkUploadBatches>[0], options: { sampleOnly?: boolean } = {}): Promise<{
  valid: Array<{ row: number; productId: string; productName: string; batchNo: string; stockClass: InventoryStockClass }>;
  errors: Array<{ row: number; batchNo: string; productName: string; error: string }>;
  token: string | null;
}> {
  return api("/batches/bulk/validate", { method: "POST", body: { rows, ...(options.sampleOnly ? { sampleOnly: true } : {}) } });
}

export async function commitBulkBatches(rows: Parameters<typeof bulkUploadBatches>[0], token: string, options: { sampleOnly?: boolean } = {}): ReturnType<typeof bulkUploadBatches> {
  return api("/batches/bulk/commit", { method: "POST", body: { rows, token, ...(options.sampleOnly ? { sampleOnly: true } : {}) } });
}

/* -------------------------------------------------------------------------- */
/*  Trade Schemes                                                             */
/* -------------------------------------------------------------------------- */

export type SchemeType = "quantity_break" | "flat_discount" | "free_goods" | "value_slab" | "combo";
export type SchemeEffectiveStatus = "active" | "scheduled" | "expired" | "inactive" | "invalid";

export interface SalesScheme {
  id: string;
  name: string;
  type: SchemeType;
  principalId: string | null;
  principalName: string | null;
  appliesTo: string;
  startDate: string;
  endDate: string;
  isActive: boolean;
  effectiveStatus: SchemeEffectiveStatus;
  isApplicableNow: boolean;
  durationDays: number;
  validationIssues: string[];
  version: number;
  recommended?: boolean;
  preview?: {
    payableSavings: number;
    freeGoodsValue: number;
    totalBenefit: number;
    lines: Array<{ productId: string; schemeDiscount: number; freeQty: number; payableSavings: number; freeGoodsValue: number; totalBenefit: number }>;
  };
  conditions: Record<string, unknown>;
  benefits: Record<string, unknown>;
  applicableTo: string;
  products: Array<{ id: string; name: string }>;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

export async function fetchSchemes(query?: { isActive?: boolean; status?: SchemeEffectiveStatus; principalId?: string; type?: SchemeType; page?: number; limit?: number }): Promise<{ items: SalesScheme[]; statusCounts: Record<SchemeEffectiveStatus, number>; total: number; totalPages: number }> {
  return api("/schemes", { query: { limit: 50, ...query } });
}

export async function fetchApplicableSchemes(query: { chemistId?: string; totalValue?: number; productIds?: string }): Promise<{ items: SalesScheme[] }> {
  return api("/schemes/applicable", { query });
}

export async function evaluateApplicableSchemes(input: {
  orderKind: "primary" | "secondary";
  customerId: string;
  customerType: "doctor" | "chemist" | "farm" | "stockist";
  lines: Array<{ productId: string; quantity: number; manualDiscount: number }>;
}): Promise<{ items: SalesScheme[]; bestSchemeId: string | null }> {
  return api("/schemes/applicable", { method: "POST", body: input });
}

export async function createScheme(input: {
  name: string; type: SchemeType; appliesTo?: string;
  startDate: string; endDate: string; principalId?: string;
  conditions: Record<string, unknown>; benefits: Record<string, unknown>;
  productIds?: string[]; applicableTo?: string;
}): Promise<SalesScheme> {
  return api("/schemes", { method: "POST", body: input });
}

export async function updateScheme(id: string, input: Partial<Parameters<typeof createScheme>[0]> & { isActive?: boolean }): Promise<SalesScheme> {
  return api(`/schemes/${id}`, { method: "PATCH", body: input });
}
export async function deleteScheme(id: string): Promise<{ ok: boolean; deactivated?: boolean }> {
  return api(`/schemes/${id}`, { method: "DELETE" });
}

export async function bulkCreateSchemes(rows: Array<{
  name: string;
  type: SchemeType;
  appliesTo?: "primary" | "secondary" | "both";
  startDate: string;
  endDate: string;
  isActive?: boolean;
  applicableTo?: string;
  minValue?: number;
  benefitType?: string;
  benefitValue?: number;
  productNames?: string;
}>): Promise<{ created: number; failed: number; results: Array<{ index: number; status: string; id?: string; error?: string }> }> {
  return api("/schemes/bulk", { method: "POST", body: { rows } });
}

/* ─────────────────────────────────────────────────────────────────────────── */
/*  Live Tracking                                                              */
/* ─────────────────────────────────────────────────────────────────────────── */

export interface LiveRep {
  mrId: string;
  name: string;
  role: string;
  territory: { id: string; name: string } | null;
  /**
   * Null until the rep's first location batch of the session lands.
   *
   * A rep is listed from the moment they check in — the list is the union of
   * "has a live session today" and "has a location row", not just the latter —
   * so "checked in, no fix yet" is a real state rather than an absence. Guard
   * with `isPlottable` before mapping.
   */
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  battery: number | null;
  lastSeen: string | null;
  lastEvidenceAt: string | null;
  lastTrustedEvidenceAt: string | null;
  lastEvidenceReceivedAt: string | null;
  status: "online" | "away" | "offline";
  /** What the status pill shows — On break, Checked out, weak GPS. Absent from older API builds. */
  presence?: RepPresence;
  /**
   * Derived server-side from the session first and the location second, so a
   * checked-out rep cannot read as live merely because their last fix was
   * recent. Prefer this over `status` for anything a manager reads.
   */
  liveState: "live" | "recent" | "stale" | "awaiting_location" | "checked_out";
  todayVisits: number;
  fieldDay: {
    id: string;
    status: string;
    trackingHealth: string;
    captureState?: string;
    uploadState?: string;
    pendingPoints?: number;
    clientLastCapturedAt?: string | null;
    lastAcknowledgedSequence?: number;
    serviceRestartCount?: number;
    batteryRestricted?: boolean | null;
    startedAt: string;
    effectiveCheckoutAt: string | null;
    completedStops: number;
    plannedStops: number;
    nextStop: string | null;
    openAlerts: Array<{ id: string; severity: string; type: string }>;
    requiresReview: boolean;
    /**
     * `status` no longer says whether tracking is running: a `paused` day is
     * checked out but resumable. These three answer "is this rep out right
     * now, and how much have they actually worked?" without the caller having
     * to reconstruct it from the segment list.
     */
    checkedIn: boolean;
    sessionCount: number;
    workedMinutes: number;
  } | null;
}

export interface TrailVisit {
  id: string;
  doctorName: string;
  status: string;
  scheduledAt: string | null;
  lat: number | null;
  lng: number | null;
  arriveTs: number | null;
  departTs: number | null;
  fieldDayStopId?: string;
  photoVerificationId?: string | null;
  meetingOutcome?: Record<string, unknown> | null;
  deviationReason?: string | null;
  distanceFromStopM?: number | null;
  accuracy?: number | null;
}

/**
 * One check-in → check-out work session.
 *
 * A rep checks out for lunch and back in afterwards; each period has its own
 * route, distance and duration. Drawing the day as one polyline joined the
 * legs and put a straight line through every break.
 */
export interface TrailSegment {
  id: string;
  sequence: number;
  status: "active" | "completed" | "auto_closed";
  startedAt: string;
  endedAt: string | null;
  effectiveEndAt: string | null;
  autoCloseReason: string | null;
  distanceKm: number;
  activeMin: number;
  pointCount: number;
  trail: [number, number, number, number, number?][];
  verifiedTrail?: [number, number, number, number, number?][];
  verifiedLegs?: [number, number, number, number, number?][][];
  displayTrail?: [number, number, number, number, number?][];
  displayLegs?: [number, number, number, number, number?][][];
  displaySource?: "road_matched" | "verified_gps";
}

export interface DailyTrailData {
  mr: { id: string; name: string; role: string };
  date: string;
  trail: [number, number, number, number, number?][];
  verifiedTrail: [number, number, number, number, number?][];
  displayTrail: [number, number, number, number, number?][];
  displaySource: "road_matched" | "verified_gps";
  /** Empty for a day recorded before work sessions were split out. */
  segments: TrailSegment[];
  stats: {
    distanceKm: number;
    activeMin: number;
    pointCount: number;
    avgSpeed: number;
    maxSpeed: number;
    travelDiagnostics?: TravelDiagnostics | null;
  };
  visits: TrailVisit[];
  fieldDay?: {
    id: string;
    status: string;
    startedAt: string;
    endedAt: string | null;
    effectiveCheckoutAt: string | null;
    autoCloseReason: string | null;
    trackingHealth: string;
    lastEvidenceAt?: string | null;
    lastTrustedEvidenceAt?: string | null;
    lastEvidenceReceivedAt?: string | null;
    captureState?: string;
    uploadState?: string;
    pendingPoints?: number;
    clientLastCapturedAt?: string | null;
    lastAcknowledgedSequence?: number;
    serviceRestartCount?: number;
    batteryRestricted?: boolean | null;
    requiresReview: boolean;
    alerts: Array<{ id: string; severity: string; type: string; title: string; body: string }>;
  } | null;
}

export interface TrackingSummary {
  totalMrs: number;
  online: number;
  away: number;
  offline: number;
  /** Checked out between check-ins. Absent from older API builds. */
  onBreak?: number;
  withLocationToday: number;
}

/**
 * Reps with a known position.
 *
 * `territoryId` has always been accepted by `GET /tracking/live` — a manager
 * is scoped to their own territory automatically, and an admin can narrow to
 * any one — but no client ever sent it, so an admin watching a nationwide team
 * had no way to focus.
 */
export async function fetchLiveTracking(territoryId?: string): Promise<{ reps: LiveRep[] }> {
  return api("/tracking/live", { query: territoryId ? { territoryId } : {} });
}

export async function fetchDailyTrail(mrId: string, date?: string): Promise<DailyTrailData> {
  return api("/tracking/daily", { query: { mrId, ...(date ? { date } : {}) } });
}

export async function fetchTrackingSummary(territoryId?: string): Promise<TrackingSummary> {
  return api("/tracking/summary", { query: territoryId ? { territoryId } : {} });
}

/* ── Field-day manager console ──────────────────────────────────────────────
 * `/field-days/manager/*` has existed on the API since field days shipped, but
 * had no web client at all — the Flutter app was the only consumer. A manager
 * working at a desk could not see live sessions or action the alert queue the
 * backend generates.
 */

export interface FieldDayAlert {
  id: string;
  sessionId: string;
  mrId: string;
  type: string;
  severity: "info" | "warning" | "high" | "critical";
  title: string;
  body: string;
  confidence: number;
  status: "open" | "acknowledged" | "resolved";
  escalationLevel: number;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolution: string | null;
  evidence?: Record<string, unknown> | null;
  mr?: { id: string; name: string; territory?: { id: string; name: string } | null } | null;
  session?: { id: string; workDate: string; stops?: Array<{ id: string; name: string; entityType: string; entityId: string | null }> } | null;
}

export interface FieldDayStop {
  id: string;
  name: string;
  entityType: string;
  order: number;
  status: string;
  plannedLat: number | null;
  plannedLng: number | null;
  actualLat: number | null;
  actualLng: number | null;
  arrivedAt: string | null;
  checkedInAt: string | null;
  completedAt: string | null;
  distanceFromStopM: number | null;
  deviationReason: string | null;
  photoVerificationId: string | null;
}

export interface FieldDaySession {
  id: string;
  mrId: string;
  workDate: string;
  status: string;
  trackingHealth: string;
  requiresReview: boolean;
  reviewReason: string | null;
  startedAt: string;
  endedAt: string | null;
  effectiveCheckoutAt: string | null;
  autoCloseReason: string | null;
  distanceKm: number;
  lastEvidenceAt: string | null;
  lastTrustedEvidenceAt?: string | null;
  lastEvidenceReceivedAt?: string | null;
  clientCaptureState?: string;
  clientUploadState?: string;
  clientPendingPoints?: number;
  clientLastCapturedAt?: string | null;
  clientLastAckSequence?: number;
  clientServiceRestarts?: number;
  clientBatteryRestricted?: boolean | null;
  mr?: { id: string; name: string; territory?: { id: string; name: string } | null } | null;
  stops?: FieldDayStop[];
  alerts?: FieldDayAlert[];
  points?: Array<{ lat: number; lng: number; capturedAt: string; speed: number | null }>;
}

export async function fetchLiveFieldDays(territoryId?: string): Promise<{ sessions: FieldDaySession[]; serverTime: string }> {
  return api("/field-days/manager/live", { query: territoryId ? { territoryId } : {} });
}

export async function fetchFieldDaySession(id: string): Promise<{ session: FieldDaySession; serverTime: string }> {
  return api(`/field-days/manager/${id}`);
}

export async function fetchOpenFieldDayAlerts(territoryId?: string): Promise<{ alerts: FieldDayAlert[] }> {
  return api("/field-days/manager/alerts/open", { query: territoryId ? { territoryId } : {} });
}

export async function acknowledgeFieldDayAlert(alertId: string): Promise<void> {
  await api(`/field-days/manager/alerts/${alertId}/acknowledge`, { method: "PATCH" });
}

export async function resolveFieldDayAlert(alertId: string, resolution: string): Promise<void> {
  await api(`/field-days/manager/alerts/${alertId}/resolve`, {
    method: "PATCH",
    body: { resolution },
  });
}

export async function fetchCheckpointPhoto(id: string): Promise<{ mimeType: string; imageBase64: string }> {
  return api(`/selfie/${id}/image`);
}

/* -------------------------------------------------------------------------- */
/*  A1 — Tour Plan (MTP) + Coverage                                           */
/* -------------------------------------------------------------------------- */

export type TourPlanStatus = "draft" | "submitted" | "approved" | "rejected" | "revising" | "revision_requested";
export type WorkType = "field" | "office" | "meeting" | "training" | "travel" | "leave" | "holiday";

export interface TourPlanDay {
  id?: string;
  date: string;
  workType: WorkType;
  territoryId?: string | null;
  doctorIds: string[];
  chemistIds: string[];
  stockistIds?: string[];
  farmIds?: string[];
  routeOrder?: string[] | null;
  estimatedKm?: number | null;
  jointWithId?: string | null;
  notes?: string | null;
  sampleSelections?: TourPlanSampleSelection[];
  detailingSelections?: TourPlanDetailingSelection[];
}

export interface TourPlanDetailingSelection {
  targetType: "doctor" | "chemist" | "stockist" | "farm";
  targetId: string;
  assetId: string;
  assetTitle?: string;
  assetVersion?: number;
  productName?: string | null;
}

export interface TourPlanSampleSelection {
  unitVersion?: number;
  unitSnapshot?: importProductUnits;
  doctorId: string;
  doctorName?: string;
  productId: string;
  productName?: string;
  quantity: number;
  allocations?: Array<{
    batchId: string;
    batchNo?: string;
    expiryDate?: string;
    quantity: number;
  }>;
}

export interface TourPlanReview {
  totals: {
    plannedDays: number;
    fieldDays: number;
    stops: number;
    doctors: number;
    sampleUnits: number;
    detailingMaterials: number;
  };
  days: Array<{
    date: string;
    workType: WorkType;
    territory: { id: string; name: string; city?: string | null } | null;
    stops: Array<{
      id: string;
      type: "doctor" | "chemist" | "stockist" | "farm";
      name: string;
      code?: string | null;
      city?: string | null;
      headquarter?: { id: string; name: string } | null;
      orgPlacement?: {
        route: { id: string; name: string } | null;
        area: { id: string; name: string } | null;
      };
      sequence: number;
    }>;
    samples: TourPlanSampleSelection[];
    detailings: TourPlanDetailingSelection[];
    jointWith: { id: string; name: string } | null;
    estimatedKm: number | null;
    notes: string | null;
  }>;
}

export interface TourPlan {
  id: string;
  repId: string;
  repName: string | null;
  month: string;
  status: TourPlanStatus;
  approverComment: string | null;
  repRevisionNote: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  version?: number;
  approvedRevision?: number;
  /** Tenant-local first editable date, YYYY-MM-DD, calculated by the server. */
  editableFrom?: string;
  days: TourPlanDay[];
  review?: TourPlanReview;
}

export interface TourPlanAmendment {
  id: string;
  tourPlanId: string;
  repId: string;
  month: string;
  status: "submitted" | "returned" | "withdrawn" | "expired" | "approved" | "approved_with_expired_dates";
  version: number;
  days: TourPlanDay[];
  currentApproverId?: string | null;
  submitterComment?: string | null;
  reviewerComment?: string | null;
  submittedAt: string;
  tourPlan?: { id: string; repId: string; month: string; version: number; rep: { name: string } };
}

export async function submitTourPlanAddedDays(id: string, days: TourPlanDay[], expectedVersion?: number, comment?: string) {
  return api<{ amendment: TourPlanAmendment; plan?: TourPlan | null; expiredDates?: string[] }>(`/tour-plan/${id}/amendments`, {
    method: "POST",
    body: { days, expectedVersion, comment },
  });
}

export async function fetchTourPlanAmendments(id: string) {
  return api<{ items: TourPlanAmendment[]; editableFrom: string; enabled: boolean }>(`/tour-plan/${id}/amendments`);
}

export async function fetchPendingTourPlanAmendments() {
  return api<{ items: TourPlanAmendment[]; editableFrom: string }>("/tour-plan/amendments/pending");
}

export async function approveTourPlanAmendment(id: string, comment?: string) {
  return api<{ status: string; expiredDates: string[]; plan?: TourPlan | null }>(`/tour-plan/amendments/${id}/approve`, { method: "PATCH", body: { comment } });
}

export async function returnTourPlanAmendment(id: string, comment?: string) {
  return api<{ item: TourPlanAmendment }>(`/tour-plan/amendments/${id}/return`, { method: "PATCH", body: { comment } });
}

export async function withdrawTourPlanAmendment(id: string) {
  return api<{ item: TourPlanAmendment }>(`/tour-plan/amendments/${id}/withdraw`, { method: "PATCH" });
}

export async function resubmitTourPlanAmendment(id: string, days: TourPlanDay[], expectedVersion?: number, comment?: string) {
  return api<{ item: TourPlanAmendment }>(`/tour-plan/amendments/${id}/resubmit`, {
    method: "PATCH",
    body: { days, expectedVersion, comment },
  });
}

export async function fetchTourPlans(query?: { month?: string; status?: TourPlanStatus; mrId?: string }): Promise<{ items: TourPlan[] }> {
  return api<{ items: TourPlan[] }>("/tour-plan", { query });
}

export async function fetchPendingTourPlans(): Promise<{ items: TourPlan[] }> {
  return api<{ items: TourPlan[] }>("/tour-plan/pending");
}

export async function fetchMyTourPlan(month: string): Promise<{ plan: TourPlan | null }> {
  return api<{ plan: TourPlan | null }>("/tour-plan/me", { query: { month } });
}

export async function saveTourPlan(input: { month: string; days: TourPlanDay[]; expectedVersion?: number }): Promise<TourPlan> {
  return api<TourPlan>("/tour-plan", { method: "POST", body: { ...input, sampleSnapshotVersion: 1, detailingSnapshotVersion: 1 } });
}

export interface NearbyStop {
  type: "doctor" | "chemist" | "stockist" | "farm";
  id: string;
  name: string;
  code: string | null;
  city: string | null;
  lat: number;
  lng: number;
  distanceKm: number;
}

export async function fetchNearbyStops(params: {
  lat: number; lng: number; radiusKm?: number; types?: string; territoryId?: string;
}): Promise<{ centre: { lat: number; lng: number }; radiusKm: number; count: number; stops: NearbyStop[] }> {
  return api("/tour-plan/nearby", { query: { lat: params.lat, lng: params.lng, radiusKm: params.radiusKm ?? 10, ...(params.types ? { types: params.types } : {}), ...(params.territoryId ? { territoryId: params.territoryId } : {}) } });
}

export async function fetchTourPlanDoctorOptions(territoryId: string, q?: string): Promise<Doctor[]> {
  const response = await api<{ items: Array<{
    id: string; name: string; specialty: string; city: string; tier: "A" | "B" | "C";
    latitude: number | null; longitude: number | null;
  }> }>("/tour-plan/options", { query: { territoryId, type: "doctor", ...(q ? { q } : {}) } });
  return response.items.map((doctor) => ({
    ...doctor,
    territoryId,
    hospital: "",
    potential: doctor.tier,
    lastVisit: "",
  }));
}

export type TourPlanClientType = "doctor" | "chemist" | "stockist" | "farm";

export interface TourPlanClientOption {
  id: string;
  name: string;
  city: string | null;
  ownerName?: string | null;
  specialty?: string | null;
  tier?: "A" | "B" | "C";
  latitude: number | null;
  longitude: number | null;
  headquarter?: { id: string; name: string } | null;
  orgPlacement?: {
    route: { id: string; name: string } | null;
    area: { id: string; name: string } | null;
  };
}

export interface TourPlanOrgRoute {
  id: string;
  name: string;
  headquarterId: string;
  counts: {
    doctor: number;
    chemist: number;
    stockist: number;
    farm: number;
    total: number;
  };
  isEmpty: boolean;
}

export interface TourPlanRouteClient {
  id: string;
  type: TourPlanClientType;
  name: string;
  code?: string | null;
  city?: string | null;
  specialty?: string | null;
  ownerName?: string | null;
  tier?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  hasCoordinates: boolean;
  route: { id: string; name: string };
  area: { id: string; name: string } | null;
}

/**
 * Territory-scoped client options for the day editor. The server remains the
 * authority for operational territory access; this endpoint is deliberately
 * used for every client type so a cached tenant-wide directory cannot leak
 * into Tour Plan selection.
 */
export async function fetchTourPlanClientOptions(
  territoryId: string,
  type: TourPlanClientType,
  q?: string,
): Promise<TourPlanClientOption[]> {
  const response = await api<{ items: TourPlanClientOption[] }>("/tour-plan/options", {
    query: { territoryId, type, ...(q ? { q } : {}), limit: 200 },
  });
  return response.items;
}

export async function fetchTourPlanOrgRoutes(territoryId: string): Promise<TourPlanOrgRoute[]> {
  const response = await api<{ items: TourPlanOrgRoute[] }>("/tour-plan/org-routes", {
    query: { territoryId },
  });
  return response.items;
}

export async function fetchTourPlanRouteClients(
  territoryId: string,
  routeId: string,
): Promise<TourPlanRouteClient[]> {
  const response = await api<{ items: TourPlanRouteClient[] }>(
    `/tour-plan/org-routes/${routeId}/clients`,
    { query: { territoryId } },
  );
  return response.items;
}

export interface GeocodeResult { displayName: string; lat: number; lng: number }

export async function geocodePlace(q: string): Promise<{ results: GeocodeResult[] }> {
  return api("/tour-plan/geocode", { query: { q } });
}

export async function optimizeTourRoute(stops: Array<{ id?: string; lat: number; lng: number }>): Promise<{
  order: number[];
  orderedStops: Array<{ id?: string; lat: number; lng: number }>;
  estimatedKm: number;
  estimatedMinutes: number;
  geometry: unknown;
}> {
  return api("/tour-plan/optimize", { method: "POST", body: { stops } });
}

export async function submitTourPlan(id: string): Promise<TourPlan> {
  return api<TourPlan>(`/tour-plan/${id}/submit`, { method: "PATCH" });
}

export async function approveTourPlan(id: string, comment?: string): Promise<TourPlan> {
  return api<TourPlan>(`/tour-plan/${id}/approve`, { method: "PATCH", body: { comment } });
}

export async function rejectTourPlan(id: string, comment?: string): Promise<TourPlan> {
  return api<TourPlan>(`/tour-plan/${id}/reject`, { method: "PATCH", body: { comment } });
}

export async function fetchTourPlan(id: string): Promise<TourPlan> {
  return api<TourPlan>(`/tour-plan/${id}`);
}

export async function deleteTourPlan(id: string): Promise<void> {
  await api(`/tour-plan/${id}`, { method: "DELETE" });
}

export async function withdrawTourPlan(id: string): Promise<TourPlan> {
  return api<TourPlan>(`/tour-plan/${id}/withdraw`, { method: "PATCH" });
}

export async function requestPlanRevision(id: string, comment: string): Promise<TourPlan> {
  return api<TourPlan>(`/tour-plan/${id}/request-revision`, { method: "PATCH", body: { comment } });
}

export interface CoveragePlan {
  repId: string;
  tierAFreq: number;
  tierBFreq: number;
  tierCFreq: number;
  coverageTargetPct: number;
}

export interface CoverageMetrics {
  month: string;
  universe: number;
  visited: number;
  coveragePct: number;
  callAverage: number;
  totalCalls: number;
  missedCount: number;
  byTier: Record<"A" | "B" | "C", { universe: number; visited: number; totalCalls: number }>;
  overdueCount: number;
}

export async function fetchMyCoverage(month?: string): Promise<{ plan: CoveragePlan; metrics: CoverageMetrics }> {
  return api<{ plan: CoveragePlan; metrics: CoverageMetrics }>("/coverage/me", month ? { query: { month } } : undefined);
}

export interface CoverageGap {
  doctorId: string;
  name: string;
  specialty: string;
  city: string;
  tier: string;
  lastVisitAt: string | null;
  gapDays: number | null;
  hasOverduePlan: boolean;
}

export async function fetchMyCoverageGaps(month?: string): Promise<{ items: CoverageGap[] }> {
  return api<{ items: CoverageGap[] }>("/coverage/me/gaps", month ? { query: { month } } : undefined);
}

export async function saveCoveragePlan(input: CoveragePlan): Promise<CoveragePlan> {
  return api<CoveragePlan>("/coverage/plan", { method: "PUT", body: input });
}

export interface TeamCoverageRow extends CoverageMetrics {
  repId: string;
  repName: string;
}

export async function fetchTeamCoverage(month?: string): Promise<{ items: TeamCoverageRow[] }> {
  return api<{ items: TeamCoverageRow[] }>("/coverage/team", month ? { query: { month } } : undefined);
}

export interface EntityCoverageMetrics {
  month: string;
  entity: "chemist" | "farm";
  universe: number;
  visited: number;
  coveragePct: number;
  callAverage: number;
  totalCalls: number;
  overdueCount: number;
}

export interface TeamEntityCoverageRow extends EntityCoverageMetrics {
  repId: string;
  repName: string;
}

export async function fetchMyEntityCoverage(
  entity: "chemists" | "farms",
  month?: string,
): Promise<{ metrics: EntityCoverageMetrics }> {
  return api<{ metrics: EntityCoverageMetrics }>(`/coverage/me/${entity}`, month ? { query: { month } } : undefined);
}

export async function fetchTeamEntityCoverage(
  entity: "chemists" | "farms",
  month?: string,
): Promise<{ items: TeamEntityCoverageRow[] }> {
  return api<{ items: TeamEntityCoverageRow[] }>(`/coverage/team/${entity}`, month ? { query: { month } } : undefined);
}

export interface RepCoverageDetail {
  rep: { id: string; name: string; email: string };
  plan: CoveragePlan;
  metrics: CoverageMetrics;
}

export async function fetchRepCoverage(repId: string, month?: string): Promise<RepCoverageDetail> {
  return api<RepCoverageDetail>(`/coverage/rep/${repId}`, month ? { query: { month } } : undefined);
}

export async function fetchRepGaps(repId: string, month?: string): Promise<{ items: CoverageGap[] }> {
  return api<{ items: CoverageGap[] }>(`/coverage/rep/${repId}/gaps`, month ? { query: { month } } : undefined);
}

/* -------------------------------------------------------------------------- */
/*  A3 — Org hierarchy                                                        */
/* -------------------------------------------------------------------------- */

export type OrgUnitType = "zone" | "region" | "area" | "hq";

export type ClientOrgUnitRef = { id: string; name: string };
export type ClientOrgPlacement = {
  route: ClientOrgUnitRef | null;
  area: ClientOrgUnitRef | null;
};
export type ClientOrgPlacementInput = {
  route: { id: string } | { name: string };
  area?: { id: string } | { name: string } | null;
} | null;

export interface OrgUnit {
  id: string;
  name: string;
  type: OrgUnitType;
  parentId: string | null;
  headUserId: string | null;
  headName: string | null;
  memberCount: number;
}

export interface OrgRollup {
  unitIds: number;
  territories: number;
  reps: number;
  visits: number;
  dcrs: number;
  primarySales: number;
  secondarySales: number;
}

export async function fetchOrgUnits(): Promise<{ items: OrgUnit[] }> {
  return api<{ items: OrgUnit[] }>("/org");
}

export async function fetchOrgPlacementOptions(input: {
  territoryId: string;
  level: "route" | "area";
  routeId?: string;
  q?: string;
}): Promise<{ items: Array<{ id: string; name: string; type: "zone" | "area"; parentId: string }> }> {
  return api("/org/placement-options", { query: input });
}

export async function createOrgUnit(input: { name: string; type: OrgUnitType; parentId?: string | null; headUserId?: string | null }): Promise<OrgUnit> {
  return api<OrgUnit>("/org", { method: "POST", body: input });
}

export async function updateOrgUnit(id: string, input: Partial<{ name: string; type: OrgUnitType; parentId: string | null; headUserId: string | null }>): Promise<OrgUnit> {
  return api<OrgUnit>(`/org/${id}`, { method: "PATCH", body: input });
}

export async function deleteOrgUnit(id: string): Promise<void> {
  await api<unknown>(`/org/${id}`, { method: "DELETE" });
}

export async function assignUserToOrgUnit(userId: string, orgUnitId: string | null): Promise<void> {
  await api<unknown>("/org/assign", { method: "POST", body: { userId, orgUnitId } });
}

export async function fetchOrgRollup(id: string): Promise<OrgRollup> {
  return api<OrgRollup>(`/org/${id}/rollup`);
}

/** A territory as it appears on the org tree. */
export interface OrgTreeTerritory {
  id: string;
  name: string;
  city: string;
  orgUnitId: string | null;
  managerId: string | null;
  managerName: string | null;
  repCount: number;
}

export interface OrgTreeNode extends OrgUnit {
  depth: number;
  children: OrgTreeNode[];
  territories: OrgTreeTerritory[];
  /** This unit and everything beneath it. */
  territoryCount: number;
}

export interface OrgTree {
  roots: OrgTreeNode[];
  /** Territories linked to no area — unreachable from every branch of the tree. */
  unmapped: OrgTreeTerritory[];
  totals: {
    units: number;
    territories: number;
    mapped: number;
    unmapped: number;
    emptyAreas: number;
  };
  areas: Array<{ id: string; name: string }>;
  /** Proposed area per unmapped territory id. Proposals only — never applied. */
  suggestions: Record<string, { areaId: string; basis: "reps" | "name" | "city"; reason: string }>;
}

export async function fetchOrgTree(): Promise<OrgTree> {
  return api<OrgTree>("/org/tree");
}

/**
 * Map territories onto an area, or lift them off one with `null`.
 *
 * Takes a list because "every territory must be mapped" is a bulk problem; the
 * territory routes can write this column too, but only as part of a whole-record
 * update.
 */
export async function assignTerritoriesToOrgUnit(
  territoryIds: string[],
  orgUnitId: string | null,
): Promise<{ updated: number; requested: number }> {
  return api<{ updated: number; requested: number }>("/org/territories/assign", {
    method: "POST",
    body: { territoryIds, orgUnitId },
  });
}

/* -------------------------------------------------------------------------- */
/*  A2 — e-Detailing / CLM + CME / Events                                     */
/* -------------------------------------------------------------------------- */

export type DetailingAssetType = "pdf" | "image" | "video" | "deck";

export interface DetailingAsset {
  id: string;
  title: string;
  type: DetailingAssetType;
  version: number;
  principalId: string | null;
  productId: string | null;
  principalName: string | null;
  productName: string | null;
  sessionCount: number;
}

export interface ClmRepBreakdown {
  repId: string;
  repName: string;
  sessions: number;
  avgSeconds: number;
}

export interface ClmAnalytics {
  totalSessions: number;
  doctorsReached: number;
  assets: Array<{ assetId: string; title: string; type: string; sessions: number; avgSeconds: number }>;
  repBreakdown: ClmRepBreakdown[];
  reactionBreakdown: Array<{ reaction: string; count: number }>;
}

export interface DetailingSession {
  id: string;
  assetId: string;
  assetTitle: string;
  assetType: string;
  targetType?: "doctor" | "chemist" | "stockist" | "farm";
  targetId?: string | null;
  targetName?: string;
  doctorId: string | null;
  doctorName: string;
  repId: string;
  repName: string;
  secondsViewed: number;
  reaction: string | null;
  createdAt: string;
}

export interface DoctorDetailingHistory {
  doctorId: string;
  doctorName: string;
  specialty: string | null;
  totalSessions: number;
  sessions: Array<{
    id: string;
    assetId: string;
    assetTitle: string;
    assetType: string;
    repName: string;
    secondsViewed: number;
    reaction: string | null;
    createdAt: string;
  }>;
}

export async function fetchDetailingAssets(params?: { productId?: string; type?: string; q?: string; limit?: number; page?: number }): Promise<{ items: DetailingAsset[]; page?: number; totalPages?: number }> {
  const query: Record<string, string> = {};
  if (params?.productId) query.productId = params.productId;
  if (params?.type) query.type = params.type;
  if (params?.q) query.q = params.q;
  if (params?.page) query.page = String(params.page);
  if (params?.limit) query.limit = String(params.limit);
  return api<{ items: DetailingAsset[] }>("/detailing/assets", Object.keys(query).length ? { query } : undefined);
}

export async function uploadDetailingFile(file: File): Promise<{ key: string }> {
  const form = new FormData();
  form.append("file", file);
  return apiForm<{ key: string }>("/detailing/upload", form);
}

/** Fetch a detailing asset as a viewable blob: URL — assets aren't served from a direct storage link. */
export async function fetchDetailingAssetBlobUrl(assetId: string): Promise<string> {
  const blob = await apiBlob(`/detailing/assets/${assetId}/file`);
  return URL.createObjectURL(blob);
}

/**
 * A direct, streamable URL for an asset.
 *
 * The blob route downloads the whole file before anything renders and gives the
 * player no byte ranges, so a video opened as a blob shows a dead first frame
 * and will not scrub. This asks the API for a short-lived ticket instead and
 * puts it in the query string, so `<video src>` streams and seeks normally
 * while the asset stays tenant-private.
 */
export async function detailingAssetStreamUrl(assetId: string): Promise<string> {
  const { token } = await api<{ token: string }>(`/detailing/assets/${assetId}/file-token`);
  return `${API_BASE_URL}/detailing/assets/${assetId}/file?token=${encodeURIComponent(token)}`;
}

/**
 * Upload with progress.
 *
 * `fetch` cannot report upload progress at all — there is no event for it — so
 * a large video gave a spinner and no sense of whether anything was happening.
 * `XMLHttpRequest` still exposes `upload.onprogress`, which is the only way to
 * drive a real bar.
 */
export function uploadDetailingFileWithProgress(
  file: File,
  onProgress: (percent: number) => void,
): { promise: Promise<{ key: string }>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<{ key: string }>((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as { key: string });
        } catch {
          reject(new Error("Upload succeeded but the response could not be read."));
        }
      } else {
        let message = `Upload failed (${xhr.status})`;
        try {
          const body = JSON.parse(xhr.responseText) as { message?: string; error?: string };
          message = body.message ?? body.error ?? message;
        } catch { /* keep the status message */ }
        reject(new Error(message));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));

    xhr.open("POST", `${API_BASE_URL}/detailing/upload`);
    // Same token the fetch client uses, refreshed if it is close to expiry.
    ensureAccessToken("/detailing/upload").then((token) => {
      if (token && token !== "demo-token") xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.send(form);
    }).catch(() => reject(new Error("Not signed in.")));
  });

  return { promise, abort: () => xhr.abort() };
}

export async function createDetailingAsset(input: { title: string; type: DetailingAssetType; s3Key: string; principalId?: string | null; productId?: string | null }): Promise<DetailingAsset> {
  return api<DetailingAsset>("/detailing/assets", { method: "POST", body: input });
}

export async function updateDetailingAsset(id: string, input: { title?: string; principalId?: string | null; productId?: string | null }): Promise<Partial<DetailingAsset>> {
  return api<Partial<DetailingAsset>>(`/detailing/assets/${id}`, { method: "PATCH", body: input });
}

export async function deleteDetailingAsset(id: string): Promise<void> {
  await api<unknown>(`/detailing/assets/${id}`, { method: "DELETE" });
}

export async function fetchClmAnalytics(params?: { from?: string; to?: string; sort?: "sessions" | "avgSeconds" }): Promise<ClmAnalytics> {
  const query: Record<string, string> = {};
  if (params?.from) query.from = params.from;
  if (params?.to) query.to = params.to;
  if (params?.sort) query.sort = params.sort;
  return api<ClmAnalytics>("/detailing/analytics", Object.keys(query).length ? { query } : undefined);
}

export async function fetchDetailingSessions(params?: { repId?: string; limit?: number }): Promise<{ items: DetailingSession[] }> {
  const query: Record<string, string> = {};
  if (params?.repId) query.repId = params.repId;
  if (params?.limit) query.limit = String(params.limit);
  return api<{ items: DetailingSession[] }>("/detailing/sessions", Object.keys(query).length ? { query } : undefined);
}

export async function fetchDoctorDetailingHistory(doctorId: string): Promise<DoctorDetailingHistory> {
  return api<DoctorDetailingHistory>(`/detailing/analytics/doctor/${doctorId}`);
}

export type EventType = "cme" | "camp" | "conference" | "rcpa_meet";
export type EventRegStatus = "invited" | "confirmed" | "attended" | "no_show";

export interface CmeEvent {
  id: string;
  title: string;
  type: EventType;
  startsAt: string;
  venue: string | null;
  principalName: string | null;
  budget: number | null;
  registrations: number;
  attended: number;
  visibility: "territories" | "company_wide";
  territories: Array<{ id: string; name: string }>;
}

export interface EventRegistration {
  id: string;
  status: EventRegStatus;
  feedback: string | null;
  doctorId: string | null;
  doctorName: string | null;
  repId: string | null;
  repName: string | null;
}

export interface CmeEventDetail {
  id: string;
  title: string;
  type: EventType;
  startsAt: string;
  venue: string | null;
  principalName: string | null;
  budget: number | null;
  registrations: EventRegistration[];
  myRegistration: { id: string; status: EventRegStatus } | null;
  visibility: "territories" | "company_wide";
  territories: Array<{ id: string; name: string }>;
}

export async function fetchEvents(scope?: "upcoming" | "past"): Promise<{ items: CmeEvent[] }> {
  return api<{ items: CmeEvent[] }>("/events", scope ? { query: { scope } } : undefined);
}

export async function fetchEvent(id: string): Promise<CmeEventDetail> {
  return api<CmeEventDetail>(`/events/${id}`);
}

export async function createEvent(input: { title: string; type: EventType; startsAt: string; venue?: string | null; principalId?: string | null; budget?: number | null; visibility: "territories" | "company_wide"; territoryIds: string[] }): Promise<CmeEvent> {
  return api<CmeEvent>("/events", { method: "POST", body: input });
}

export async function updateEvent(id: string, input: { title?: string; type?: EventType; startsAt?: string; venue?: string | null; budget?: number | null; visibility?: "territories" | "company_wide"; territoryIds?: string[] }): Promise<CmeEvent> {
  return api<CmeEvent>(`/events/${id}`, { method: "PATCH", body: input });
}

export async function deleteEvent(id: string): Promise<void> {
  await api<unknown>(`/events/${id}`, { method: "DELETE" });
}

export async function registerForEvent(eventId: string, input: { doctorId?: string | null; repId?: string | null; status?: EventRegStatus }): Promise<EventRegistration> {
  return api<EventRegistration>(`/events/${eventId}/register`, { method: "POST", body: input });
}

export async function updateEventRegistration(regId: string, input: { status?: EventRegStatus; feedback?: string | null }): Promise<EventRegistration> {
  return api<EventRegistration>(`/events/registrations/${regId}`, { method: "PATCH", body: input });
}

/* -------------------------------------------------------------------------- */
/*  Farms                                                                     */
/* -------------------------------------------------------------------------- */

export interface Farm {
  id: string;
  code: string | null;
  name: string;
  ownerName: string | null;
  contactPerson: string | null;
  phone: string | null;
  phone2: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  territory: string | null;
  /** Territory master reference; null on rows predating the master. */
  territoryId?: string | null;
  headquarter?: ClientOrgUnitRef | null;
  orgPlacement?: ClientOrgPlacement;
  gstNo: string | null;
  drugLicenseNo: string | null;
  foodLicenseNo: string | null;
  tier: "A" | "B" | "C";
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusMeters: number | null;
  isActive: boolean;
  createdAt: string;
}

export async function fetchFarms(query?: { q?: string; city?: string; page?: number; limit?: number; location?: "missing"; headquarterId?: string; routeId?: string; areaId?: string }): Promise<{ items: Farm[]; total: number; totalPages: number }> {
  return api("/farms", { query: { limit: 50, ...query } });
}

export async function fetchFarm(id: string): Promise<Farm> {
  return api(`/farms/${id}`);
}

export async function createFarm(input: Omit<Partial<Farm>, "orgPlacement" | "headquarter"> & { name: string; orgPlacement?: ClientOrgPlacementInput }): Promise<Farm | PendingClientChange> {
  return api("/farms", { method: "POST", body: input });
}

export async function updateFarm(id: string, input: Omit<Partial<Farm>, "orgPlacement" | "headquarter"> & { orgPlacement?: ClientOrgPlacementInput }): Promise<Farm | PendingClientChange> {
  return api(`/farms/${id}`, { method: "PATCH", body: input });
}

/**
 * Deactivate a farm.
 *
 * `DELETE /farms/:id` is a soft delete — it sets `isActive: false` and removes
 * nothing, so visits and tour-plan stops that reference the farm keep pointing
 * at a row that still exists. The list only returns active farms, so a
 * deactivated one disappears from every screen without any history being lost.
 */
export async function deleteFarm(id: string): Promise<{ ok: true }> {
  return api(`/farms/${id}`, { method: "DELETE" });
}

export async function bulkCreateFarms(rows: Array<Partial<Farm> & { name: string }>): Promise<{ created: number; failed: number; results: unknown[] }> {
  // `{ rows }`, as the API reads it. A bare array was refused with "Provide
  // between 1 and 1000 rows", so every farm upload failed.
  return api("/farms/bulk", { method: "POST", body: { rows } });
}

/* -------------------------------------------------------------------------- */
/*  Daily Plan                                                                */
/* -------------------------------------------------------------------------- */

export interface DailyPlan {
  date: string;
  repId: string;
  workType: string | null;
  approvalStatus: string;
  approvedRevisionId: string | null;
  attendanceRequired: boolean;
  attendance: {
    state: "not_started" | "checked_in" | "awaiting_confirmation" | "completed" | "review_required";
    sessionId: string | null;
    checkedInAt: string | null;
    checkedOutAt: string | null;
    activityConfirmation: { id: string; confirmedAt: string; summary: string | null } | null;
    review: {
      status: string;
      currentReviewerId: string | null;
      currentReviewerName: string | null;
      decisionComment: string | null;
      decidedById: string | null;
      decidedByName: string | null;
      decidedAt: string | null;
    } | null;
    canCheckIn: boolean;
    canCheckOut: boolean;
    canConfirmActivity: boolean;
    segmentHash: string | null;
    reviewReasons: string[];
  };
  /** Immutable planned purpose for an approved non-field workday. */
  plannedActivity: string | null;
  /** Rep's confirmed outcome for an approved non-field workday. */
  completedOutcome: string | null;
  notes: string | null;
  estimatedKm: number | null;
  /** Optimised visiting order from the tour plan; `plannedStops` follows it. */
  routeOrder: string[] | null;
  plannedStops: Array<{
    type: string;
    id: string;
    name: string;
    code: string | null;
    /** Null when the client was never geocoded — it still belongs in the day. */
    lat: number | null;
    lng: number | null;
    /** Server-derived by matching the stop to its visit on target id. */
    status: "planned" | "in_progress" | "completed" | "missed";
    visitId: string | null;
    completedAt: string | null;
  }>;
  plannedCount: number;
  /** Progress against the *plan*. `completedCount` includes unplanned calls. */
  plannedCompletedCount: number;
  missedCount: number;
  remainingCount: number;
  /** Calls made today that were not in the approved plan. */
  additionalVisits: Array<{
    id: string;
    name: string;
    visitType: string;
    status: string;
    completedAt: string | null;
  }>;
  completedVisits: Array<{ id: string; visitType: string; name: string; code: string | null; status: string; scheduledAt: string; completedAt: string | null }>;
  completedCount: number;
  samplesGiven: Array<{ productId?: string; product: string; quantity: number; unitSnapshot?: importProductUnits }>;
  sampleAllocations: Array<{ productId: string; unitSnapshot?: importProductUnits; allocatedUnits: number; usedUnits: number; remaining: number }>;
  expenses: Array<{ id: string; category: string; amount: number; status: string; isAllowance: boolean }>;
  totalExpense: number;
}

export async function fetchDailyPlan(date: string, repId?: string): Promise<DailyPlan> {
  return api("/daily-plan", { query: { date, repId: repId ?? undefined } });
}

/** One scored stop on today's suggested slate. */
export interface PlannerSlot {
  doctorId: string;
  doctorName: string;
  specialty: string | null;
  clinicName: string | null;
  city: string | null;
  tier: string;
  lat: number | null;
  lng: number | null;
  score: number;
  daysSinceLastVisit: number | null;
  estimatedMinutes: number;
}

/**
 * The rep's scored slate for today, in saved order.
 *
 * Only the mobile app consumed this; the web Daily Plan showed the day after
 * the fact but never what to do next.
 */
export async function fetchPlannerToday(): Promise<{ date: string; slots: PlannerSlot[] }> {
  return api("/planner/today");
}

/** Persist a hand-reordered route (server-side, expires after a day). */
export async function savePlannerOrder(orderedDoctorIds: string[]): Promise<{ ok: boolean }> {
  return api("/planner/reorder", { method: "POST", body: { orderedDoctorIds } });
}

export interface PlannerSuggestion {
  title: string;
  doctorId: string;
  subtitle: string | null;
}

export async function fetchPlannerSuggestions(): Promise<{ suggestions: PlannerSuggestion[] }> {
  return api("/planner/suggestions");
}

/* -------------------------------------------------------------------------- */
/*  E-Learning                                                                */
/* -------------------------------------------------------------------------- */

export type LearningPeriod = "monthly" | "quarterly" | "yearly";
export type LearningContentType = "pdf" | "ppt" | "video";
export type LearningAudience = "all" | "mr" | "manager";
export type LearningStatus = "not_started" | "in_progress" | "passed" | "failed";

export interface LearningContent {
  id: string; title: string; type: LearningContentType; order: number;
  /** Server-held progress. Absent on payloads that predate it. */
  viewed?: boolean; completed?: boolean; position?: number;
}
export interface LearningAttemptSummary {
  id: string; score: number; status: LearningStatus; submittedAt: string | null;
}
export interface ReviewedQuestion {
  id: string; text: string; options: string[]; order: number;
  correctIndex: number;
  /** Null when the question was left unanswered — not the same as answering wrongly. */
  chosenIndex: number | null;
  correct: boolean;
}
export interface AttemptReview {
  attemptId: string; courseId: string; courseTitle: string;
  score: number; passScore: number; status: LearningStatus; submittedAt: string | null;
  questions: ReviewedQuestion[];
}
export interface LearningQuestion { id: string; text: string; options: string[]; correctIndex?: number; order: number }

export interface Course {
  id: string;
  title: string;
  description: string | null;
  period: LearningPeriod;
  /** Machine-sortable period key: "2026-08" | "2026-Q3" | "2026". Build it with `buildPeriodLabel`. */
  periodLabel: string | null;
  passScore: number;
  /** Legacy single value, kept in sync by the server as `audiences[0]`. */
  audience: LearningAudience;
  /** Who the course is for. `["all"]` means everybody. */
  audiences?: LearningAudience[];
  isPublished: boolean;
  contentCount?: number;
  questionCount?: number;
  myStatus?: LearningStatus | null;
  myScore?: number | null;
  contents?: LearningContent[];
  questions?: LearningQuestion[];
  /** Null means unlimited sittings. */
  maxAttempts?: number | null;
  attemptsLeft?: number | null;
  requireContent?: boolean;
  attemptCount?: number;
  viewedCount?: number;
  completedCount?: number;
  /** The server's own decision on whether the assessment is open, and why not. */
  canTakeQuiz?: boolean;
  quizBlockedReason?: string | null;
  myAttempts?: LearningAttemptSummary[];
}

/** Compose the period key the API expects for a given period + date. */
export function buildPeriodLabel(period: LearningPeriod, date: Date): string {
  const y = date.getFullYear();
  if (period === "yearly") return String(y);
  if (period === "quarterly") return `${y}-Q${Math.floor(date.getMonth() / 3) + 1}`;
  return `${y}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/** Render a stored period key back into something readable for the UI. */
export function formatPeriodLabel(label: string | null | undefined): string {
  if (!label) return "";
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(label);
  if (month) {
    const d = new Date(Number(month[1]), Number(month[2]) - 1, 1);
    return d.toLocaleDateString(undefined, { month: "short", year: "numeric" });
  }
  const quarter = /^(\d{4})-Q([1-4])$/.exec(label);
  if (quarter) return `Q${quarter[2]} ${quarter[1]}`;
  return label;
}

export async function fetchCourses(): Promise<{ items: Course[] }> {
  return api("/elearning/courses");
}

export async function fetchCourse(id: string): Promise<Course> {
  return api(`/elearning/courses/${id}`);
}

export async function createCourse(input: {
  title: string; description?: string; period: LearningPeriod; periodLabel: string;
  passScore?: number;
  /** Legacy single value; prefer `audiences`. */
  audience?: LearningAudience;
  audiences?: LearningAudience[];
}): Promise<{ id: string }> {
  return api("/elearning/courses", { method: "POST", body: input });
}

export async function updateCourse(
  id: string,
  input: Partial<{
    title: string; description: string; period: LearningPeriod; periodLabel: string;
    passScore: number;
    /** Legacy single value; prefer `audiences`. */
    audience: LearningAudience;
    audiences: LearningAudience[];
    isPublished: boolean;
  }>,
  // The whole course now, not `{ id, isPublished }` — a caller that renders
  // what it just saved no longer has to refetch to learn it.
): Promise<Course> {
  return api(`/elearning/courses/${id}`, { method: "PATCH", body: input });
}

export async function deleteCourse(id: string): Promise<void> {
  await api(`/elearning/courses/${id}`, { method: "DELETE" });
}

export async function addCourseContent(courseId: string, input: { title: string; type: LearningContentType; s3Key: string; order?: number }): Promise<{ id: string }> {
  return api(`/elearning/courses/${courseId}/content`, { method: "POST", body: input });
}

export async function updateCourseContent(contentId: string, input: { title?: string; order?: number }): Promise<{ id: string; title: string; order: number }> {
  return api(`/elearning/content/${contentId}`, { method: "PATCH", body: input });
}

export async function deleteCourseContent(contentId: string): Promise<void> {
  await api(`/elearning/content/${contentId}`, { method: "DELETE" });
}

export async function addCourseQuestion(courseId: string, input: { text: string; options: string[]; correctIndex: number; order?: number }): Promise<{ id: string }> {
  return api(`/elearning/courses/${courseId}/questions`, { method: "POST", body: input });
}

/**
 * Remove a question. `DELETE /elearning/questions/:questionId` has always
 * existed but had no client, so a typo in a question could only be fixed by
 * deleting the whole course.
 */
export async function deleteCourseQuestion(questionId: string): Promise<void> {
  await api(`/elearning/questions/${questionId}`, { method: "DELETE" });
}

/** `answers` maps question id → selected option index (order-independent). */
/** One submitted attempt, question by question — the learner's own, or any as admin. */
/**
 * Amend a question.
 *
 * Editing does not rescore past attempts — a stored attempt is a record of what
 * happened — so the response says how many exist for the UI to warn about.
 */
export async function updateCourseQuestion(
  questionId: string,
  body: { text?: string; options?: string[]; correctIndex?: number },
): Promise<{ id: string; existingAttempts: number }> {
  return api(`/elearning/questions/${questionId}`, { method: "PATCH", body });
}

export async function fetchAttemptReview(attemptId: string): Promise<AttemptReview> {
  return api(`/elearning/attempts/${attemptId}`);
}

/**
 * Record that a learner opened a piece of material.
 *
 * Best-effort: a failure here must never interrupt somebody reading, and the
 * server upserts, so a repeat is not a second event.
 */
export async function saveLearningProgress(
  courseId: string,
  body: { contentId: string; position?: number; completed?: boolean },
): Promise<void> {
  await api(`/elearning/courses/${courseId}/progress`, { method: "PUT", body });
}

export async function submitQuiz(courseId: string, answers: Record<string, number>): Promise<{ attemptId: string; score: number; passScore: number; passed: boolean; correct: number; total: number; attemptsLeft: number | null }> {
  return api(`/elearning/courses/${courseId}/submit`, { method: "POST", body: { answers } });
}

export async function fetchCourseResults(courseId: string): Promise<{
  passScore: number;
  contentCount: number;
  summary: { learners: number; passed: number; failed: number; averageScore: number };
  /** One row per learner — best attempt — not one per sitting. */
  items: Array<{ id: string; userId: string; userName: string; score: number; status: string; attemptCount: number; viewedCount: number; submittedAt: string | null }>;
}> {
  return api(`/elearning/courses/${courseId}/results`);
}

/** Uploads the file to storage via the API (browser can't reach storage directly) and returns its key + detected type. */
export async function uploadLearningFile(file: File): Promise<{ key: string; type: LearningContentType }> {
  const form = new FormData();
  form.append("file", file);
  return apiForm<{ key: string; type: LearningContentType }>("/elearning/upload", form);
}

/** Fetch a course material file as a viewable blob: URL — content isn't served from a direct storage link. */
export async function fetchLearningContentBlobUrl(contentId: string): Promise<string> {
  const blob = await apiBlob(`/elearning/content/${contentId}/file`);
  return URL.createObjectURL(blob);
}


/* ── Sales targets ───────────────────────────────────────────────────────────
 *
 * On the board, manager and territory figures are the live sum of the reps
 * beneath them. Territories can also carry their own target (tracked by the
 * customer's territory), and reps or territories can have per-product targets
 * whose sum becomes their total — see `fetchTargetDetail`.
 */

export type TargetPeriodType = "monthly" | "quarterly" | "yearly";

export interface TargetRepRow {
  repId: string;
  repName: string;
  target: number;
  achieved: number;
  /** Orders counted, so a big month reads differently from one lucky order. */
  orders: number;
  /** The target is the sum of the rep's product targets and cannot be typed. */
  fromProducts?: boolean;
}

export interface TargetManagerGroup {
  managerId: string | null;
  managerName: string;
  reps: TargetRepRow[];
  target: number;
  achieved: number;
}

export interface TargetTerritoryGroup {
  territoryId: string | null;
  territoryName: string;
  managers: TargetManagerGroup[];
  target: number;
  achieved: number;
  /** The territory's own target, when one is set. */
  ownTarget?: number | null;
}

export interface TargetBoard {
  period: { type: TargetPeriodType; key: string; label: string; start: string; end: string };
  /** 0–1 through the period. What makes a mid-period percentage readable. */
  elapsed: number;
  territories: TargetTerritoryGroup[];
  total: { target: number; achieved: number; reps: number };
  /** Whether this caller may write numbers — the server's answer, not a guess. */
  editable: boolean;
}

export interface TargetPeriodOption {
  key: string;
  label: string;
  start: string;
  end: string;
}

export interface TargetSettings {
  periodType: TargetPeriodType;
  /** 1–12. April for an Indian financial year. */
  fiscalStartMonth: number;
}

export async function fetchTargetBoard(params: {
  periodType?: TargetPeriodType;
  periodKey?: string;
} = {}): Promise<TargetBoard> {
  return api<TargetBoard>("/sales-targets/board", { query: params });
}

export async function fetchTargetPeriods(periodType?: TargetPeriodType): Promise<{
  settings: TargetSettings;
  periodType: TargetPeriodType;
  periods: TargetPeriodOption[];
}> {
  return api("/sales-targets/periods", { query: periodType ? { periodType } : undefined });
}

/** Save the whole grid at once — one planning session, one transaction. */
export async function saveTargets(input: {
  periodType: TargetPeriodType;
  periodKey: string;
  entries: Array<{ repId: string; amount: number }>;
}): Promise<{ saved: number; skipped: number; lockedByProducts?: number; period: { key: string; label: string } }> {
  return api("/sales-targets", { method: "PUT", body: input });
}

/** Rep · total ₹ is the board above; the other three are read through `fetchTargetDetail`. */
export type TargetKind = "rep_total" | "rep_products" | "territory_total" | "territory_products";

export interface TargetDetailOwner {
  ownerId: string | null;
  ownerName: string;
  subtitle: string | null;
  target: number;
  hasTarget: boolean;
  achieved: number;
  orders: number;
  fromProducts: boolean;
  productCount: number;
}

export interface TargetDetailLine extends importProductUnits {
  productId: string;
  productName: string;
  ptr: number | null;
  target: { units: number | null; amount: number; fromPtr: boolean; unitSnapshot?: importProductUnits } | null;
  achieved: { units: number; amount: number; unitBreakdown?: Array<{ quantityUnit: string; quantity: number; label: string }> };
}

export interface TargetDetail {
  kind: TargetKind;
  ownerType: "rep" | "territory";
  period: { type: TargetPeriodType; key: string; label: string; start: string; end: string };
  elapsed: number;
  editable: boolean;
  owners: TargetDetailOwner[];
  total: { target: number; achieved: number; owners: number };
  /** Territory kinds, for admins: orders for customers with no territory. */
  unassigned: { achieved: number; orders: number } | null;
  owner: { ownerId: string; ownerName: string; lines: TargetDetailLine[] } | null;
}

export async function fetchTargetDetail(params: {
  kind: TargetKind;
  periodType?: TargetPeriodType;
  periodKey?: string;
  ownerId?: string;
}): Promise<TargetDetail> {
  return api<TargetDetail>("/sales-targets/detail", { query: params });
}

/** One owner's whole product set for a period; their total becomes the sum. */
export async function saveProductTargets(input: {
  ownerType: "rep" | "territory";
  ownerId: string;
  periodType: TargetPeriodType;
  periodKey: string;
  lines: Array<{ productId: string; quantity?: number | null; amount?: number | null; unitVersion?: number }>;
}): Promise<{ saved: number; total: number; period: { key: string; label: string } }> {
  return api("/sales-targets/products", { method: "PUT", body: input });
}

export async function saveTerritoryTargets(input: {
  periodType: TargetPeriodType;
  periodKey: string;
  entries: Array<{ territoryId: string; amount: number }>;
}): Promise<{ saved: number; skipped: number; lockedByProducts: number; period: { key: string; label: string } }> {
  return api("/sales-targets/territories", { method: "PUT", body: input });
}

export async function updateTargetSettings(input: {
  periodType: TargetPeriodType;
  fiscalStartMonth?: number;
}): Promise<{ settings: TargetSettings }> {
  return api("/sales-targets/settings", { method: "PUT", body: input });
}
