import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import { enqueueAudit } from "../queues.js";
import { uploadFile, getObjectStream, storageKeys } from "../lib/storage.js";
import { sendPushToUsers } from "../services/push.service.js";
import { accessAtLeast, permissionForUser } from "./rbac.js";

/**
 * `periodLabel` is a machine-sortable key, not a display string — the UI derives
 * it from the selected period so it can never be free-typed. Each period has its
 * own shape, enforced below.
 */
const PERIOD_LABEL_RE = {
  monthly: /^\d{4}-(0[1-9]|1[0-2])$/,
  quarterly: /^\d{4}-Q[1-4]$/,
  yearly: /^\d{4}$/,
} as const;

const PERIOD_LABEL_EG = {
  monthly: "YYYY-MM (e.g. 2026-08)",
  quarterly: "YYYY-Qn (e.g. 2026-Q3)",
  yearly: "YYYY (e.g. 2026)",
} as const;

const CourseFields = z.object({
  title: z.string().min(2),
  description: z.string().max(2000).optional(),
  period: z.enum(["monthly", "quarterly", "yearly"]).default("monthly"),
  periodLabel: z.string().min(4).max(10),
  passScore: z.coerce.number().int().min(0).max(100).default(60),
  /// Legacy single value, still accepted so an older client keeps working.
  audience: z.enum(["all", "mr", "manager"]).optional(),
  /// Who the course is for. Absent means everybody.
  audiences: z.array(z.enum(["all", "mr", "manager"])).min(1).optional(),
  /// Null / absent means unlimited sittings.
  maxAttempts: z.coerce.number().int().min(1).max(50).nullish(),
  /// Require every piece of material to be opened before the assessment.
  requireContent: z.boolean().default(false),
});

/// Normalise whichever audience form the client sent into the pair the row
/// stores: the list, plus the legacy scalar kept in sync as its first entry.
///
/// `all` collapses everything else away — a course for everybody *and* managers
/// is a course for everybody, and storing both invites a filter that matches a
/// manager twice.
function resolveAudiences(input: { audience?: string; audiences?: string[] }) {
  const list = input.audiences?.length
    ? [...new Set(input.audiences)]
    : [input.audience ?? "all"];
  const normalised = list.includes("all") ? ["all"] : list;
  return { audiences: normalised, audience: normalised[0]! };
}

/// The audience values that reach a given role, for the learner-facing filter.
export function audiencesFor(role: string): string[] {
  return ["all", role === "manager" ? "manager" : "mr"];
}

const CreateCourse = CourseFields.superRefine((v, ctx) => {
  if (!PERIOD_LABEL_RE[v.period].test(v.periodLabel)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["periodLabel"],
      message: `For a ${v.period} course the period must be ${PERIOD_LABEL_EG[v.period]}.`,
    });
  }
});

const UpdateCourse = CourseFields.partial().extend({ isPublished: z.boolean().optional() });

const AddContent = z.object({
  title: z.string().min(1),
  type: z.enum(["pdf", "ppt", "video"]),
  s3Key: z.string().min(1),
  order: z.coerce.number().int().min(0).default(0),
});

const UpdateContent = z.object({
  title: z.string().min(1).optional(),
  order: z.coerce.number().int().min(0).optional(),
});

/**
 * Zod's `flatten()` is an object, and the web client only surfaces `error` when
 * it is a string — so send a human-readable summary there and keep the full
 * field map under `details`. Without this a failed save shows only "Bad Request".
 */
function invalid(err: z.ZodError): { error: string; details: z.typeToFlattenedError<unknown> } {
  const flat = err.flatten();
  const fieldMsg = Object.entries(flat.fieldErrors)
    .map(([field, msgs]) => (msgs?.[0] ? `${field}: ${msgs[0]}` : null))
    .find(Boolean);
  return { error: fieldMsg ?? flat.formErrors[0] ?? "Invalid request", details: flat };
}

const AddQuestion = z.object({
  text: z.string().min(1),
  options: z.array(z.string().min(1)).min(2).max(6),
  correctIndex: z.coerce.number().int().min(0),
  order: z.coerce.number().int().min(0).default(0),
});

/// Every field optional: an author fixing a typo sends only `text`, and
/// requiring the whole question back would make a partial edit impossible.
const UpdateQuestion = z.object({
  text: z.string().min(1).optional(),
  options: z.array(z.string().min(1)).min(2).max(6).optional(),
  correctIndex: z.coerce.number().int().min(0).optional(),
  order: z.coerce.number().int().min(0).optional(),
});

