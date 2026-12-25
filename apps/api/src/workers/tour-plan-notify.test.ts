// A submitted tour plan has to reach the approver on *both* platforms.
//
// There are two notification systems in this codebase and they are not
// connected:
//
//   * `Alert` — a Postgres table behind `/alerts`, polled by the **web** header
//   * `/notifications` — a per-user Redis list, read by the **mobile** bell
//
// The worker wrote only the Alert row, so an approver holding a phone never saw
// the request. Both are written now, and the Redis list is keyed per user — it
// has no "everyone" row — so each recipient needs their own entry.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HERE = new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const source = readFileSync(`${HERE}notifications.worker.ts`, "utf8");

/** The tour-plan submitted branch only. */
const branch = (() => {
  const start = source.indexOf('if (name === "tour_plan_submitted")');
  const end = source.indexOf('else if (name === "tour_plan_revision_requested")');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
})();

describe("routing a submitted plan", () => {
  it("addresses the Alert to whoever is holding the plan", () => {
    // It was routed by `plan.rep.territory.managerId` while the pending queue
    // listing the same plan was built from the reporting line -- two different
    // sets of people, so a manager could be told about a plan that never
    // appeared in their queue. Both now read the one field the plan was
    // addressed with when it was submitted.
    expect(branch).toContain("plan.currentApproverId");
    expect(branch).toContain("userId: approverId");
  });

  it("no longer routes a plan by territory", () => {
    expect(branch).not.toContain("territory?.managerId");
  });

  it("names the territory, so the approver knows why it is theirs", () => {
    expect(branch).toContain("territoryName");
  });

  it("also writes the per-user store the mobile bell reads", () => {
    expect(branch).toContain("appendNotification");
  });

  it("carries a deep link to the approvals screen", () => {
    // Without this the tap has nowhere to go and the manager hunts for the
    // screen themselves.
    expect(source).toContain('`/tour-plan?plan=${encodeURIComponent(plan.id)}&month=${encodeURIComponent(plan.month)}`');
    expect(branch).toContain('deepLink,');
  });
});

describe("who gets the mobile notification", () => {
  it("does not copy an assigned review into every administrator inbox", () => {
    expect(branch).not.toContain('role: { in: ["admin", "super_admin"] }');
  });

  it("de-duplicates, so an admin who is also the territory head gets one", () => {
    expect(branch).toContain("new Set<string>()");
  });

  it("skips a null approver rather than writing an unkeyed entry", () => {
    // The Redis list is keyed by user id; there is no broadcast row.
    expect(branch).toContain("if (approverId) recipientIds.add(approverId)");
  });

  it("uses administrators only for an unassigned routing problem", () => {
    expect(branch).toContain('administrators: "fallback"');
    expect(branch).toContain('basis: () => "admin_resolution"');
  });

  it("never lets a notification failure break the submission", () => {
    // This runs in a best-effort worker; a Redis hiccup must not lose the
    // Alert row that was already written.
    expect(branch).toContain(".catch(() => {})");
  });
});

// DCR escalations follow the same hierarchy as tour-plan approvals.
//
// `checkPendingDcrs` raised a `dcr.pending` alert with no recipient, so an
// overdue report was addressed to nobody and appeared in every manager's list.
// It is the rep's territory head who owes the decision — the same
// `User.territoryId → Territory.managerId` path tour plans use.
//
// DCRs are day-level drafts now; a draft the rep does not submit is submitted
// the next morning by `autoSubmitDrafts` (services/dcr-submit.service.ts), so
// the escalation below always has a submitted report to act on.
describe("DCR escalation routing", () => {
  const source = readFileSync(`${HERE}notifications.worker.ts`, "utf8");
  const fn = source.slice(
    source.indexOf("async function checkPendingDcrs"),
    source.indexOf("async function checkIdleReps"),
  );

  it("addresses the reminder to whoever is holding the report", () => {
    // The reminder must reach the person who actually has the report waiting on
    // them. Routed by territory head it could go to somebody who does not have
    // it, while the person who does hears nothing.
    expect(fn).toContain("currentApproverId: true");

    // Scoped to the `alert.create` call specifically. `approverId` also appears
    // in the appendNotification block below it, so a looser check on the whole
    // function passed even with the Alert's recipient deleted — the alert went
    // back to every manager and the test said nothing.
    const create = fn.slice(fn.indexOf("prisma.alert.create"), fn.indexOf("appendNotification"));
    expect(create).toContain("userId: approverId");
  });

  it("names the rep and territory, so the approver knows why it is theirs", () => {
    expect(fn).toContain("d.rep?.name");
    // Shown to users as "Headquarter" since the territory master was renamed.
    expect(fn).toContain("Headquarter:");
  });

  it("routes an unassigned escalation to administrators instead of broadcasting it", () => {
    expect(fn).toContain('administrators: "fallback"');
    expect(fn).toContain('basis: () => "admin_resolution"');
  });

  it("also reaches the mobile bell, which reads a different store", () => {
    expect(fn).toContain("appendNotification");
    expect(fn).toContain('deepLink: `/dcr?report=${encodeURIComponent(d.id)}`');
  });

  it("still de-duplicates, so a stale DCR is not re-alerted every sweep", () => {
    expect(fn).toContain("if (exists) continue;");
  });
});
