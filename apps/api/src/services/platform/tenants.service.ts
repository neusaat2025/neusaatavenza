import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db.js";
import { notificationsQueue } from "../../queues.js";
import { derivePrefix, toSlug, uniqueSlug } from "../../lib/slug.js";
import { inviteLink } from "../../lib/reset-token.js";
import { custodianIds } from "../inventory-custody.service.js";
import { FEATURES, FEATURE_KEYS } from "../entitlements/catalogue.js";
import {
  computeEffectiveFeatures,
  dependencyProblems,
  describeFeatures,
  effectiveStatus,
  overrideFor,
  type FeatureOverrideRow,
} from "../entitlements/compute.js";
import { invalidateEntitlements } from "../entitlements/entitlements.service.js";
import { estimateMonthly } from "./billing.js";
import { recordPlatformAudit } from "./audit.js";
import { downgradeImpact } from "./downgrade-impact.service.js";
import { DEFAULT_ZONE, dayIn, daysLeft, hasLapsed, zoneOf } from "./renewal.js";
import { tellRenewalChanged } from "./renewal-changed.js";

/** Domain error mapped to an HTTP status by the route layer. */
export class PlatformError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: unknown) {
    super(message);
  }
}

type Tx = Prisma.TransactionClient;

/* -------------------------------------------------------------------------- */
/*  Reading                                                                   */
/* -------------------------------------------------------------------------- */

export interface TenantListQuery {
  q?: string;
  /** `renewal_due`: running, and its last paid day is within 30 days. */
  status?: "trial" | "active" | "suspended" | "expired" | "renewal_due";
  planKey?: string;
  page: number;
  pageSize: number;
}

export async function listTenants(query: TenantListQuery, now = new Date()) {
  const where: Prisma.TenantWhereInput = {};
  if (query.q) {
    where.OR = [
      { name: { contains: query.q, mode: "insensitive" } },
      { slug: { contains: query.q, mode: "insensitive" } },
    ];
  }
  // By effective status, so a company whose last paid day has passed is listed
  // as expired even though nobody changed its stored status. Days are counted
  // in India here: a filter needs one cut-off, and companies elsewhere are rare.
  const today = new Date(`${dayIn(now, DEFAULT_ZONE)}T00:00:00.000Z`);
  const running: Prisma.TenantWhereInput = { OR: [{ validUntil: null }, { validUntil: { gte: today } }] };
  if (query.status === "expired") {
    where.AND = [{ OR: [{ status: "expired" }, { status: { in: ["active", "trial"] }, validUntil: { lt: today } }] }];
  } else if (query.status === "active" || query.status === "trial") {
    where.AND = [{ status: query.status }, running];
  } else if (query.status === "renewal_due") {
    where.AND = [{ status: { in: ["active", "trial"] } }, { validUntil: { gte: today, lte: new Date(today.getTime() + 30 * 86_400_000) } }];
  } else if (query.status) {
    where.status = query.status;
  }
  if (query.planKey) where.plan = { key: query.planKey };

  const [total, rows] = await Promise.all([
    prisma.tenant.count({ where }),
    prisma.tenant.findMany({
      where,
      // Renewals are worked through soonest first.
      orderBy: query.status === "renewal_due" || query.status === "expired" ? [{ validUntil: "asc" }, { name: "asc" }] : { createdAt: "desc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: {
        id: true, name: true, slug: true, status: true, validUntil: true, maxUsers: true, settings: true,
        minBillableUsers: true, createdAt: true,
        plan: { select: { key: true, name: true } },
      },
    }),
  ]);

  const counts = rows.length
    ? await prisma.user.groupBy({
        by: ["tenantId"],
        where: { tenantId: { in: rows.map((r) => r.id) }, accountStatus: "ACTIVE" },
        _count: { _all: true },
      })
    : [];
  const activeByTenant = new Map(counts.map((c) => [c.tenantId, c._count._all]));

  return {
    total,
    page: query.page,
    pageSize: query.pageSize,
    items: rows.map((t) => ({
      id: t.id,
      name: t.name,
      slug: t.slug,
      status: effectiveStatus(t.status, t.validUntil, now, zoneOf(t.settings)),
      daysLeft: t.validUntil ? daysLeft(t.validUntil, now, zoneOf(t.settings)) : null,
      plan: t.plan,
      activeUsers: activeByTenant.get(t.id) ?? 0,
      maxUsers: t.maxUsers,
      minBillableUsers: t.minBillableUsers,
      validUntil: t.validUntil,
      createdAt: t.createdAt,
    })),
  };
}

