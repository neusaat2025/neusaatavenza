import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ add: vi.fn(), createMany: vi.fn() }));
vi.mock("bullmq", () => ({ Queue: class { add = m.add; } }));
vi.mock("ioredis", () => ({ default: class { on() {} } }));
vi.mock("../db.js", () => ({ prisma: { auditLog: { createMany: m.createMany } } }));

const { addJob, QueueUnavailableError } = await import("./queue-add.js");
const never = () => new Promise<never>(() => {});
const record = { tenantId: "t1", action: "create", entityType: "order", entityId: "o1" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

describe("addJob", () => {
  it("returns the job and leaves no timer behind", async () => {
    expect(await addJob({ add: async () => ({ id: "j1" }) }, "x", {})).toEqual({ id: "j1" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up when Redis never answers, instead of hanging", async () => {
    const result = expect(addJob({ add: never }, "x", {}, undefined, 500)).rejects.toBeInstanceOf(QueueUnavailableError);
    await vi.advanceTimersByTimeAsync(500);
    await result;
  });

  it("hides the internal Redis error from the caller", async () => {
    const queue = { add: async () => { throw new Error("connect ECONNREFUSED 10.0.0.5:6379"); } };
    await expect(addJob(queue, "x", {})).rejects.toMatchObject({ statusCode: 503, code: "QUEUE_UNAVAILABLE" });
    await expect(addJob(queue, "x", {})).rejects.not.toThrow(/10\.0\.0\.5/);
  });
});

describe("enqueueAudit", () => {
  // A fresh module each time, so one test's cooldown cannot affect the next.
  const load = async () => {
    vi.resetModules();
    return (await import("../queues.js")).enqueueAudit;
  };

  it("queues the record with its id when Redis works", async () => {
    const enqueueAudit = await load();
    m.add.mockResolvedValue({ id: "j" });
    await enqueueAudit(record);
    expect(m.add.mock.calls[0]![1]).toMatchObject({ ...record, id: expect.any(String) });
    expect(m.createMany).not.toHaveBeenCalled();
  });

  it("falls back to the database when the queue never answers, using the same id", async () => {
    const enqueueAudit = await load();
    m.add.mockImplementation(never);
    const done = enqueueAudit(record);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    const written = m.createMany.mock.calls[0]![0];
    expect(written.skipDuplicates).toBe(true);
    expect(written.data[0].id).toBe(m.add.mock.calls[0]![1].id);
  });

  it("skips the queue during the cooldown, then tries it again", async () => {
    const enqueueAudit = await load();
    m.add.mockRejectedValueOnce(new Error("down")).mockResolvedValue({ id: "j" });
    await enqueueAudit(record);
    await enqueueAudit(record);
    expect(m.add).toHaveBeenCalledTimes(1);
    expect(m.createMany).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(15_000);
    await enqueueAudit(record);
    expect(m.add).toHaveBeenCalledTimes(2);
    expect(m.createMany).toHaveBeenCalledTimes(2);
  });

  it("never throws, even when the database is down too", async () => {
    const enqueueAudit = await load();
    m.add.mockRejectedValue(new Error("redis down"));
    m.createMany.mockRejectedValue(new Error("db down"));
    await expect(enqueueAudit(record)).resolves.toBeUndefined();
  });
});
