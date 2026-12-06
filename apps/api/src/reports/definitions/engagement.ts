import type { Prisma } from "@prisma/client";

import { prisma } from "../../db.js";
import { amount, money, monthKeyOf } from "./shared.js";
import type { ReportContext, ReportDefinition, ReportRow } from "../types.js";

/**
 * Campaigns, CME and learning.
 *
 * CME and camp reporting carries a compliance edge in India as well as a
 * marketing one: UCPMP governs what a company may spend on engaging a
 * prescriber, so the consolidated statement of an event — who attended, what it
 * cost — is an audit artefact and not only a marketing readout. That is why the
 * event report offers PDF and is worded as a statement.
 *
 * `CmeEvent` has an `organizerId` but no territory, and `EventRegistration.repId`
 * is nullable (a doctor can be registered by the office rather than by a rep).
 * Event reports therefore scope on the organiser, and the attendance report
 * scopes on the registering rep, with unattributed registrations shown rather
 * than dropped — an event nobody is credited with is still an event that happened.
 */

/** Names for a set of user ids. */
async function userNames(ctx: ReportContext, ids: Array<string | null>): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter((id): id is string => Boolean(id));
  if (unique.length === 0) return new Map();
  // scope-ok: resolves names for ids drawn from the already-scoped rows above.
  const users = await prisma.user.findMany({
    where: { tenantId: ctx.user.tenantId, id: { in: unique } },
    select: { id: true, name: true },
  });
  return new Map(users.map((u) => [u.id, u.name]));
}