export async function getTenantDetail(tenantId: string, now = new Date()) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    include: { plan: { select: { id: true, key: true, name: true, listPrice: true } } },
  });
  if (!tenant) throw new PlatformError(404, "TENANT_NOT_FOUND", "Organisation not found.");

  const since = new Date(now.getTime() - 30 * 86_400_000);
  const [activeUsers, totalUsers, doctors, visits30d, orders30d, admins, recentAudit, warehouse, wageWorkers] = await Promise.all([
    prisma.user.count({ where: { tenantId, accountStatus: "ACTIVE" } }),
    prisma.user.count({ where: { tenantId } }),
    prisma.doctor.count({ where: { tenantId } }),
    prisma.visit.count({ where: { tenantId, createdAt: { gte: since } } }),
    prisma.order.count({ where: { tenantId, createdAt: { gte: since } } }),
    prisma.user.findMany({
      where: { tenantId, role: { in: ["super_admin", "admin"] }, accountStatus: "ACTIVE" },
      select: { id: true, name: true, email: true, role: true },
      orderBy: { createdAt: "asc" },
      take: 10,
    }),
    prisma.platformAuditLog.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 10 }),
    custodianIds(tenantId).catch(() => [] as string[]),
    // Not paid seats: they never sign in. Counted against their own limit.
    prisma.employeeProfile.count({ where: { tenantId, employmentType: "wage", status: { in: ["active", "on_leave"] } } }),
  ]);
  const zone = zoneOf(tenant.settings);
  const renewalNotices = await prisma.tenantRenewalNotice.findMany({
    where: { tenantId }, orderBy: { createdAt: "desc" }, take: 10,
    select: { stage: true, validUntil: true, emailed: true, notified: true, createdAt: true },
  });

  const rate = tenant.ratePerUser !== null ? Number(tenant.ratePerUser) : tenant.plan ? Number(tenant.plan.listPrice) : 0;
  return {
    tenant: {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      status: effectiveStatus(tenant.status, tenant.validUntil, now, zone),
      storedStatus: tenant.status,
      daysLeft: tenant.validUntil ? daysLeft(tenant.validUntil, now, zone) : null,
      plan: tenant.plan ? { id: tenant.plan.id, key: tenant.plan.key, name: tenant.plan.name, listPrice: Number(tenant.plan.listPrice) } : null,
      minBillableUsers: tenant.minBillableUsers,
      maxUsers: tenant.maxUsers,
      freeWarehouseUsers: tenant.freeWarehouseUsers,
      maxWageWorkers: tenant.maxWageWorkers,
      ratePerUser: tenant.ratePerUser !== null ? Number(tenant.ratePerUser) : null,
      planStartsAt: tenant.planStartsAt,
      validUntil: tenant.validUntil,
      billingContact: tenant.billingContact,
      gstin: tenant.gstin,
      createdAt: tenant.createdAt,
      entitlementRevision: tenant.entitlementRevision,
    },
    usage: { activeUsers, totalUsers, doctors, visits30d, orders30d, warehouseUsers: warehouse.length, wageWorkers },
    estimate: estimateMonthly({
      activeUsers,
      warehouseUsers: warehouse.length,
      minBillableUsers: tenant.minBillableUsers,
      freeWarehouseUsers: tenant.freeWarehouseUsers,
      rate,
    }),
    admins,
    recentAudit,
    renewalNotices,
  };
}

/* -------------------------------------------------------------------------- */
/*  Creating and changing an organisation                                     */
/* -------------------------------------------------------------------------- */

export interface CreateTenantInput {
  name: string;
  slug?: string;
  planKey: string;
  status: "trial" | "active";
  minBillableUsers: number;
  maxUsers: number | null;
  freeWarehouseUsers: number;
  maxWageWorkers?: number;
  ratePerUser: number | null;
  validUntil: Date | null;
  billingContact?: string | null;
  gstin?: string | null;
  codePrefix?: string;
  admin: { name: string; email: string };
}

