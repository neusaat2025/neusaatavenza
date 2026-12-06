/**
 * E-learning: scoring, attempts, progress and access.
 *
 * This module had **no tests at all** — the only significant route file in the
 * codebase without any. Everything pinned here is either a rule that decides
 * whether someone passed a compliance assessment, or a boundary that decides
 * who can read another tenant's training material. Both are worth a test.
 *
 * Several of these fail against the previous implementation, by design:
 *   - `myStatus` read the *latest* attempt, so passing and then retaking and
 *     failing erased the pass from every screen.
 *   - `/results` returned one row per attempt, so a learner who sat it five
 *     times appeared five times and "how many passed?" was unanswerable.
 *   - There was no attempt cap, no content gate, and no way for a learner to
 *     review which answers were wrong.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, storageMock, pushMock, permissionMock } = vi.hoisted(() => ({
  prismaMock: {
    course: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    quizAttempt: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), count: vi.fn() },
    learningProgress: { findMany: vi.fn(), upsert: vi.fn(), count: vi.fn() },
    learningContent: { findUnique: vi.fn(), count: vi.fn(), create: vi.fn() },
    question: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn(), count: vi.fn() },
    alert: { createMany: vi.fn() },
    user: { findMany: vi.fn() },
  },
  storageMock: { uploadFile: vi.fn(), getObjectStream: vi.fn(), storageKeys: { learningContent: () => "k" } },
  pushMock: { sendPushToUsers: vi.fn(), sendPushToUser: vi.fn() },
  permissionMock: vi.fn(),
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), redis: {} }));
vi.mock("../lib/storage.js", () => storageMock);
vi.mock("../services/push.service.js", () => pushMock);
vi.mock("./rbac.js", () => ({
  permissionForUser: permissionMock,
  accessAtLeast: (granted: string, required: string) =>
    ["none", "read", "write", "full"].indexOf(granted) >=
    ["none", "read", "write", "full"].indexOf(required),
}));

const { elearningRoutes } = await import("./elearning.js");

let caller = { tenantId: "t1", sub: "u1", role: "mr" as string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (roles: string[]) => async (req: any, reply: any) => {
    if (!roles.includes(caller.role)) return reply.code(403).send({ error: "Forbidden" });
    req.user = caller;
  });
  app.decorate("requirePermission", (_module: string, required = "write") =>
    async (req: any, reply: any) => {
      req.user = caller;
      const granted = await permissionMock(caller, "elearning");
      const levels = ["none", "read", "write", "full"];
      if (levels.indexOf(granted) < levels.indexOf(required)) {
        return reply.code(403).send({ error: "Forbidden" });
      }
    });
  // Only `verify` is exercised here — the ticket path calls it. The rest of
  // the JWT surface is never reached, so it is not worth standing up.
  app.decorate("jwt", { verify: vi.fn() } as never);
  app.decorateReply("jwtSign", async () => "signed-token");
  app.decorateRequest("jwtVerify", async function (this: any) { this.user = caller; });
  await app.register(elearningRoutes, { prefix: "/elearning" });
  return app;
}

const QUESTIONS = [
  { id: "q1", text: "One?", options: ["a", "b"], correctIndex: 0, order: 0 },
  { id: "q2", text: "Two?", options: ["a", "b"], correctIndex: 1, order: 1 },
  { id: "q3", text: "Three?", options: ["a", "b"], correctIndex: 0, order: 2 },
  { id: "q4", text: "Four?", options: ["a", "b"], correctIndex: 1, order: 3 },
];

const course = (over: Record<string, unknown> = {}) => ({
  id: "c1", tenantId: "t1", title: "Compliance", description: null,
  period: "monthly", periodLabel: "2026-08", passScore: 60, audience: "all",
  isPublished: true, maxAttempts: null, requireContent: false,
  audiences: ["all"],
  createdAt: new Date("2026-08-01"), updatedAt: new Date("2026-08-01"), createdBy: "admin",
  questions: QUESTIONS, contents: [{ id: "ct1" }, { id: "ct2" }],
  ...over,
});

const attempt = (over: Record<string, unknown> = {}) => ({
  id: "a1", tenantId: "t1", courseId: "c1", userId: "u1",
  answers: {}, score: 50, status: "failed",
  startedAt: new Date("2026-08-10"), submittedAt: new Date("2026-08-10"),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  caller = { tenantId: "t1", sub: "u1", role: "mr" };
  // Preserve the suite's historical defaults (admin/manager author, MR
  // learner). Individual permission-boundary tests override this to prove the
  // RBAC grant, rather than the role name, now controls the behaviour.
  permissionMock.mockImplementation(async (user: { role: string }) =>
    ["admin", "super_admin", "manager"].includes(user.role)
      ? "write"
      : "read");
  prismaMock.course.findUnique.mockResolvedValue(course());
  prismaMock.course.findMany.mockResolvedValue([{ ...course(), _count: { contents: 2, questions: 4 } }]);
  prismaMock.quizAttempt.findMany.mockResolvedValue([]);
  prismaMock.quizAttempt.count.mockResolvedValue(0);
  prismaMock.quizAttempt.create.mockImplementation(({ data }: any) => Promise.resolve({ ...data, id: "new-attempt" }));
  prismaMock.learningProgress.findMany.mockResolvedValue([]);
  prismaMock.learningProgress.count.mockResolvedValue(0);
  prismaMock.learningContent.count.mockResolvedValue(2);
  prismaMock.user.findMany.mockResolvedValue([{ id: "u1", name: "Test Rep" }]);
  prismaMock.course.update.mockImplementation(({ data }: any) =>
    Promise.resolve({ ...course(), ...data }));
  prismaMock.course.create.mockImplementation(({ data }: any) =>
    Promise.resolve({ ...course(), ...data, id: "created-course" }));
  prismaMock.question.findUnique.mockResolvedValue({
    id: "q1", tenantId: "t1", courseId: "c1",
    text: "One?", options: ["a", "b"], correctIndex: 0, order: 0,
  });
  prismaMock.question.update.mockImplementation(({ data }: any) =>
    Promise.resolve({ id: "q1", order: 0, ...data }));
  prismaMock.question.count.mockResolvedValue(0);
  prismaMock.alert.createMany.mockResolvedValue({ count: 1 });
  pushMock.sendPushToUsers.mockResolvedValue({ sent: 1, failed: 0 });
});

const submit = async (answers: Record<string, number>) => {
  const app = await buildApp();
  return app.inject({ method: "POST", url: "/elearning/courses/c1/submit", payload: { answers } });
};

const detail = async () => {
  const app = await buildApp();
  return (await app.inject({ method: "GET", url: "/elearning/courses/c1" })).json();
};

describe("permission split between learning and authoring", () => {
  it("treats a read-only manager as a learner who can take and submit the exam", async () => {
    caller = { tenantId: "t1", sub: "manager-learner", role: "manager" };
    permissionMock.mockResolvedValue("read");

    const courseDetail = await detail();
    expect(courseDetail.canTakeQuiz).toBe(true);
    expect(courseDetail.questions[0]).not.toHaveProperty("correctIndex");

    const result = await submit({ q1: 0, q2: 1, q3: 0, q4: 1 });
    expect(result.statusCode).toBe(200);
  });

  it("does not let read access create or modify training content", async () => {
    caller = { tenantId: "t1", sub: "manager-learner", role: "manager" };
    permissionMock.mockResolvedValue("read");
    const app = await buildApp();

    const result = await app.inject({
      method: "POST",
      url: "/elearning/courses",
      payload: {
        title: "Product training",
        period: "monthly",
        periodLabel: "2026-10",
        passScore: 60,
        audiences: ["all"],
      },
    });

    expect(result.statusCode).toBe(403);
    expect(prismaMock.course.create).not.toHaveBeenCalled();
  });

  it("uses write access for course authoring even when the role is not an admin role", async () => {
    caller = { tenantId: "t1", sub: "trainer", role: "mr" };
    permissionMock.mockResolvedValue("write");
    const app = await buildApp();

    const result = await app.inject({
      method: "POST",
      url: "/elearning/courses",
      payload: {
        title: "Product training",
        period: "monthly",
        periodLabel: "2026-10",
        passScore: 60,
        audiences: ["mr"],
      },
    });

    expect(result.statusCode).toBe(201);
    expect(result.json()).toEqual({ id: "created-course" });
  });
});

describe("scoring", () => {
  it("scores a perfect paper at 100 and passes it", async () => {
    const body = (await submit({ q1: 0, q2: 1, q3: 0, q4: 1 })).json();
    expect(body).toMatchObject({ score: 100, correct: 4, total: 4, passed: true });
  });

  it("scores nothing right at 0 and fails it", async () => {
    const body = (await submit({ q1: 1, q2: 0, q3: 1, q4: 0 })).json();
    expect(body).toMatchObject({ score: 0, correct: 0, passed: false });
  });

  it("rounds a partial score to a whole percentage", async () => {
    // 3 of 4 is 75, not 75.0 or 0.75 — the column is an Int.
    const body = (await submit({ q1: 0, q2: 1, q3: 0, q4: 0 })).json();
    expect(body.score).toBe(75);
    expect(Number.isInteger(body.score)).toBe(true);
  });

  it("treats the pass mark as inclusive", async () => {
    // Exactly 50 against a pass mark of 50 is a pass: `score >= passScore`.
    prismaMock.course.findUnique.mockResolvedValue(course({ passScore: 50 }));
    const body = (await submit({ q1: 0, q2: 1, q3: 1, q4: 0 })).json();
    expect(body).toMatchObject({ score: 50, passed: true });
  });

  it("a missing answer is wrong, not a crash", async () => {
    const body = (await submit({ q1: 0 })).json();
    expect(body).toMatchObject({ correct: 1, score: 25, passed: false });
  });

  it("refuses a course with no assessment", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ questions: [] }));
    expect((await submit({})).statusCode).toBe(400);
  });

  it("refuses an unpublished course", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ isPublished: false }));
    expect((await submit({ q1: 0 })).statusCode).toBe(404);
  });

  it("refuses another tenant's course", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ tenantId: "other" }));
    expect((await submit({ q1: 0 })).statusCode).toBe(404);
  });
});

describe("a pass, once earned, stands", () => {
  it("reports passed even when a later retake failed", async () => {
    // The defect this replaces: `myStatus` read the most recent attempt, so
    // retaking a passed course and doing worse erased the pass everywhere.
    prismaMock.quizAttempt.findMany.mockResolvedValue([
      attempt({ id: "a2", score: 40, status: "failed", submittedAt: new Date("2026-08-12") }),
      attempt({ id: "a1", score: 90, status: "passed", submittedAt: new Date("2026-08-10") }),
    ]);
    const body = await detail();
    expect(body.myStatus).toBe("passed");
    expect(body.myScore).toBe(90);
  });

  it("reports the best score, not the latest", async () => {
    prismaMock.quizAttempt.findMany.mockResolvedValue([
      attempt({ id: "a2", score: 20, status: "failed" }),
      attempt({ id: "a1", score: 55, status: "failed" }),
    ]);
    const body = await detail();
    expect(body.myScore).toBe(55);
    expect(body.myStatus).toBe("failed");
  });

  it("counts sittings, ignoring an abandoned one", async () => {
    prismaMock.quizAttempt.findMany.mockResolvedValue([
      attempt({ id: "a3", status: "in_progress", submittedAt: null }),
      attempt({ id: "a2", score: 40, status: "failed" }),
      attempt({ id: "a1", score: 30, status: "failed" }),
    ]);
    const body = await detail();
    expect(body.attemptCount).toBe(2);
    expect(body.myAttempts).toHaveLength(2);
  });

  it("says not_started when nothing has been submitted", async () => {
    const body = await detail();
    expect(body.myStatus).toBe("not_started");
    expect(body.myScore).toBeNull();
  });
});

describe("attempt limits", () => {
  it("is unlimited when no cap is set", async () => {
    prismaMock.quizAttempt.count.mockResolvedValue(99);
    expect((await submit({ q1: 0 })).statusCode).toBe(200);
  });

  it("refuses a sitting past the cap", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ maxAttempts: 3 }));
    prismaMock.quizAttempt.count.mockResolvedValue(3);
    const res = await submit({ q1: 0 });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("attempts_exhausted");
  });

  it("allows the last permitted sitting", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ maxAttempts: 3 }));
    prismaMock.quizAttempt.count.mockResolvedValue(2);
    const body = (await submit({ q1: 0, q2: 1, q3: 0, q4: 1 })).json();
    expect(body.attemptsLeft).toBe(0);
  });

  it("reports how many are left on the detail", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ maxAttempts: 3 }));
    prismaMock.quizAttempt.findMany.mockResolvedValue([attempt(), attempt({ id: "a2" })]);
    expect((await detail()).attemptsLeft).toBe(1);
  });
});

describe("the content gate", () => {
  it("is open when the course does not require it", async () => {
    expect((await detail()).canTakeQuiz).toBe(true);
  });

  it("closes the quiz until every material is opened", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ requireContent: true }));
    prismaMock.learningProgress.findMany.mockResolvedValue([
      { contentId: "ct1", completed: true, position: 0, courseId: "c1" },
    ]);
    const body = await detail();
    expect(body.canTakeQuiz).toBe(false);
    expect(body.quizBlockedReason).toMatch(/every piece of material/i);
  });

  it("opens once all of them are", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ requireContent: true }));
    prismaMock.learningProgress.findMany.mockResolvedValue([
      { contentId: "ct1", completed: true, position: 0, courseId: "c1" },
      { contentId: "ct2", completed: true, position: 0, courseId: "c1" },
    ]);
    expect((await detail()).canTakeQuiz).toBe(true);
  });

  it("is enforced on submit, not only in the UI", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ requireContent: true }));
    prismaMock.learningProgress.count.mockResolvedValue(1); // one of two
    const res = await submit({ q1: 0 });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("content_incomplete");
  });
});

describe("progress", () => {
  const save = async (payload: Record<string, unknown>) => {
    const app = await buildApp();
    return app.inject({ method: "PUT", url: "/elearning/courses/c1/progress", payload });
  };

  beforeEach(() => {
    prismaMock.learningContent.findUnique.mockResolvedValue({
      id: "ct1", tenantId: "t1", courseId: "c1",
      course: { id: "c1", tenantId: "t1", isPublished: true },
    });
    prismaMock.learningProgress.upsert.mockImplementation(({ create, update }: any) =>
      Promise.resolve({ ...create, ...update, updatedAt: new Date() }));
  });

  it("upserts on the learner and the material, so re-opening is not a second event", async () => {
    await save({ contentId: "ct1", position: 42 });
    expect(prismaMock.learningProgress.upsert.mock.calls[0]![0].where)
      .toEqual({ userId_contentId: { userId: "u1", contentId: "ct1" } });
  });

  it("completion latches — scrubbing back does not un-finish a video", async () => {
    await save({ contentId: "ct1", position: 0, completed: false });
    expect(prismaMock.learningProgress.upsert.mock.calls[0]![0].update).not.toHaveProperty("completed");

    await save({ contentId: "ct1", position: 900, completed: true });
    expect(prismaMock.learningProgress.upsert.mock.calls[1]![0].update.completed).toBe(true);
  });

  it("refuses material belonging to a different course", async () => {
    prismaMock.learningContent.findUnique.mockResolvedValue({
      id: "ct9", tenantId: "t1", courseId: "other-course",
      course: { id: "other-course", tenantId: "t1", isPublished: true },
    });
    expect((await save({ contentId: "ct9" })).statusCode).toBe(404);
  });

  it("refuses another tenant's material", async () => {
    prismaMock.learningContent.findUnique.mockResolvedValue({
      id: "ct1", tenantId: "other", courseId: "c1",
      course: { id: "c1", tenantId: "other", isPublished: true },
    });
    expect((await save({ contentId: "ct1" })).statusCode).toBe(404);
  });

  it("surfaces per-content progress on the course detail", async () => {
    prismaMock.learningProgress.findMany.mockResolvedValue([
      { contentId: "ct1", completed: true, position: 130, courseId: "c1" },
    ]);
    prismaMock.course.findUnique.mockResolvedValue(course({
      contents: [
        { id: "ct1", title: "Deck", type: "pdf", order: 0 },
        { id: "ct2", title: "Video", type: "video", order: 1 },
      ],
    }));
    const body = await detail();
    expect(body.contents[0]).toMatchObject({ viewed: true, completed: true, position: 130 });
    expect(body.contents[1]).toMatchObject({ viewed: false, completed: false, position: 0 });
  });
});

describe("reviewing an attempt", () => {
  const review = async (id = "a1") => {
    const app = await buildApp();
    return app.inject({ method: "GET", url: `/elearning/attempts/${id}` });
  };

  beforeEach(() => {
    prismaMock.quizAttempt.findUnique.mockResolvedValue(
      attempt({ answers: { q1: 0, q2: 0, q3: 0, q4: 1 }, score: 75, status: "passed" }));
  });

  it("says which answer was chosen and which was right", async () => {
    const body = (await review()).json();
    expect(body.questions[0]).toMatchObject({ chosenIndex: 0, correctIndex: 0, correct: true });
    expect(body.questions[1]).toMatchObject({ chosenIndex: 0, correctIndex: 1, correct: false });
  });

  it("reports an unanswered question as chosen-nothing rather than wrong-index", async () => {
    prismaMock.quizAttempt.findUnique.mockResolvedValue(attempt({ answers: { q1: 0 } }));
    const body = (await review()).json();
    expect(body.questions[1].chosenIndex).toBeNull();
    expect(body.questions[1].correct).toBe(false);
  });

  it("refuses somebody else's attempt", async () => {
    prismaMock.quizAttempt.findUnique.mockResolvedValue(attempt({ userId: "someone-else" }));
    expect((await review()).statusCode).toBe(404);
  });

  it("lets an admin read any attempt in their tenant", async () => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    prismaMock.quizAttempt.findUnique.mockResolvedValue(attempt({ userId: "someone-else" }));
    expect((await review()).statusCode).toBe(200);
  });

  it("refuses another tenant's attempt, even for an admin", async () => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    prismaMock.quizAttempt.findUnique.mockResolvedValue(attempt({ tenantId: "other" }));
    expect((await review()).statusCode).toBe(404);
  });

  it("refuses an unsubmitted attempt — that would be the answer key mid-exam", async () => {
    prismaMock.quizAttempt.findUnique.mockResolvedValue(attempt({ status: "in_progress", submittedAt: null }));
    expect((await review()).statusCode).toBe(409);
  });
});

describe("the results table", () => {
  const results = async () => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    const app = await buildApp();
    return (await app.inject({ method: "GET", url: "/elearning/courses/c1/results" })).json();
  };

  it("shows one row per learner, not one per sitting", async () => {
    // Five sittings by one rep used to be five rows, which made "how many
    // passed?" unreadable off the table.
    prismaMock.quizAttempt.findMany.mockResolvedValue([
      attempt({ id: "a3", score: 80, status: "passed" }),
      attempt({ id: "a2", score: 40, status: "failed" }),
      attempt({ id: "a1", score: 20, status: "failed" }),
    ]);
    const body = await results();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ score: 80, status: "passed", attemptCount: 3 });
  });

  it("summarises pass, fail and average across learners", async () => {
    prismaMock.quizAttempt.findMany.mockResolvedValue([
      attempt({ id: "a1", userId: "u1", score: 80, status: "passed" }),
      attempt({ id: "a2", userId: "u2", score: 40, status: "failed" }),
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: "u1", name: "Rep One" }, { id: "u2", name: "Rep Two" },
    ]);
    const body = await results();
    expect(body.summary).toMatchObject({ learners: 2, passed: 1, failed: 1, averageScore: 60 });
  });

  it("carries how much material each learner opened", async () => {
    prismaMock.quizAttempt.findMany.mockResolvedValue([attempt({ score: 80, status: "passed" })]);
    prismaMock.learningProgress.findMany.mockResolvedValue([
      { userId: "u1", contentId: "ct1" }, { userId: "u1", contentId: "ct2" },
    ]);
    const body = await results();
    expect(body.items[0].viewedCount).toBe(2);
    expect(body.contentCount).toBe(2);
  });

  it("is closed to a rep", async () => {
    caller = { tenantId: "t1", sub: "u1", role: "mr" };
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/elearning/courses/c1/results" });
    expect(res.statusCode).toBe(403);
  });
});

describe("what a rep may see of a course", () => {
  it("never receives the correct answers on the detail", async () => {
    // The single worst leak available here: the answer key, to the person
    // about to sit the assessment.
    const body = await detail();
    for (const q of body.questions) expect(q).not.toHaveProperty("correctIndex");
  });

  it("but an admin does, to edit them", async () => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    const body = await detail();
    expect(body.questions[0]).toHaveProperty("correctIndex");
  });

  it("cannot open an unpublished course", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ isPublished: false }));
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/elearning/courses/c1" })).statusCode).toBe(404);
  });

  it("cannot open another tenant's course", async () => {
    prismaMock.course.findUnique.mockResolvedValue(course({ tenantId: "other" }));
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/elearning/courses/c1" })).statusCode).toBe(404);
  });
});

describe("serving a content file", () => {
  beforeEach(() => {
    prismaMock.learningContent.findUnique.mockResolvedValue({
      id: "ct1", tenantId: "t1", title: "Deck", s3Key: "k",
      course: { isPublished: true },
    });
  });

  it("mints a ticket scoped to one piece of material", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/elearning/content/ct1/file-token" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ token: "signed-token", expiresInSeconds: 300 });
  });

  it("will not mint one for another tenant's material", async () => {
    prismaMock.learningContent.findUnique.mockResolvedValue({
      id: "ct1", tenantId: "other", course: { isPublished: true },
    });
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/elearning/content/ct1/file-token" })).statusCode).toBe(404);
  });

  it("advertises range support, so a player knows it can seek", async () => {
    const { Readable } = await import("node:stream");
    storageMock.getObjectStream.mockResolvedValue({
      body: Readable.from([Buffer.from("data")]), contentType: "video/mp4",
      contentLength: 4, totalLength: 4,
    });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/elearning/content/ct1/file" });
    expect(res.headers["accept-ranges"]).toBe("bytes");
  });

  it("answers a ranged request with 206 and passes the range to storage", async () => {
    // Without this a player had to fetch the whole file before the first frame
    // and could never seek — which is what made a 100 MB video unusable.
    const { Readable } = await import("node:stream");
    storageMock.getObjectStream.mockResolvedValue({
      body: Readable.from([Buffer.from("da")]), contentType: "video/mp4",
      contentLength: 2, contentRange: "bytes 0-1/4", totalLength: 4,
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET", url: "/elearning/content/ct1/file", headers: { range: "bytes=0-1" },
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 0-1/4");
    expect(storageMock.getObjectStream).toHaveBeenCalledWith("k", "bytes=0-1");
  });
});

describe("audience is a list, not one value", () => {
  const patch = async (payload: Record<string, unknown>) => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    const app = await buildApp();
    return app.inject({ method: "PATCH", url: "/elearning/courses/c1", payload });
  };

  it("stores the list and keeps the legacy scalar in sync", async () => {
    // The scalar is not dropped: an API still running the previous build reads
    // it, so a rolling deploy would break without it.
    await patch({ audiences: ["mr", "manager"] });
    const data = prismaMock.course.update.mock.calls[0]![0].data;
    expect(data.audiences).toEqual(["mr", "manager"]);
    expect(data.audience).toBe("mr");
  });

  it("collapses all against anything else", async () => {
    // A course for everybody *and* managers is a course for everybody; storing
    // both would let a filter match a manager twice.
    await patch({ audiences: ["all", "manager"] });
    expect(prismaMock.course.update.mock.calls[0]![0].data.audiences).toEqual(["all"]);
  });

  it("de-duplicates a repeated value", async () => {
    await patch({ audiences: ["mr", "mr"] });
    expect(prismaMock.course.update.mock.calls[0]![0].data.audiences).toEqual(["mr"]);
  });

  it("still accepts the legacy single value from an older client", async () => {
    await patch({ audience: "manager" });
    const data = prismaMock.course.update.mock.calls[0]![0].data;
    expect(data.audiences).toEqual(["manager"]);
    expect(data.audience).toBe("manager");
  });

  it("leaves the audience alone when the patch does not mention it", async () => {
    // Otherwise toggling publish would silently widen a manager-only course to
    // everybody.
    prismaMock.question.count.mockResolvedValue(4);
    await patch({ isPublished: true });
    const data = prismaMock.course.update.mock.calls[0]![0].data;
    expect(data).not.toHaveProperty("audiences");
    expect(data).not.toHaveProperty("audience");
  });

  it("narrows the learner list by overlap, so a two-role course reaches both", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/elearning/courses" });
    const where = prismaMock.course.findMany.mock.calls[0]![0].where;
    expect(where.audiences).toEqual({ hasSome: ["all", "mr"] });
  });

  it("does not narrow the list for a manager, who authors rather than learns", async () => {
    // `manager` is in this module's ADMIN list, so they get the authoring view
    // and see every course including drafts. The audience filter gates reps.
    // Worth pinning: it is why `audiences` matters for *notification* targeting
    // even though it does not gate a manager's list.
    caller = { tenantId: "t1", sub: "m1", role: "manager" };
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/elearning/courses" });
    const where = prismaMock.course.findMany.mock.calls[0]![0].where;
    expect(where.audiences).toBeUndefined();
    expect(where.isPublished).toBeUndefined();
  });
});

describe("publishing announces the course", () => {
  const publish = async (over: Record<string, unknown> = {}) => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    prismaMock.course.findUnique.mockResolvedValue(course({ isPublished: false, ...over }));
    // The route refuses to publish a course with no questions.
    prismaMock.question.count.mockResolvedValue(4);
    prismaMock.course.update.mockResolvedValue(course({ isPublished: true, ...over }));
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/elearning/courses/c1", payload: { isPublished: true } });
    // The announcement is fired without being awaited, so let the microtask run.
    await new Promise((r) => setTimeout(r, 10));
    return res;
  };

  it("writes one addressed alert per recipient", async () => {
    // Addressed, not tenant-wide: a training list is personal, and an
    // unaddressed alert cannot be marked read by one person without hiding it
    // from everybody.
    prismaMock.user.findMany.mockResolvedValue([{ id: "u1" }, { id: "u2" }]);
    await publish();
    const rows = prismaMock.alert.createMany.mock.calls[0]![0].data;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ userId: "u1", type: "elearning.published", entityId: "c1" });
  });

  it("pushes to the same recipients", async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: "u1" }, { id: "u2" }]);
    await publish();
    expect(pushMock.sendPushToUsers).toHaveBeenCalledWith(
      ["u1", "u2"],
      expect.objectContaining({ tenantId: "t1", route: "/elearning", entityId: "c1" }),
    );
  });

  it("targets only the roles the course is for", async () => {
    // Publishing a manager-only module used to notify nobody; notifying
    // everybody would be worse.
    await publish({ audiences: ["manager"] });
    expect(prismaMock.user.findMany.mock.calls[0]![0].where.role).toEqual({ in: ["manager"] });
  });

  it("reaches every role when the course is for everybody", async () => {
    await publish({ audiences: ["all"] });
    expect(prismaMock.user.findMany.mock.calls[0]![0].where.role.in)
      .toEqual(expect.arrayContaining(["mr", "manager"]));
  });

  it("scopes recipients to the tenant that owns the course", async () => {
    await publish();
    expect(prismaMock.user.findMany.mock.calls[0]![0].where.tenantId).toBe("t1");
  });

  it("does not announce again when an already-published course is re-saved", async () => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    prismaMock.course.findUnique.mockResolvedValue(course({ isPublished: true }));
    prismaMock.question.count.mockResolvedValue(4);
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/elearning/courses/c1", payload: { isPublished: true, title: "Renamed" } });
    await new Promise((r) => setTimeout(r, 10));
    expect(prismaMock.alert.createMany).not.toHaveBeenCalled();
    expect(pushMock.sendPushToUsers).not.toHaveBeenCalled();
  });

  it("does not announce an unpublish", async () => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    prismaMock.course.findUnique.mockResolvedValue(course({ isPublished: true }));
    const app = await buildApp();
    await app.inject({ method: "PATCH", url: "/elearning/courses/c1", payload: { isPublished: false } });
    await new Promise((r) => setTimeout(r, 10));
    expect(pushMock.sendPushToUsers).not.toHaveBeenCalled();
  });

  it("returns the whole course, not just its id and flag", async () => {
    // The old two-field response forced a client to refetch to render what it
    // had just saved.
    const body = (await publish()).json();
    expect(body).toMatchObject({ id: "c1", title: "Compliance", isPublished: true, passScore: 60 });
    expect(body.audiences).toEqual(["all"]);
  });
});

describe("editing a question", () => {
  const edit = async (payload: Record<string, unknown>) => {
    caller = { tenantId: "t1", sub: "admin", role: "admin" };
    const app = await buildApp();
    return app.inject({ method: "PATCH", url: "/elearning/questions/q1", payload });
  };

  it("amends the text without touching the options", async () => {
    // Only delete existed before, so fixing a typo meant retyping the question
    // and losing its place in the paper.
    const res = await edit({ text: "Corrected?" });
    expect(res.statusCode).toBe(200);
    expect(prismaMock.question.update.mock.calls[0]![0].data.text).toBe("Corrected?");
  });

  it("keeps the stored options when only the text changes", async () => {
    await edit({ text: "Corrected?" });
    expect(prismaMock.question.update.mock.calls[0]![0].data.options).toEqual(["a", "b"]);
  });

  it("refuses a correct answer outside the option list", async () => {
    // Shrinking the options while leaving the index alone would mark an answer
    // that no longer exists — and every future attempt would be unpassable.
    const res = await edit({ options: ["a", "b"], correctIndex: 5 });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/must be one of the 2 options/i);
  });

  it("validates the index against the new options, not the stored ones", async () => {
    expect((await edit({ options: ["x", "y"], correctIndex: 1 })).statusCode).toBe(200);
    expect((await edit({ correctIndex: 2 })).statusCode).toBe(400);
  });

  it("reports how many attempts already exist, so the UI can warn", async () => {
    // Editing does not rescore past attempts — a stored attempt is a record of
    // what happened — so the author is told before they save.
    prismaMock.quizAttempt.count.mockResolvedValue(7);
    expect((await edit({ text: "Corrected?" })).json().existingAttempts).toBe(7);
  });

  it("refuses another tenant question", async () => {
    prismaMock.question.findUnique.mockResolvedValue({
      id: "q1", tenantId: "other", courseId: "c1", options: ["a", "b"], correctIndex: 0,
    });
    expect((await edit({ text: "x" })).statusCode).toBe(404);
  });

  it("is closed to a rep", async () => {
    caller = { tenantId: "t1", sub: "u1", role: "mr" };
    const app = await buildApp();
    const res = await app.inject({ method: "PATCH", url: "/elearning/questions/q1", payload: { text: "x" } });
    expect(res.statusCode).toBe(403);
  });
});