export const cmeEventStatement: ReportDefinition = {
  id: "cme_event_statement",
  name: "Camp & CME Consolidated Statement",
  description:
    "Events held in the period with budget, attendance and the doctors who took part.",
  category: "engagement",
  keywords: ["CME", "camp", "event", "conference", "UCPMP", "sponsorship", "attendance"],
  // Signed by the organising manager and attached to the expense voucher.
  formats: ["xlsx", "pdf"],
  defaultFormat: "pdf",
  filters: ["month", "dateRange"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  scopeColumns: { rep: "organizerId" },
  columns: [
    { key: "date", header: "Date", type: "date", width: 14 },
    { key: "title", header: "Event", width: 32 },
    { key: "type", header: "Type", width: 12 },
    { key: "venue", header: "Venue", width: 24 },
    { key: "principal", header: "Principal", width: 20 },
    { key: "organizer", header: "Organiser", width: 22 },
    { key: "budget", header: "Budget", type: "money", width: 14 },
    { key: "invited", header: "Invited", type: "number", width: 10 },
    { key: "attended", header: "Attended", type: "number", width: 10 },
    { key: "attendanceRate", header: "Attendance", type: "percent", width: 12 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.CmeEventWhereInput = {
      startsAt: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const events = await prisma.cmeEvent.findMany({
      where: ctx.where(filter),
      select: {
        startsAt: true,
        title: true,
        type: true,
        venue: true,
        budget: true,
        principal: { select: { name: true } },
        organizer: { select: { name: true } },
        registrations: { select: { status: true } },
      },
      orderBy: [{ startsAt: "asc" }],
    });

    return events.map((e) => {
      const invited = e.registrations.length;
      // "Attended" is the recorded status, not "not cancelled" — an invitation
      // nobody responded to is not attendance, and counting it that way is how
      // an event report flatters itself.
      const attended = e.registrations.filter((r) => r.status === "attended").length;
      return {
        date: e.startsAt,
        title: e.title,
        type: e.type,
        venue: e.venue,
        principal: e.principal?.name ?? "—",
        organizer: e.organizer?.name ?? "—",
        budget: money(e.budget),
        invited,
        attended,
        attendanceRate: invited > 0 ? attended / invited : null,
      };
    });
  },
};

export const eventAttendance: ReportDefinition = {
  id: "event_attendance",
  name: "Event Attendance & Feedback",
  description: "Doctor-level attendance and post-event feedback for each event.",
  category: "engagement",
  keywords: ["attendance", "registration", "feedback", "CME attendance", "delegate"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  heavy: true,
  columns: [
    { key: "date", header: "Event Date", type: "date", width: 14 },
    { key: "event", header: "Event", width: 30 },
    { key: "doctor", header: "Doctor", width: 28 },
    { key: "rep", header: "Registered By", width: 22 },
    { key: "status", header: "Status", width: 12 },
    { key: "feedback", header: "Feedback", width: 40 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.EventRegistrationWhereInput = {
      event: { startsAt: { gte: ctx.filters.from, lt: ctx.filters.to } },
    };

    const registrations = await prisma.eventRegistration.findMany({
      where: ctx.where(filter),
      select: {
        status: true,
        feedback: true,
        doctor: { select: { name: true } },
        rep: { select: { name: true } },
        event: { select: { title: true, startsAt: true } },
      },
      orderBy: [{ createdAt: "asc" }],
    });

    return registrations.map((r) => ({
      date: r.event?.startsAt ?? null,
      event: r.event?.title ?? "—",
      doctor: r.doctor?.name ?? "—",
      // Nullable: the office can register a doctor without a rep involved.
      rep: r.rep?.name ?? "Office",
      status: r.status,
      feedback: r.feedback,
    }));
  },
};

export const detailingSessionReport: ReportDefinition = {
  id: "detailing_sessions",
  name: "e-Detailing Session Report",
  description:
    "Digital detailing sessions — which asset was shown, for how long, and the reaction recorded.",
  category: "engagement",
  keywords: ["e-detailing", "CLM", "detailing", "visual aid", "slides", "engagement"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  heavy: true,
  columns: [
    { key: "date", header: "Date", type: "datetime", width: 18 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "customer", header: "Shown To", width: 28 },
    { key: "asset", header: "Asset", width: 30 },
    { key: "minutes", header: "Minutes Viewed", type: "number", width: 14 },
    { key: "slidesViewed", header: "Slides", type: "number", width: 9 },
    { key: "reaction", header: "Reaction", width: 14 },
    { key: "signed", header: "Signed", width: 9 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.DetailingSessionWhereInput = {
      createdAt: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const sessions = await prisma.detailingSession.findMany({
      where: ctx.where(filter),
      select: {
        createdAt: true,
        secondsViewed: true,
        slidesViewed: true,
        reaction: true,
        signatureKey: true,
        rep: { select: { name: true } },
        asset: { select: { title: true } },
        doctor: { select: { name: true } },
        chemist: { select: { name: true } },
        stockist: { select: { name: true } },
        farm: { select: { name: true } },
      },
      orderBy: [{ createdAt: "asc" }],
    });

    return sessions.map((s) => ({
      date: s.createdAt,
      rep: s.rep?.name ?? "—",
      customer:
        s.doctor?.name ?? s.chemist?.name ?? s.stockist?.name ?? s.farm?.name ?? "—",
      asset: s.asset?.title ?? "—",
      // Reported in minutes: seconds is the storage unit, but "412" is not a
      // figure anyone reads across a column.
      minutes: Math.round((s.secondsViewed / 60) * 10) / 10,
      slidesViewed: s.slidesViewed,
      reaction: s.reaction,
      signed: s.signatureKey ? "Yes" : "No",
    }));
  },
};

export const learningProgressReport: ReportDefinition = {
  id: "learning_progress",
  name: "E-Learning Progress & Quiz Scores",
  description: "Course completion and quiz results per user.",
  category: "engagement",
  keywords: ["e-learning", "training", "course", "quiz", "certification", "LMS"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  scopeColumns: { rep: "userId" },
  heavy: true,
  columns: [
    { key: "user", header: "User", width: 24 },
    { key: "course", header: "Course", width: 32 },
    { key: "itemsStarted", header: "Items Started", type: "number", width: 13 },
    { key: "itemsCompleted", header: "Completed", type: "number", width: 11 },
    { key: "completionPct", header: "Completion", type: "percent", width: 12 },
    { key: "lastActivity", header: "Last Activity", type: "date", width: 14 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.LearningProgressWhereInput = {
      updatedAt: { gte: ctx.filters.from, lt: ctx.filters.to },
    };

    const progress = await prisma.learningProgress.findMany({
      where: ctx.where(filter),
      select: {
        userId: true,
        completed: true,
        updatedAt: true,
        course: { select: { id: true, title: true } },
      },
    });
    if (progress.length === 0) return [];

    type Row = {
      user: string;
      course: string;
      itemsStarted: number;
      itemsCompleted: number;
      lastActivity: Date;
    };
    const rows = new Map<string, Row & { userId: string }>();

    for (const p of progress) {
      const key = `${p.userId}|${p.course?.id ?? "?"}`;
      const row =
        rows.get(key) ??
        {
          userId: p.userId,
          user: "—",
          course: p.course?.title ?? "—",
          itemsStarted: 0,
          itemsCompleted: 0,
          lastActivity: p.updatedAt,
        };
      row.itemsStarted += 1;
      if (p.completed) row.itemsCompleted += 1;
      if (p.updatedAt > row.lastActivity) row.lastActivity = p.updatedAt;
      rows.set(key, row);
    }

    const names = await userNames(ctx, [...rows.values()].map((r) => r.userId));

    return [...rows.values()]
      .map((r) => ({
        user: names.get(r.userId) ?? "—",
        course: r.course,
        itemsStarted: r.itemsStarted,
        itemsCompleted: r.itemsCompleted,
        completionPct: r.itemsStarted > 0 ? r.itemsCompleted / r.itemsStarted : null,
        lastActivity: r.lastActivity,
      }))
      .sort((a, b) => a.user.localeCompare(b.user) || a.course.localeCompare(b.course));
  },
};

export const engagementReports: ReportDefinition[] = [
  cmeEventStatement,
  eventAttendance,
  detailingSessionReport,
  learningProgressReport,
];