async function bump(tx: Tx, tenantId: string): Promise<void> {
  await tx.tenant.update({ where: { id: tenantId }, data: { entitlementRevision: { increment: 1 } } });
}

export async function createTenant(adminId: string, input: CreateTenantInput) {
  const plan = await prisma.plan.findUnique({ where: { key: input.planKey } });
  if (!plan || !plan.isActive) throw new PlatformError(400, "PLAN_NOT_FOUND", "Choose an active plan.");

  const email = input.admin.email.trim().toLowerCase();
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    throw new PlatformError(409, "EMAIL_IN_USE", "That email already belongs to a user in another organisation.");
  }

  let slug: string;
  if (input.slug) {
    if (await prisma.tenant.findUnique({ where: { slug: input.slug }, select: { id: true } })) {
      throw new PlatformError(409, "SLUG_IN_USE", "That organisation code is taken.");
    }
    slug = input.slug;
  } else {
    slug = await uniqueSlug(toSlug(input.name));
  }

  const codePrefix = (input.codePrefix ?? derivePrefix(input.name)).toUpperCase();
  // The first admin chooses their own password through the invite link; this
  // random value is never shown or emailed.
  const passwordHash = await bcrypt.hash(randomBytes(32).toString("base64url"), 10);

  const { tenant, user } = await prisma.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({
      data: {
        name: input.name,
        slug,
        status: input.status,
        planId: plan.id,
        planStartsAt: new Date(),
        minBillableUsers: input.minBillableUsers,
        maxUsers: input.maxUsers,
        freeWarehouseUsers: input.freeWarehouseUsers,
        maxWageWorkers: input.maxWageWorkers ?? 0,
        ratePerUser: input.ratePerUser,
        validUntil: input.validUntil,
        billingContact: input.billingContact ?? null,
        gstin: input.gstin ?? null,
        // Managers see the headquarters their team works in. Admins can switch it off.
        settings: { codePrefix, features: { managerEffectiveHeadquarterScope: true } } as Prisma.InputJsonValue,
      },
    });
    const user = await tx.user.create({
      data: { tenantId: tenant.id, email, name: input.admin.name, passwordHash, role: "super_admin" },
    });
    await tx.tenantSubscription.create({
      data: {
        tenantId: tenant.id,
        planId: plan.id,
        minBillableUsers: input.minBillableUsers,
        maxUsers: input.maxUsers,
        ratePerUser: input.ratePerUser,
        validFrom: new Date(),
        validUntil: input.validUntil,
        changedBy: adminId,
        note: "Organisation created",
      },
    });
    await recordPlatformAudit(tx, {
      adminId,
      tenantId: tenant.id,
      action: "tenant_created",
      entity: "tenant",
      entityId: tenant.id,
      after: { name: input.name, slug, plan: plan.key, maxUsers: input.maxUsers, validUntil: input.validUntil, admin: email },
    });
    return { tenant, user };
  });

  void notificationsQueue
    .add("invite_email", { kind: "invite_email", to: user.email, name: user.name, tenantId: tenant.id }, { removeOnComplete: true, removeOnFail: 100 })
    .catch(() => {});

  return {
    tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug },
    admin: { id: user.id, email: user.email, name: user.name },
    // Shown once so the platform admin can share it if email is not configured.
    inviteLink: inviteLink(user.id),
  };
}

export interface UpdateTenantInput {
  name?: string;
  planKey?: string;
  minBillableUsers?: number;
  maxUsers?: number | null;
  freeWarehouseUsers?: number;
  maxWageWorkers?: number;
  ratePerUser?: number | null;
  validUntil?: Date | null;
  billingContact?: string | null;
  gstin?: string | null;
  note?: string;
  /** Go ahead although the new plan leaves open work behind (see downgrade-impact). */
  acknowledge?: boolean;
}

