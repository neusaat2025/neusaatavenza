// On the first server deploy the API logged "[redis] unreachable" although
// Redis answered: with the offline queue off, the ping went out before the
// connection had opened and failed at once. The client must connect first.
import { afterEach, expect, it, vi } from "vitest";

const calls: string[] = [];
const options: unknown[] = [];
vi.mock("ioredis", () => ({
  default: class {
    constructor(_url: string, opts: unknown) { options.push(opts); }
    async connect() { calls.push("connect"); }
    async ping() { calls.push("ping"); return "PONG"; }
    on() { return this; }
    disconnect() { calls.push("disconnect"); }
  },
}));

const { buildRateLimitRedis } = await import("./rate-limit.js");

afterEach(() => { calls.length = 0; options.length = 0; delete process.env.REDIS_URL; });

it("connects before the first command", async () => {
  process.env.REDIS_URL = "redis://redis:6379/0";
  const client = await buildRateLimitRedis();
  expect(client).toBeDefined();
  expect(calls).toEqual(["connect", "ping"]);
  expect(options[0]).toMatchObject({ lazyConnect: true });
});