const SubmitAttempt = z.object({
  answers: z.record(z.string(), z.coerce.number().int().min(0)),
});

const SaveProgress = z.object({
  contentId: z.string().min(1),
  /// Whole seconds into a video; always 0 for a document.
  position: z.coerce.number().int().min(0).default(0),
  completed: z.boolean().default(false),
});

/**
 * The learner's standing on a course, from their attempts.
 *
 * Best attempt, not latest. `myStatus` used to read the most recent attempt, so
 * a rep who passed and then retook the assessment and failed showed **failed** —
 * their pass erased from every screen. A pass, once earned, stands.
 */
function standingFrom(attempts: Array<{ status: string; score: number; submittedAt: Date | null; id: string }>) {
  const sat = attempts.filter((a) => a.status !== "in_progress");
  if (sat.length === 0) {
    return { myStatus: "not_started" as const, myScore: null, bestAttemptId: null, attemptCount: 0, lastAttemptAt: null };
  }
  const best = sat.reduce((a, b) => (b.score > a.score ? b : a));
  const passed = sat.some((a) => a.status === "passed");
  const lastAt = sat
    .map((a) => a.submittedAt)
    .filter((d): d is Date => d != null)
    .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  return {
    myStatus: passed ? "passed" : "failed",
    myScore: best.score,
    bestAttemptId: best.id,
    attemptCount: sat.length,
    lastAttemptAt: lastAt,
  };
}