export async function updateTenant(adminId: string, tenantId: string, input: UpdateTenantInput) {
  const before = await prisma.tenant.findUnique({ where: { id: tenantId }, include: { plan: { select: { key: true } } } });
  if (!before) throw new PlatformError(404, "TENANT_NOT_FOUND", "Organisation not found.");

  let planId: string | undefined;
  if (input.planKey && input.planKey !== before.plan?.key) {
    const plan = await prisma.plan.findUnique({ where: { key: input.planKey } });
    if (!plan || !plan.isActive) throw new PlatformError(400, "PLAN_NOT_FOUND", "Choose an active plan.");
    planId = plan.id;
    const now = new Date();
    const state = await loadTenantFeatureState(tenantId);
    const newKeys = (await prisma.planFeature.findMany({ where: { planId }, select: { featureKey: true } })).map((f) => f.featureKey);
    await requireAcknowledged(tenantId, state, { planFeatureKeys: newKeys, overrides: state.overrides }, now, input.acknowledge);
  }

  const data: Prisma.TenantUpdateInput = {};
  if (input.name !== undefined) data.name = input.name;
  if (planId) { data.plan = { connect: { id: planId } }; data.planStartsAt = new Date(); }
  if (input.minBillableUsers !== undefined) data.minBillableUsers = input.minBillableUsers;
  if (input.maxUsers !== undefined) data.maxUsers = input.maxUsers;
  if (input.freeWarehouseUsers !== undefined) data.freeWarehouseUsers = input.freeWarehouseUsers;
  if (input.maxWageWorkers !== undefined) data.maxWageWorkers = input.maxWageWorkers;
  if (input.ratePerUser !== undefined) data.ratePerUser = input.ratePerUser;
  if (input.validUntil !== undefined) data.validUntil = input.validUntil;
  if (input.billingContact !== undefined) data.billingContact = input.billingContact;
  if (input.gstin !== undefined) data.gstin = input.gstin;

  const commercialChange =
    !!planId ||
    (input.minBillableUsers !== undefined && input.minBillableUsers !== before.minBillableUsers) ||
    (input.maxUsers !== undefined && input.maxUsers !== before.maxUsers) ||
    (input.freeWarehouseUsers !== undefined && input.freeWarehouseUsers !== before.freeWarehouseUsers) ||
    (input.maxWageWorkers !== undefined && input.maxWageWorkers !== before.maxWageWorkers) ||
    (input.ratePerUser !== undefined && Number(input.ratePerUser) !== Number(before.ratePerUser)) ||
    (input.validUntil !== undefined && input.validUntil?.getTime() !== before.validUntil?.getTime());

  const after = await prisma.$transaction(async (tx) => {
    const updated = await tx.tenant.update({ where: { id: tenantId }, data, include: { plan: { select: { key: true } } } });
    if (commercialChange) {
      await bump(tx, tenantId);
      await tx.tenantSubscription.create({
        data: {
          tenantId,
          planId: updated.planId,
          minBillableUsers: updated.minBillableUsers,
          maxUsers: updated.maxUsers,
          ratePerUser: updated.ratePerUser,
          validFrom: updated.planStartsAt,
          validUntil: updated.validUntil,
          changedBy: adminId,
          note: input.note ?? null,
        },
      });
    }
    await recordPlatformAudit(tx, {
      adminId,
      tenantId,
      action: "tenant_updated",
      entity: "tenant",
      entityId: tenantId,
      before: summarise(before),
      after: summarise(updated),
      reason: input.note ?? null,
    });
    return updated;
  });
  invalidateEntitlements(tenantId);
  if (input.validUntil !== undefined) tellAdminsOfDate(tenantId, before.validUntil, after.validUntil);
  return { id: after.id };
}

function summarise(t: { name: string; plan: { key: string } | null; minBillableUsers: number; maxUsers: number | null; freeWarehouseUsers: number; ratePerUser: unknown; validUntil: Date | null; status: string }) {
  return {
    name: t.name,
    plan: t.plan?.key ?? null,
    minBillableUsers: t.minBillableUsers,
    maxUsers: t.maxUsers,
    freeWarehouseUsers: t.freeWarehouseUsers,
    ratePerUser: t.ratePerUser === null || t.ratePerUser === undefined ? null : Number(t.ratePerUser),
    validUntil: t.validUntil,
    status: t.status,
  };
}

