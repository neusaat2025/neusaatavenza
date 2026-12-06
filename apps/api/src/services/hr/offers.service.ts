import { HrApplicationStatus, HrOfferStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../db.js";
import type { AuthContext } from "../../lib/access-control.js";
import { HrError } from "./employees.service.js";
import { dayText, tenantToday, toDate } from "./leave.service.js";

/**
 * Offer letters, moved from HRMS `offers` (offer-letters): candidate, position,
 * department, yearly CTC with an optional breakdown, joining and expiry days,
 * terms, and the statuses draft → sent → accepted / rejected / expired, or
 * revoked.
 *
 * Connected here, which HRMS did not do: an offer can be made from an
 * application (its name, email, job and department filled in); sending it marks
 * the application offered, a refusal marks it withdrawn, and recording the
 * acceptance starts the joiner's onboarding.
 *
 * HRMS faults fixed: any field, including the CTC, could be changed after the
 * offer was sent, and the status could be set to anything (an accepted offer
 * back to draft). Here an offer is edited only as a draft and moves only along
 * its steps.
 */

type Tx = Prisma.TransactionClient;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");
const id = z.string().min(1).max(64);
const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => text(max).transform((v) => v || null).nullable().optional();
const money = z.number().min(0).max(1e12).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use two decimals at most");
/** HRMS's free-form breakdown, held to names and yearly amounts. */
const breakdown = z.record(text(80).pipe(z.string().min(1)), money).refine((v) => Object.keys(v).length <= 30, "Thirty components at most");

const offerFields = {
  candidateName: text(200).pipe(z.string().min(2, "Enter the candidate's name")),
  candidateEmail: z.string().trim().toLowerCase().max(255).email("Enter a valid email address"),
  position: text(200).pipe(z.string().min(1, "Enter the position")),
  departmentId: id.nullable().optional(),
  offeredCtc: money,
  joiningDate: day.nullable().optional(),
  expiryDate: day.nullable().optional(),
  ctcBreakdown: breakdown.default({}),
  termsConditions: optionalText(20000),
};
const expiryFirst = (v: { joiningDate?: string | null; expiryDate?: string | null }) => !v.joiningDate || !v.expiryDate || v.expiryDate <= v.joiningDate;
const expiryMessage = { message: "The offer must expire on or before the joining day", path: ["expiryDate"] };
export const CreateOffer = z.object({ ...offerFields, applicationId: id.nullable().optional() }).strict().refine(expiryFirst, expiryMessage);
export const UpdateOffer = z.object(offerFields).partial().strict().refine(expiryFirst, expiryMessage);
export const OfferQuery = z.object({
  status: z.nativeEnum(HrOfferStatus).optional(), q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export const OfferResponse = z.object({ response: z.enum(["accepted", "rejected"]) }).strict();

/** Where an offer may go, and who: revoking needs full access (its own route). */
export const OFFER_STEPS: Record<HrOfferStatus, HrOfferStatus[]> = {
  draft: ["sent", "revoked"],
  sent: ["accepted", "rejected", "expired", "revoked"],
  accepted: [], rejected: [], revoked: [], expired: [],
};
/** Applications an offer may still be made for. */
const OFFERABLE: HrApplicationStatus[] = ["applied", "screening", "shortlisted", "interview", "selected", "offered"];
/** An offer still in play: a second one for the same application waits until it ends. */
const LIVE: HrOfferStatus[] = ["draft", "sent", "accepted"];

const OFFER_INCLUDE = {
  department: { select: { id: true, name: true } },
  application: { select: { id: true, status: true, job: { select: { id: true, code: true, title: true } } } },
  onboarding: { select: { id: true, stage: true, status: true } },
} satisfies Prisma.HrOfferInclude;
type OfferRow = Prisma.HrOfferGetPayload<{ include: typeof OFFER_INCLUDE }>;

function presentOffer(o: OfferRow, today: string) {
  const expiryDate = o.expiryDate && dayText(o.expiryDate);
  return {
    id: o.id, candidateName: o.candidateName, candidateEmail: o.candidateEmail, position: o.position, department: o.department,
    application: o.application ? { id: o.application.id, status: o.application.status, job: o.application.job } : null,
    status: o.status, offeredCtc: Number(o.offeredCtc), currency: o.currency, joiningDate: o.joiningDate && dayText(o.joiningDate), expiryDate,
    /** Sent, and its last day has passed: HR should mark it expired or record the reply. */
    pastExpiry: o.status === "sent" && !!expiryDate && expiryDate < today,
    ctcBreakdown: o.ctcBreakdown as Record<string, number>, termsConditions: o.termsConditions,
    sentAt: o.sentAt?.toISOString() ?? null, respondedAt: o.respondedAt?.toISOString() ?? null, revokedAt: o.revokedAt?.toISOString() ?? null,
    onboarding: o.onboarding, createdAt: o.createdAt.toISOString(),
  };
}

async function offerRow(db: Tx | typeof prisma, tenantId: string, offerId: string) {
  const o = await db.hrOffer.findFirst({ where: { id: offerId, tenantId }, include: OFFER_INCLUDE });
  if (!o) throw new HrError(404, "NOT_FOUND", "That offer was not found.");
  return o;
}

export async function listOffers(tenantId: string, query: z.output<typeof OfferQuery>) {
  const { page, pageSize, q, ...filters } = query;
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.HrOfferWhereInput = {
    tenantId, ...filters, ...(contains ? { OR: [{ candidateName: contains }, { candidateEmail: contains }, { position: contains }] } : {}),
  };
  const [total, rows, counts] = await Promise.all([
    prisma.hrOffer.count({ where }),
    prisma.hrOffer.findMany({ where, include: OFFER_INCLUDE, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.hrOffer.groupBy({ by: ["status"], where: { tenantId }, _count: true }),
  ]);
  const byStatus = Object.fromEntries(Object.values(HrOfferStatus).map((s) => [s, counts.find((c) => c.status === s)?._count ?? 0]));
  const today = await tenantToday(prisma, tenantId);
  return { total, page, pageSize, items: rows.map((o) => presentOffer(o, today)), byStatus };
}

export async function getOffer(tenantId: string, offerId: string) {
  const [o, today] = await Promise.all([offerRow(prisma, tenantId, offerId), tenantToday(prisma, tenantId)]);
  return presentOffer(o, today);
}

async function assertDepartment(db: Tx, tenantId: string, departmentId: string | null | undefined) {
  if (departmentId && !(await db.hrDepartment.findFirst({ where: { id: departmentId, tenantId, isActive: true }, select: { id: true } })))
    throw new HrError(400, "UNKNOWN_DEPARTMENT", "Choose one of your active departments.", { field: "departmentId" });
}
const toDay = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : toDate(v));

/** From an application, the candidate, position and department come from it unless given. */
export async function createOffer(actor: AuthContext, input: z.output<typeof CreateOffer>) {
  const { tenantId } = actor;
  const offerId = await prisma.$transaction(async (tx) => {
    let fromApplication: { applicantName: string; applicantEmail: string; job: { title: string; departmentId: string } } | null = null;
    if (input.applicationId) {
      // Serialises offers for one application, so two cannot both be the live one.
      await tx.$queryRaw`SELECT 1 FROM "HrJobApplication" WHERE id = ${input.applicationId} FOR UPDATE`;
      const a = await tx.hrJobApplication.findFirst({
        where: { id: input.applicationId, tenantId },
        select: { status: true, applicantName: true, applicantEmail: true, job: { select: { title: true, departmentId: true } } },
      });
      if (!a) throw new HrError(404, "NOT_FOUND", "That application was not found.");
      if (!OFFERABLE.includes(a.status)) throw new HrError(409, "APPLICATION_CLOSED", "Offers are for applications still in progress.");
      if (await tx.hrOffer.findFirst({ where: { tenantId, applicationId: input.applicationId, status: { in: LIVE } }, select: { id: true } }))
        throw new HrError(409, "OFFER_EXISTS", "This application already has an offer. Revoke it, or wait for the reply, before making another.");
      fromApplication = a;
    }
    const departmentId = input.departmentId === undefined ? fromApplication?.job.departmentId ?? null : input.departmentId;
    await assertDepartment(tx, tenantId, departmentId);
    const o = await tx.hrOffer.create({
      data: {
        tenantId, applicationId: input.applicationId ?? null, createdById: actor.sub, departmentId,
        candidateName: input.candidateName, candidateEmail: input.candidateEmail, position: input.position,
        offeredCtc: input.offeredCtc, joiningDate: toDay(input.joiningDate), expiryDate: toDay(input.expiryDate),
        ctcBreakdown: input.ctcBreakdown, termsConditions: input.termsConditions ?? null,
      },
      select: { id: true },
    });
    return o.id;
  });
  return getOffer(tenantId, offerId);
}

export async function updateOffer(actor: AuthContext, offerId: string, input: z.output<typeof UpdateOffer>) {
  const { tenantId } = actor;
  const o = await offerRow(prisma, tenantId, offerId);
  if (o.status !== "draft") throw new HrError(409, "NOT_DRAFT", "Only a draft offer can be changed. Revoke this one and make a new offer.");
  const merged = {
    joiningDate: input.joiningDate === undefined ? o.joiningDate && dayText(o.joiningDate) : input.joiningDate,
    expiryDate: input.expiryDate === undefined ? o.expiryDate && dayText(o.expiryDate) : input.expiryDate,
  };
  if (!expiryFirst(merged)) throw new HrError(400, "EXPIRY_AFTER_JOINING", expiryMessage.message, { field: "expiryDate" });
  await prisma.$transaction(async (tx) => {
    await assertDepartment(tx, tenantId, input.departmentId);
    const { joiningDate, expiryDate, ...rest } = input;
    const { count } = await tx.hrOffer.updateMany({
      where: { id: o.id, tenantId, status: "draft" },
      data: { ...rest, joiningDate: toDay(joiningDate), expiryDate: toDay(expiryDate) },
    });
    if (count !== 1) throw new HrError(409, "NOT_DRAFT", "Only a draft offer can be changed.");
  });
  return getOffer(tenantId, offerId);
}

/** Moves an offer one step, and the application and onboarding with it, in one go. */
async function move(actor: AuthContext, offerId: string, to: HrOfferStatus) {
  const { tenantId } = actor;
  await prisma.$transaction(async (tx) => {
    const o = await offerRow(tx, tenantId, offerId);
    if (!OFFER_STEPS[o.status].includes(to)) throw new HrError(409, "BAD_STEP", `An offer that is ${o.status} cannot be ${to === "sent" ? "sent" : `marked ${to}`}.`);
    if (to === "sent" && o.expiryDate && dayText(o.expiryDate) < (await tenantToday(tx, tenantId)))
      throw new HrError(409, "EXPIRY_PASSED", "The expiry day has passed. Change it before sending.", { field: "expiryDate" });
    const now = new Date();
    const { count } = await tx.hrOffer.updateMany({
      where: { id: o.id, tenantId, status: o.status },
      data: {
        status: to,
        ...(to === "sent" ? { sentAt: now } : {}),
        ...(to === "accepted" || to === "rejected" ? { respondedAt: now } : {}),
        ...(to === "revoked" ? { revokedAt: now } : {}),
      },
    });
    if (count !== 1) throw new HrError(409, "CHANGED", "Somebody else changed this offer. Reload and try again.");

    if (o.applicationId) {
      const appTo: HrApplicationStatus | null = to === "sent" ? "offered" : to === "rejected" ? "withdrawn" : null;
      // Only an application still in progress follows the offer; a decision HR made on it stands.
      if (appTo) await tx.hrJobApplication.updateMany({ where: { id: o.applicationId, tenantId, status: { in: OFFERABLE } }, data: { status: appTo, reviewedById: actor.sub } });
    }
    if (to === "accepted") {
      await tx.hrOnboarding.create({
        data: {
          tenantId, offerId: o.id, candidateName: o.candidateName, candidateEmail: o.candidateEmail, position: o.position,
          departmentId: o.departmentId, stage: "offer_accepted", status: "in_progress", expectedJoining: o.joiningDate, createdById: actor.sub,
        },
      });
    }
  });
  return getOffer(tenantId, offerId);
}

export const sendOffer = (actor: AuthContext, offerId: string) => move(actor, offerId, "sent");
export const recordResponse = (actor: AuthContext, offerId: string, response: "accepted" | "rejected") => move(actor, offerId, response);
export const expireOffer = (actor: AuthContext, offerId: string) => move(actor, offerId, "expired");
export const revokeOffer = (actor: AuthContext, offerId: string) => move(actor, offerId, "revoked");