/// The course as an author needs it back after a write.
///
/// `PATCH /courses/:id` used to return `{ id, isPublished }` — two fields — so a
/// client that wanted to render what it had just saved had to refetch.
function courseAdminRow(c: {
  id: string; title: string; description: string | null;
  period: string; periodLabel: string; passScore: number;
  audience: string; audiences: string[]; isPublished: boolean;
  maxAttempts: number | null; requireContent: boolean;
  createdAt: Date; updatedAt: Date;
}) {
  return {
    id: c.id,
    title: c.title,
    description: c.description,
    period: c.period,
    periodLabel: c.periodLabel,
    passScore: c.passScore,
    audience: c.audience,
    audiences: c.audiences,
    isPublished: c.isPublished,
    maxAttempts: c.maxAttempts,
    requireContent: c.requireContent,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

/**
 * Tell the course's audience it exists.
 *
 * Writes an in-app `Alert` per recipient and pushes to their devices from the
 * same place, so the two can never describe different things — the pattern the
 * DCR decision already follows.
 *
 * Only the roles the course actually targets are notified. Publishing a
 * manager-only module used to notify nobody at all; notifying everybody would
 * be worse.
 */
async function announceCoursePublished(course: {
  id: string; tenantId: string; title: string; audiences: string[]; periodLabel: string;
}): Promise<void> {
  const targeted = course.audiences.includes("all")
    ? ["mr", "manager", "admin", "super_admin"]
    : course.audiences.flatMap((a) => (a === "manager" ? ["manager"] : ["mr"]));

  const recipients = await prisma.user.findMany({
    where: { tenantId: course.tenantId, role: { in: targeted as never }, accountStatus: "ACTIVE" },
    select: { id: true },
  });
  if (recipients.length === 0) return;

  const title = "New training assigned";
  const body = `"${course.title}" is now available. Complete the material and pass the assessment.`;

  // One addressed alert each, rather than a single tenant-wide row: a learner's
  // training list is personal, and an unaddressed alert cannot be marked read
  // by one person without hiding it from everyone.
  await prisma.alert.createMany({
    data: recipients.map((r) => ({
      tenantId: course.tenantId,
      userId: r.id,
      type: "elearning.published",
      severity: "info" as const,
      title,
      body,
      entityId: course.id,
    })),
  });

  await sendPushToUsers(recipients.map((r) => r.id), {
    tenantId: course.tenantId,
    title,
    body,
    category: "general",
    route: "/elearning",
    entityType: "Course",
    entityId: course.id,
  });
}

/** Map an uploaded file's extension to the content type the schema stores, or null if unsupported. */
function contentTypeFor(ext: string): "pdf" | "ppt" | "video" | null {
  if (ext === "pdf") return "pdf";
  if (ext === "ppt" || ext === "pptx") return "ppt";
  if (["mp4", "mov", "m4v", "webm"].includes(ext)) return "video";
  return null;
}

export const elearningRoutes: FastifyPluginAsync = async (app) => {
  /**
   * Server-side file upload (mirrors /detailing/upload) — storage (MinIO) is
   * only reachable on the internal Docker network, so the browser can't PUT
   * to a presigned URL directly. The API receives the file and writes it
   * internally instead.
   */
  app.post("/upload", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const data = await req.file(); // limit set on plugin registration (200 MB)
    if (!data) return reply.code(400).send({ error: "no_file", message: "No file provided" });

    const ext = (data.filename.split(".").pop() ?? "").toLowerCase();
    const type = contentTypeFor(ext);
    if (!type) {
      return reply.code(400).send({ error: "unsupported_type", message: "Only PDF, PPT/PPTX, or MP4/MOV/WEBM video files are allowed." });
    }

    const buffer = await data.toBuffer();
    const key = storageKeys.learningContent(req.user.tenantId, randomUUID(), ext);
    try {
      await uploadFile({ key, body: buffer, contentType: data.mimetype });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(503).send({ error: "storage_unavailable", message: `File storage is not reachable. (${msg})` });
    }
    return { key, type };
  });

  /**
   * A short-lived ticket for one piece of material, mirroring
   * `/detailing/assets/:id/file-token`.
   *
   * `<video>`, `<iframe>` and a native player cannot send an `Authorization`
   * header, and `@fastify/jwt` reads only that header — so pointing any of them
   * at the file route returned 401. Without this the clients had no option but
   * to download the whole file as a blob before showing anything, which is why
   * a 100 MB video was unusable in the field.
   *
   * Narrow on purpose: one content id, one tenant, five minutes, and a `typ`
   * the login token does not carry, so it cannot be replayed elsewhere. Minting
   * it needs a real session, which is where the access check happens.
   */
  app.get("/content/:contentId/file-token", { preHandler: app.requirePermission("elearning", "read") }, async (req, reply) => {
    const { contentId } = req.params as { contentId: string };
    const { tenantId, role } = req.user;
    const canAuthor = accessAtLeast(await permissionForUser(req.user, "elearning"), "write");

    const ct = await prisma.learningContent.findUnique({
      where: { id: contentId },
      include: { course: { select: { isPublished: true } } },
    });
    if (!ct || ct.tenantId !== tenantId) return reply.code(404).send({ error: "Not found" });
    if (!canAuthor && !ct.course.isPublished) return reply.code(404).send({ error: "Not found" });

    const token = await reply.jwtSign(
      { sub: contentId, tenantId, role, canAuthor, typ: "learning_file" } as never,
      { expiresIn: "5m" },
    );
    return { token, expiresInSeconds: 300 };
  });

  /**
   * Stream a content file through the API — same reason as /upload above.
   *
   * Authenticated by the caller's session or by a `?token=` ticket, and honours
   * `Range`. Both matter for video: without the ticket a player cannot
   * authenticate at all, and without ranges it must fetch the entire file
   * before the first frame and can never seek.
   */
  app.get("/content/:contentId/file", async (req, reply) => {
    const { contentId } = req.params as { contentId: string };
    const ticket = (req.query as { token?: string }).token;

    let tenantId: string;
    let canAuthor: boolean;
    if (ticket) {
      try {
        const claims = app.jwt.verify(ticket) as {
          typ?: string; sub?: string; tenantId?: string; canAuthor?: boolean;
        };
        // Scope checked, not assumed: a login token replayed here, or a ticket
        // minted for different material, must not open this file.
        if (claims.typ !== "learning_file" || claims.sub !== contentId || !claims.tenantId) {
          return reply.code(401).send({ error: "invalid_token" });
        }
        tenantId = claims.tenantId;
        canAuthor = claims.canAuthor === true;
      } catch {
        return reply.code(401).send({ error: "invalid_token" });
      }
    } else {
      try {
        await req.jwtVerify();
      } catch {
        return reply.code(401).send({ error: "Unauthorized" });
      }
      tenantId = req.user.tenantId;
      if (!accessAtLeast(await permissionForUser(req.user, "elearning"), "read")) {
        return reply.code(403).send({ error: "Forbidden", message: "E-learning read access is required." });
      }
      canAuthor = accessAtLeast(await permissionForUser(req.user, "elearning"), "write");
    }

    const ct = await prisma.learningContent.findUnique({ where: { id: contentId }, include: { course: true } });
    if (!ct || ct.tenantId !== tenantId) return reply.code(404).send({ error: "Not found" });
    if (!canAuthor && !ct.course.isPublished) return reply.code(404).send({ error: "Not found" });

    const range = req.headers.range;
    try {
      const { body, contentType, contentLength, contentRange, totalLength } =
        await getObjectStream(ct.s3Key, range);
      reply.header("Content-Type", contentType ?? "application/octet-stream");
      // Advertised whether or not this request was ranged, so a player knows
      // seeking is available before it asks.
      reply.header("Accept-Ranges", "bytes");
      if (contentLength) reply.header("Content-Length", String(contentLength));
      reply.header("Content-Disposition", `inline; filename="${encodeURIComponent(ct.title)}"`);
      if (range && contentRange) {
        reply.header("Content-Range", contentRange);
        reply.code(206);
      } else if (totalLength) {
        reply.header("Content-Length", String(totalLength));
      }
      return reply.send(body);
    } catch {
      return reply.code(502).send({ error: "file_unavailable", message: "Could not load this file right now." });
    }
  });

  /* ── List courses ──────────────────────────────────────────────────────── */
  app.get("/courses", { preHandler: app.requirePermission("elearning", "read") }, async (req) => {
    const { tenantId, role, sub } = req.user;
    const isAdmin = accessAtLeast(await permissionForUser(req.user, "elearning"), "write");

    // Reps only see published courses targeted at their audience.
    const where = {
      tenantId,
      ...(isAdmin
        ? {}
        : {
            isPublished: true,
            // `hasSome` against the list, so a course targeting reps *and*
            // managers reaches both. The old `audience: { in: ... }` could only
            // ever match the single legacy column.
            audiences: { hasSome: audiencesFor(role) },
          }),
    };

    const courses = await prisma.course.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { contents: true, questions: true } } },
    });

    const courseIds = courses.map((c) => c.id);

    // Attempts and content progress for this learner. Both are needed to say
    // where someone stands: passing is the outcome, but "3 of 5 materials read"
    // is what tells them — and their manager — what is left to do.
    const [attempts, progress] = isAdmin
      ? [[], []]
      : await Promise.all([
          prisma.quizAttempt.findMany({
            where: { tenantId, userId: sub, courseId: { in: courseIds } },
            orderBy: { startedAt: "desc" },
          }),
          prisma.learningProgress.findMany({
            where: { tenantId, userId: sub, courseId: { in: courseIds } },
            select: { courseId: true, contentId: true, completed: true },
          }),
        ]);

    return {
      items: courses.map((c) => {
        const mine = attempts.filter((a) => a.courseId === c.id);
        const standing = standingFrom(mine);
        const seen = progress.filter((p) => p.courseId === c.id);
        return {
          id: c.id,
          title: c.title,
          description: c.description,
          period: c.period,
          periodLabel: c.periodLabel,
          passScore: c.passScore,
          audience: c.audience,
          audiences: c.audiences,
          isPublished: c.isPublished,
          maxAttempts: c.maxAttempts,
          requireContent: c.requireContent,
          contentCount: c._count.contents,
          questionCount: c._count.questions,
          createdAt: c.createdAt,
          ...standing,
          // Server-side now, not SharedPreferences: a reinstall no longer wipes
          // it and web and mobile can no longer disagree about the same course.
          viewedCount: seen.length,
          completedCount: seen.filter((p) => p.completed).length,
          attemptsLeft: c.maxAttempts == null
            ? null
            : Math.max(0, c.maxAttempts - standing.attemptCount),
        };
      }),
    };
  });

  /* ── Course detail ───────────────────────────────────────────────────── */
  app.get("/courses/:id", { preHandler: app.requirePermission("elearning", "read") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, role, sub } = req.user;
    const isAdmin = accessAtLeast(await permissionForUser(req.user, "elearning"), "write");

    const course = await prisma.course.findUnique({
      where: { id },
      include: {
        contents: { orderBy: { order: "asc" } },
        questions: { orderBy: { order: "asc" } },
      },
    });
    if (!course || course.tenantId !== tenantId) return reply.code(404).send({ error: "Not found" });
    if (!isAdmin && !course.isPublished) return reply.code(404).send({ error: "Not found" });

    const [myAttempts, progress] = isAdmin
      ? [[], []]
      : await Promise.all([
          prisma.quizAttempt.findMany({
            where: { tenantId, userId: sub, courseId: id },
            orderBy: { startedAt: "desc" },
          }),
          prisma.learningProgress.findMany({ where: { tenantId, userId: sub, courseId: id } }),
        ]);

    // No `url` here — content is served through GET /content/:contentId/file
    // (auth-gated, streamed from storage), not a direct storage link.
    const contents = course.contents.map((ct) => {
      const mine = progress.find((p) => p.contentId === ct.id);
      return {
        id: ct.id,
        title: ct.title,
        type: ct.type,
        order: ct.order,
        viewed: mine != null,
        completed: mine?.completed ?? false,
        // Where to resume a video. Documents always report 0.
        position: mine?.position ?? 0,
      };
    });

    const standing = standingFrom(myAttempts);
    const allViewed = course.contents.length === 0 ||
      course.contents.every((ct) => progress.some((p) => p.contentId === ct.id));
    const attemptsLeft = course.maxAttempts == null
      ? null
      : Math.max(0, course.maxAttempts - standing.attemptCount);

    // Why the assessment is closed, or null when it is open. Sent as a sentence
    // so both clients say the same thing rather than inventing their own.
    const quizBlockedReason = course.questions.length === 0
      ? "This course has no assessment."
      : course.requireContent && !allViewed
        ? "Open every piece of material before taking the assessment."
        : attemptsLeft === 0
          ? "You have used all your attempts for this course."
          : null;

    return {
      id: course.id,
      title: course.title,
      description: course.description,
      period: course.period,
      periodLabel: course.periodLabel,
      passScore: course.passScore,
      audience: course.audience,
      audiences: course.audiences,
      isPublished: course.isPublished,
      maxAttempts: course.maxAttempts,
      requireContent: course.requireContent,
      attemptsLeft,
      canTakeQuiz: !isAdmin && quizBlockedReason == null,
      quizBlockedReason,
      contents,
      // Questions: admins see the correct answer; reps only see the prompt/options.
      questions: course.questions.map((q) => ({
        id: q.id,
        text: q.text,
        options: q.options,
        order: q.order,
        ...(isAdmin ? { correctIndex: q.correctIndex } : {}),
      })),
      ...standing,
      // Every sitting, newest first, so a learner can see their own history —
      // which `/courses/:id/results` cannot give them, being admin-only.
      myAttempts: myAttempts
        .filter((a) => a.status !== "in_progress")
        .map((a) => ({ id: a.id, score: a.score, status: a.status, submittedAt: a.submittedAt })),
    };
  });

  /* ── Create / update / delete course (admin) ───────────────────────────── */
  app.post("/courses", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const parsed = CreateCourse.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalid(parsed.error));
    const course = await prisma.course.create({
      data: {
        tenantId: req.user.tenantId,
        createdBy: req.user.sub,
        ...parsed.data,
        // Both columns written together — see `resolveAudiences`.
        ...resolveAudiences(parsed.data),
      },
    });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "create", entityType: "Course", entityId: course.id });
    return reply.code(201).send({ id: course.id });
  });

  app.patch("/courses/:id", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = UpdateCourse.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalid(parsed.error));
    const existing = await prisma.course.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    // Guard: cannot publish a course with no questions.
    if (parsed.data.isPublished) {
      const qCount = await prisma.question.count({ where: { courseId: id } });
      if (qCount === 0) return reply.code(400).send({ error: "Add at least one assessment question before publishing." });
    }
    // Only touch the audience columns when the caller actually sent one,
    // so a publish toggle does not silently reset the audience to "all".
    const audienceGiven = parsed.data.audience != null || parsed.data.audiences != null;
    const updated = await prisma.course.update({
      where: { id },
      data: {
        ...parsed.data,
        ...(audienceGiven ? resolveAudiences(parsed.data) : {}),
      },
    });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "update", entityType: "Course", entityId: id });

    // Publishing is the moment the course becomes real to a learner, so it is
    // the moment to tell them. Guarded on the transition rather than the new
    // value: re-saving an already-published course must not notify twice.
    if (parsed.data.isPublished === true && !existing.isPublished) {
      void announceCoursePublished(updated).catch(() => {
        // Announcing is best-effort. A course is published either way, and
        // failing to notify must not roll that back.
      });
    }

    // The whole row, not `{ id, isPublished }`. A client that refetches on the
    // response was getting two fields and had to make a second round trip to
    // learn what it had just changed.
    return courseAdminRow(updated);
  });

  app.delete("/courses/:id", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.course.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    await prisma.course.delete({ where: { id } });
    await enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: "delete", entityType: "Course", entityId: id });
    return { ok: true };
  });

  /* ── Content management (admin) ────────────────────────────────────────── */
  app.post("/courses/:id/content", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = AddContent.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalid(parsed.error));
    const course = await prisma.course.findUnique({ where: { id } });
    if (!course || course.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    const ct = await prisma.learningContent.create({
      data: { tenantId: req.user.tenantId, courseId: id, ...parsed.data },
    });
    return reply.code(201).send({ id: ct.id });
  });

  app.patch("/content/:contentId", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const { contentId } = req.params as { contentId: string };
    const parsed = UpdateContent.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalid(parsed.error));
    const ct = await prisma.learningContent.findUnique({ where: { id: contentId } });
    if (!ct || ct.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    const updated = await prisma.learningContent.update({ where: { id: contentId }, data: parsed.data });
    return { id: updated.id, title: updated.title, order: updated.order };
  });

  app.delete("/content/:contentId", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const { contentId } = req.params as { contentId: string };
    const ct = await prisma.learningContent.findUnique({ where: { id: contentId } });
    if (!ct || ct.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    await prisma.learningContent.delete({ where: { id: contentId } });
    return { ok: true };
  });

  /* ── Question management (admin) ───────────────────────────────────────── */
  app.post("/courses/:id/questions", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = AddQuestion.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalid(parsed.error));
    if (parsed.data.correctIndex >= parsed.data.options.length) {
      return reply.code(400).send({ error: "correctIndex is out of range for the provided options." });
    }
    const course = await prisma.course.findUnique({ where: { id } });
    if (!course || course.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    const q = await prisma.question.create({
      data: { tenantId: req.user.tenantId, courseId: id, ...parsed.data },
    });
    return reply.code(201).send({ id: q.id });
  });

  /**
   * Amend a question.
   *
   * Only delete existed before, so fixing a typo meant deleting the question and
   * retyping it — which also lost its position in the paper and, worse, silently
   * changed what every past attempt was scored against.
   *
   * Editing a question on a course people have already sat does not rescore
   * their attempts. That is deliberate: a stored attempt is a record of what
   * happened, and retroactively moving somebody from pass to fail on an edit is
   * not a decision this endpoint should make. The response says how many
   * attempts exist so the UI can warn before saving.
   */
  app.patch("/questions/:questionId", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const { questionId } = req.params as { questionId: string };
    const parsed = UpdateQuestion.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalid(parsed.error));

    const q = await prisma.question.findUnique({ where: { id: questionId } });
    if (!q || q.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    // `correctIndex` is validated against whichever option list ends up stored,
    // not the one that happens to be in the request — shrinking the options
    // while leaving the index alone would otherwise mark an answer that no
    // longer exists, and every future attempt would be unpassable.
    const options = parsed.data.options ?? (q.options as string[]);
    const correctIndex = parsed.data.correctIndex ?? q.correctIndex;
    if (correctIndex >= options.length) {
      return reply.code(400).send({
        error: `The correct answer must be one of the ${options.length} options.`,
      });
    }

    const updated = await prisma.question.update({
      where: { id: questionId },
      data: { ...parsed.data, options, correctIndex },
    });
    const attemptCount = await prisma.quizAttempt.count({
      where: { courseId: q.courseId, status: { in: ["passed", "failed"] } },
    });
    await enqueueAudit({
      tenantId: req.user.tenantId, userId: req.user.sub,
      action: "update", entityType: "Question", entityId: questionId,
    });

    return {
      id: updated.id,
      text: updated.text,
      options: updated.options,
      correctIndex: updated.correctIndex,
      order: updated.order,
      /// Past sittings are not rescored — see the route comment.
      existingAttempts: attemptCount,
    };
  });

  app.delete("/questions/:questionId", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const { questionId } = req.params as { questionId: string };
    const q = await prisma.question.findUnique({ where: { id: questionId } });
    if (!q || q.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });
    await prisma.question.delete({ where: { id: questionId } });
    return { ok: true };
  });

  /* ── Take the assessment (any authenticated learner) ───────────────────── */
  app.post("/courses/:id/submit", { preHandler: app.requirePermission("elearning", "read") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const parsed = SubmitAttempt.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalid(parsed.error));

    const course = await prisma.course.findUnique({
      where: { id },
      include: { questions: true, contents: { select: { id: true } } },
    });
    if (!course || course.tenantId !== tenantId || !course.isPublished) return reply.code(404).send({ error: "Not found" });
    if (course.questions.length === 0) return reply.code(400).send({ error: "This course has no assessment." });

    // The same three gates the detail route reports, enforced here. A client
    // that hides the button is a courtesy; this is the rule.
    const sat = await prisma.quizAttempt.count({
      where: { tenantId, courseId: id, userId: sub, status: { in: ["passed", "failed"] } },
    });
    if (course.maxAttempts != null && sat >= course.maxAttempts) {
      return reply.code(422).send({
        error: "attempts_exhausted",
        message: "You have used all your attempts for this course.",
      });
    }
    if (course.requireContent && course.contents.length > 0) {
      const viewed = await prisma.learningProgress.count({
        where: { tenantId, userId: sub, courseId: id, contentId: { in: course.contents.map((c) => c.id) } },
      });
      if (viewed < course.contents.length) {
        return reply.code(422).send({
          error: "content_incomplete",
          message: "Open every piece of material before taking the assessment.",
        });
      }
    }

    let correct = 0;
    for (const q of course.questions) {
      if (parsed.data.answers[q.id] === q.correctIndex) correct++;
    }
    const score = Math.round((correct / course.questions.length) * 100);
    const passed = score >= course.passScore;

    const attempt = await prisma.quizAttempt.create({
      data: {
        tenantId,
        courseId: id,
        userId: sub,
        answers: parsed.data.answers,
        score,
        status: passed ? "passed" : "failed",
        submittedAt: new Date(),
      },
    });

    return {
      attemptId: attempt.id,
      score,
      passScore: course.passScore,
      passed,
      correct,
      total: course.questions.length,
      attemptsLeft: course.maxAttempts == null
        ? null
        : Math.max(0, course.maxAttempts - (sat + 1)),
    };
  });

  /* ── Review one attempt (the learner's own, or any as admin) ───────────── */
  //
  // Failing used to tell a learner *that* they failed and nothing else: the
  // chosen answers were stored on the attempt and never returned, so there was
  // no way to see what to study. For a training module that is most of the
  // point.
  app.get("/attempts/:attemptId", { preHandler: app.requirePermission("elearning", "read") }, async (req, reply) => {
    const { attemptId } = req.params as { attemptId: string };
    const { tenantId, sub } = req.user;
    const isAdmin = accessAtLeast(await permissionForUser(req.user, "elearning"), "write");

    const attempt = await prisma.quizAttempt.findUnique({ where: { id: attemptId } });
    if (!attempt || attempt.tenantId !== tenantId) return reply.code(404).send({ error: "Not found" });
    // A learner sees only their own; nobody sees an unsubmitted one, which
    // would amount to handing out the answer key mid-assessment.
    if (!isAdmin && attempt.userId !== sub) return reply.code(404).send({ error: "Not found" });
    if (attempt.status === "in_progress") {
      return reply.code(409).send({ error: "not_submitted", message: "This attempt has not been submitted yet." });
    }

    const course = await prisma.course.findUnique({
      where: { id: attempt.courseId },
      include: { questions: { orderBy: { order: "asc" } } },
    });
    if (!course) return reply.code(404).send({ error: "Not found" });

    const given = (attempt.answers ?? {}) as Record<string, number>;
    return {
      attemptId: attempt.id,
      courseId: course.id,
      courseTitle: course.title,
      score: attempt.score,
      passScore: course.passScore,
      status: attempt.status,
      submittedAt: attempt.submittedAt,
      questions: course.questions.map((q) => {
        const chosen = given[q.id];
        return {
          id: q.id,
          text: q.text,
          options: q.options,
          order: q.order,
          correctIndex: q.correctIndex,
          chosenIndex: chosen ?? null,
          correct: chosen === q.correctIndex,
        };
      }),
    };
  });

  /* ── Course progress (the learner's own) ───────────────────────────────── */
  app.get("/courses/:id/progress", { preHandler: app.requirePermission("elearning", "read") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const course = await prisma.course.findUnique({ where: { id }, select: { id: true, tenantId: true } });
    if (!course || course.tenantId !== tenantId) return reply.code(404).send({ error: "Not found" });

    const rows = await prisma.learningProgress.findMany({ where: { tenantId, userId: sub, courseId: id } });
    return {
      items: rows.map((r) => ({
        contentId: r.contentId,
        position: r.position,
        completed: r.completed,
        firstViewedAt: r.firstViewedAt,
        updatedAt: r.updatedAt,
      })),
    };
  });

  /**
   * Record that a learner opened a piece of material, and how far in they got.
   *
   * Upsert on `(userId, contentId)`: opening the same PDF twice is not two
   * events. `completed` only ever moves to true — re-opening a finished video
   * at the start must not un-finish it.
   */
  app.put("/courses/:id/progress", { preHandler: app.requirePermission("elearning", "read") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const parsed = SaveProgress.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(invalid(parsed.error));
    const { contentId, position, completed } = parsed.data;

    const content = await prisma.learningContent.findUnique({
      where: { id: contentId },
      include: { course: { select: { id: true, tenantId: true, isPublished: true } } },
    });
    // The content must belong to this tenant *and* to the course in the path —
    // otherwise progress could be recorded against another course's material.
    if (!content || content.tenantId !== tenantId || content.courseId !== id) {
      return reply.code(404).send({ error: "Not found" });
    }
    const canAuthor = accessAtLeast(
      await permissionForUser(req.user, "elearning"),
      "write",
    );
    if (!content.course.isPublished && !canAuthor) {
      return reply.code(404).send({ error: "Not found" });
    }

    const row = await prisma.learningProgress.upsert({
      where: { userId_contentId: { userId: sub, contentId } },
      create: { tenantId, userId: sub, courseId: id, contentId, position, completed },
      update: {
        position,
        // Latches. A learner scrubbing back to the start has still watched it.
        ...(completed ? { completed: true } : {}),
      },
    });

    return {
      contentId: row.contentId,
      position: row.position,
      completed: row.completed,
      updatedAt: row.updatedAt,
    };
  });

  /* ── Assessment results overview (admin) ───────────────────────────────── */
  app.get("/courses/:id/results", { preHandler: app.requirePermission("elearning", "write") }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const course = await prisma.course.findUnique({ where: { id } });
    if (!course || course.tenantId !== req.user.tenantId) return reply.code(404).send({ error: "Not found" });

    const attempts = await prisma.quizAttempt.findMany({
      where: { tenantId: req.user.tenantId, courseId: id, status: { in: ["passed", "failed"] } },
      orderBy: { submittedAt: "desc" },
    });
    const userIds = [...new Set(attempts.map((a) => a.userId))];
    const [users, progress, contentCount] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
      prisma.learningProgress.findMany({
        where: { tenantId: req.user.tenantId, courseId: id },
        select: { userId: true, contentId: true },
      }),
      prisma.learningContent.count({ where: { courseId: id } }),
    ]);
    const nameOf = (uid: string) => users.find((u) => u.id === uid)?.name ?? "—";

    // One row per learner, not one per attempt. This returned every sitting, so
    // a rep who tried five times appeared five times and "how many passed?"
    // could not be read off the table at all.
    const items = userIds.map((uid) => {
      const mine = attempts.filter((a) => a.userId === uid);
      const standing = standingFrom(mine);
      const best = mine.reduce((a, b) => (b.score > a.score ? b : a));
      return {
        // The best attempt's id, so the row links straight to that review.
        id: standing.bestAttemptId ?? best.id,
        userId: uid,
        userName: nameOf(uid),
        score: standing.myScore,
        status: standing.myStatus,
        attemptCount: standing.attemptCount,
        submittedAt: standing.lastAttemptAt,
        // How much of the material they actually opened — the question the
        // score alone cannot answer.
        viewedCount: progress.filter((p) => p.userId === uid).length,
      };
    }).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

    const passed = items.filter((i) => i.status === "passed").length;
    return {
      passScore: course.passScore,
      contentCount,
      summary: {
        learners: items.length,
        passed,
        failed: items.length - passed,
        averageScore: items.length === 0
          ? 0
          : Math.round(items.reduce((sum, i) => sum + (i.score ?? 0), 0) / items.length),
      },
      items,
    };
  });
};
