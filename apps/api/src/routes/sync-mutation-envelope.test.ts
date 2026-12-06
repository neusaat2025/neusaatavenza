// One bad row must not strand a rep's whole offline queue.
//
// Field report, 2026-08-15: every logged visit stayed queued. The cause was
// `createdAt: z.string().datetime()`, which requires a zone designator, against
// a client sending `2026-08-15T16:40:15.019` — a local wall-clock reading with
// no zone. Zod rejected it, and because the schema wrapped the *array*, the
// entire envelope 400'd.
//
// That is what made it an outage rather than a bug. A 400 writes no receipts,
// so the client had nothing to retire: it retried the same poisoned batch until
// every row hit the retry cap and was marked failed. And the field that did it
// is never read by this handler.
//
// Two rules follow, and these tests hold both: validate per mutation, and do
// not validate harder than we read.
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./mobile.ts", import.meta.url), "utf8");

describe("the timestamp that stalled the queue", () => {
  // The exact value the shipped client produces, from the reported incident.
  const clientValue = "2026-08-15T16:40:15.019";

  it("is what a zone-less client actually sends", () => {
    // Dart's `DateTime.fromMillisecondsSinceEpoch` returns local time, and
    // `toIso8601String()` appends `Z` only for a UTC instant.
    expect(clientValue).not.toMatch(/(Z|[+-]\d\d:\d\d)$/);
  });

  it("would still be refused by the schema that caused this", () => {
    expect(z.string().datetime().safeParse(clientValue).success).toBe(false);
  });

  it("is accepted now, so installed devices recover on deploy alone", () => {
    // The client fix needs a store release; this one does not.
    expect(z.string().min(1).max(64).safeParse(clientValue).success).toBe(true);
  });

  it("is no longer validated as an instant, because nothing reads it", () => {
    expect(source).toContain("createdAt: z.string().min(1).max(64).optional()");
    expect(source).not.toContain("createdAt: z.string().datetime()");
  });
});

describe("the envelope", () => {
  it("no longer parses mutations as part of the body", () => {
    // The whole point: the array is checked, the items are not.
    expect(source).toContain("mutations: z.array(z.unknown()).min(1).max(100)");
    expect(source).not.toContain("z.array(SyncMutation)");
  });

  it("still bounds the batch", () => {
    // Loosening the item type must not turn this into an unbounded payload.
    expect(source).toContain(".min(1).max(100)");
  });

  it("parses each mutation on its own", () => {
    expect(source).toContain("const item = SyncMutation.safeParse(raw);");
  });
});

describe("a mutation that cannot be parsed", () => {
  it("is rejected rather than retried", () => {
    // `rejected` is terminal on the client; anything else spins forever.
    expect(source).toContain('status: "rejected", response');
    expect(source).toContain('error: "invalid_mutation"');
  });

  it("gets a receipt, so the client can retire it", () => {
    const branch = source.slice(source.indexOf("if (!item.success)"));
    const end = branch.indexOf("const mutation = item.data;");
    expect(branch.slice(0, end)).toContain("mobileMutationReceipt.upsert");
  });

  it("does not abort the rows behind it", () => {
    const branch = source.slice(source.indexOf("if (!item.success)"));
    const end = branch.indexOf("const mutation = item.data;");
    expect(branch.slice(0, end)).toContain("continue;");
    // A `return` here would reintroduce exactly the batch-wide failure.
    expect(branch.slice(0, end)).not.toContain("return reply");
  });

  it("is logged with the reason it failed", () => {
    // Otherwise a discarded change is invisible to anyone investigating.
    expect(source).toContain("rejected malformed sync mutation");
  });

  it("survives having no usable id", () => {
    // No id means no receipt is possible; it must still not throw.
    const branch = source.slice(source.indexOf("if (!item.success)"));
    expect(branch.slice(0, branch.indexOf("const mutation = item.data;")))
      .toContain('typeof id === "string"');
  });
});