export async function setTenantStatus(
  adminId: string,
  tenantId: string,
  action: "suspend" | "reactivate" | "extend",
  opts: { reason?: string; validUntil?: Date },
  now = new Date(),
) {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) throw new PlatformError(404, "TENANT_NOT_FOUND", "Organisation not found.");

  const data: Prisma.TenantUpdateInput = {};
  const zone = zoneOf(tenant.settings);
  if (action === "suspend") {
    data.status = "suspended";
  } else if (action === "reactivate") {
    if (hasLapsed(tenant.validUntil, now, zone)) {
      throw new PlatformError(409, "VALIDITY_LAPSED", "The validity date has passed. Extend it first.");
    }
    data.status = "active";
  } else {
    // The date is the last paid day, so today itself is a valid choice.
    if (!opts.validUntil || hasLapsed(opts.validUntil, now, zone)) {
      throw new PlatformError(400, "BAD_DATE", "Choose today or a later date.");
    }
    data.validUntil = opts.validUntil;
    if (tenant.status === "expired") data.status = "active";
  }

  await prisma.$transaction(async (tx) => {
    await tx.tenant.update({ where: { id: tenantId }, data });
    await bump(tx, tenantId);
    if (action === "suspend") {
      // End live sessions now; the API gate already refuses their access tokens.
      await tx.refreshToken.updateMany({ where: { tenantId, revokedAt: null }, data: { revokedAt: now } });
    }
    await recordPlatformAudit(tx, {
      adminId,
      tenantId,
      action: `tenant_${action}`,
      entity: "tenant",
      entityId: tenantId,
      before: { status: tenant.status, validUntil: tenant.validUntil },
      after: { status: data.status ?? tenant.status, validUntil: data.validUntil ?? tenant.validUntil },
      reason: opts.reason ?? null,
    });
  });
  invalidateEntitlements(tenantId);
  if (action === "extend") tellAdminsOfDate(tenantId, tenant.validUntil, opts.validUntil ?? null);
}

/** After the date is saved: the company's admins are told, without holding up the console. */
function tellAdminsOfDate(tenantId: string, before: Date | null, after: Date | null) {
  void tellRenewalChanged(tenantId, before, after).catch((err) => console.warn("[renewal] telling admins of a changed date failed:", (err as Error).message));
}

export async function resendInvite(adminId: string, tenantId: string, userId?: string) {
  const user = await prisma.user.findFirst({
    where: userId ? { id: userId, tenantId } : { tenantId, role: "super_admin", accountStatus: "ACTIVE" },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, name: true },
  });
  if (!user) throw new PlatformError(404, "USER_NOT_FOUND", "No admin user found for this organisation.");
  void notificationsQueue
    .add("invite_email", { kind: "invite_email", to: user.email, name: user.name, tenantId }, { removeOnComplete: true, removeOnFail: 100 })
    .catch(() => {});
  await recordPlatformAudit(prisma, { adminId, tenantId, action: "invite_resent", entity: "user", entityId: user.id });
  return { user, inviteLink: inviteLink(user.id) };
}

/* -------------------------------------------------------------------------- */
/*  Per-tenant features                                                       */
/* -------------------------------------------------------------------------- */

async function loadTenantFeatureState(tenantId: string, db: Pick<Tx, "tenant"> = prisma) {
  const tenant = await db.tenant.findUnique({
    where: { id: tenantId },
    select: {
      plan: { select: { key: true, features: { select: { featureKey: true } } } },
      tenantFeatures: true,
    },
  });
  if (!tenant) throw new PlatformError(404, "TENANT_NOT_FOUND", "Organisation not found.");
  return {
    planFeatureKeys: tenant.plan ? tenant.plan.features.map((f) => f.featureKey) : null,
    overrides: tenant.tenantFeatures.map((o) => ({ featureKey: o.featureKey, state: o.state, expiresAt: o.expiresAt, reason: o.reason })),
    planKey: tenant.plan?.key ?? null,
  };
}

export async function describeTenantFeatures(tenantId: string, now = new Date()) {
  const state = await loadTenantFeatureState(tenantId);
  const features = describeFeatures({ planFeatureKeys: state.planFeatureKeys, overrides: state.overrides, now });
  const effective = new Set(features.filter((f) => f.effective).map((f) => f.key));
  return {
    plan: state.planKey,
    features,
    problems: dependencyProblems(effective),
    differences: features.filter((f) => f.badge === "added" || f.badge === "trial" || f.badge === "removed").length,
  };
}

