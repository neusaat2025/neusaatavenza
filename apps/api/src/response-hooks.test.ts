// A plain (req, reply) onResponse hook that never calls done() stalls every
// onResponse hook registered after it. That silently disabled the mobile sync
// ledger and the Neusaat Support change record (found 2026-12-07).
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("every onResponse hook in index.ts is async", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  const hooks = [...source.matchAll(/addHook\("onResponse",\s*([^\n]*)/g)].map((m) => m[1]!);
  expect(hooks.length).toBeGreaterThanOrEqual(3);
  for (const hook of hooks) expect(hook.trimStart().startsWith("async") || /^[A-Za-z_$][\w$]*\)/.test(hook.trim()), hook).toBe(true);
});

it("the response-body sync ledger stays off unless switched on", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  const hook = source.slice(source.indexOf("mobileSyncChange.create") - 1600, source.indexOf("mobileSyncChange.create"));
  expect(hook).toContain('process.env.MOBILE_SYNC_RESPONSE_LEDGER !== "1"');
});