export interface FeatureChange {
  state: "on" | "off" | "plan";
  reason?: string;
  expiresAt?: Date | null;
  /** Go ahead although switching it off leaves open work behind. */
  acknowledge?: boolean;
}

type FeatureState = { planFeatureKeys: string[] | null; overrides: FeatureOverrideRow[] };

async function impactOfChange(tenantId: string, before: FeatureState, after: FeatureState, now: Date) {
  const had = computeEffectiveFeatures({ ...before, now });
  const keeps = computeEffectiveFeatures({ ...after, now });
  return downgradeImpact(tenantId, [...had].filter((k) => !keeps.has(k)), now);
}

/** The state after switching one feature to on / off / back to the plan. */
function withOverride(state: FeatureState, featureKey: string, to: "on" | "off" | "plan"): FeatureState {
  const others = state.overrides.filter((o) => o.featureKey !== featureKey);
  const inPlan = (state.planFeatureKeys ?? FEATURE_KEYS).includes(featureKey);
  const needed = overrideFor(inPlan, to === "plan" ? inPlan : to === "on");
  return { planFeatureKeys: state.planFeatureKeys, overrides: needed ? [...others, { featureKey, state: needed, expiresAt: null, reason: null }] : others };
}

/**
 * What a plan change or a feature switch-off would leave behind, for the
 * console to show before saving. Same check the save itself makes.
 */
export async function previewDowngrade(tenantId: string, change: { planKey?: string; featureKey?: string; state?: "on" | "off" | "plan" }, now = new Date()) {
  const state = await loadTenantFeatureState(tenantId);
  let after: FeatureState;
  if (change.planKey) {
    const plan = await prisma.plan.findUnique({ where: { key: change.planKey }, select: { features: { select: { featureKey: true } } } });
    if (!plan) throw new PlatformError(400, "PLAN_NOT_FOUND", "Choose an active plan.");
    after = { planFeatureKeys: plan.features.map((f) => f.featureKey), overrides: state.overrides };
  } else if (change.featureKey && change.state) {
    if (!FEATURE_KEYS.includes(change.featureKey)) throw new PlatformError(404, "FEATURE_NOT_FOUND", "Unknown feature.");
    after = withOverride(state, change.featureKey, change.state);
  } else {
    throw new PlatformError(400, "BAD_REQUEST", "Give a plan, or a feature and its new state.");
  }
  return { impact: await impactOfChange(tenantId, state, after, now) };
}

/**
 * Refuses a change that takes away features with work still open (an access
 * case, pending leave, unpaid payslips...), unless the operator acknowledged
 * it. The console shows the list and asks again.
 */
async function requireAcknowledged(
  tenantId: string,
  before: FeatureState,
  after: FeatureState,
  now: Date,
  acknowledge: boolean | undefined,
) {
  if (acknowledge) return;
  const impact = await impactOfChange(tenantId, before, after, now);
  if (impact.length) {
    throw new PlatformError(409, "DOWNGRADE_IMPACT", "This change leaves open work in the organisation that nobody could finish.", { impact });
  }
}

export async function setFeatureOverride(adminId: string, tenantId: string, featureKey: string, change: FeatureChange, now = new Date()) {
  if (!FEATURE_KEYS.includes(featureKey)) throw new PlatformError(404, "FEATURE_NOT_FOUND", "Unknown feature.");
  if (change.state !== "plan" && (!change.reason || change.reason.trim().length < 3)) {
    throw new PlatformError(400, "REASON_REQUIRED", "Add a reason for this change.");
  }
  if (change.expiresAt && change.expiresAt.getTime() <= now.getTime()) {
    throw new PlatformError(400, "BAD_DATE", "The trial end date must be in the future.");
  }
  if (change.expiresAt && change.state !== "on") {
    throw new PlatformError(400, "BAD_EXPIRY", "Only an added feature can have an end date.");
  }

  if (change.state !== "on") {
    const state = await loadTenantFeatureState(tenantId);
    await requireAcknowledged(tenantId, state, withOverride(state, featureKey, change.state), now, change.acknowledge);
  }

  await prisma.$transaction(async (tx) => {
    const state = await loadTenantFeatureState(tenantId, tx);
    const inPlan = (state.planFeatureKeys ?? FEATURE_KEYS).includes(featureKey);
    const existing = state.overrides.find((o) => o.featureKey === featureKey) ?? null;
    // Store only a real difference from the plan; "follow the plan" removes the row.
    const wanted = change.state === "plan" ? inPlan : change.state === "on";
    const needed = overrideFor(inPlan, wanted);

    if (!needed) {
      await tx.tenantFeature.deleteMany({ where: { tenantId, featureKey } });
    } else {
      await tx.tenantFeature.upsert({
        where: { tenantId_featureKey: { tenantId, featureKey } },
        create: { tenantId, featureKey, state: needed, reason: change.reason ?? null, expiresAt: change.expiresAt ?? null, updatedBy: adminId },
        update: { state: needed, reason: change.reason ?? null, expiresAt: change.expiresAt ?? null, updatedBy: adminId },
      });
    }
    await bump(tx, tenantId);
    await recordPlatformAudit(tx, {
      adminId,
      tenantId,
      action: "feature_changed",
      entity: "feature",
      entityId: featureKey,
      before: existing ? { state: existing.state, expiresAt: existing.expiresAt } : { follows: "plan", inPlan },
      after: needed ? { state: needed, expiresAt: change.expiresAt ?? null } : { follows: "plan", inPlan },
      reason: change.reason ?? null,
    });
  });
  invalidateEntitlements(tenantId);
  return describeTenantFeatures(tenantId, now);
}

export async function resetTenantFeatures(adminId: string, tenantId: string, acknowledge?: boolean, now = new Date()) {
  const state = await loadTenantFeatureState(tenantId);
  await requireAcknowledged(tenantId, state, { planFeatureKeys: state.planFeatureKeys, overrides: [] }, now, acknowledge);
  await prisma.$transaction(async (tx) => {
    const removed = await tx.tenantFeature.deleteMany({ where: { tenantId } });
    await bump(tx, tenantId);
    await recordPlatformAudit(tx, { adminId, tenantId, action: "features_reset", entity: "feature", after: { removedOverrides: removed.count } });
  });
  invalidateEntitlements(tenantId);
  return describeTenantFeatures(tenantId);
}

/** Make this tenant's effective features match another tenant's, using overrides against its own plan. */
export async function copyTenantFeatures(adminId: string, tenantId: string, fromTenantId: string, now = new Date(), acknowledge?: boolean) {
  if (tenantId === fromTenantId) throw new PlatformError(400, "SAME_TENANT", "Choose a different organisation.");
  const [target, source] = await Promise.all([loadTenantFeatureState(tenantId), loadTenantFeatureState(fromTenantId)]);
  const wanted = computeEffectiveFeatures({ planFeatureKeys: source.planFeatureKeys, overrides: source.overrides, now });
  const planSet = new Set(target.planFeatureKeys ?? FEATURE_KEYS);
  const sourceName = (await prisma.tenant.findUnique({ where: { id: fromTenantId }, select: { name: true } }))?.name ?? fromTenantId;
  const copied = FEATURES.flatMap((f) => {
    const needed = overrideFor(planSet.has(f.key), wanted.has(f.key));
    return needed ? [{ featureKey: f.key, state: needed, expiresAt: null, reason: null }] : [];
  });
  await requireAcknowledged(tenantId, target, { planFeatureKeys: target.planFeatureKeys, overrides: copied }, now, acknowledge);

  await prisma.$transaction(async (tx) => {
    await tx.tenantFeature.deleteMany({ where: { tenantId } });
    const rows = FEATURES.flatMap((f) => {
      const needed = overrideFor(planSet.has(f.key), wanted.has(f.key));
      return needed ? [{ tenantId, featureKey: f.key, state: needed, reason: `Copied from ${sourceName}`, updatedBy: adminId }] : [];
    });
    if (rows.length) await tx.tenantFeature.createMany({ data: rows });
    await bump(tx, tenantId);
    await recordPlatformAudit(tx, { adminId, tenantId, action: "features_copied", entity: "feature", after: { from: fromTenantId, overrides: rows.length } });
  });
  invalidateEntitlements(tenantId);
  return describeTenantFeatures(tenantId, now);
}
