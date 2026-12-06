// An appeal has to reach the people who can act on it.
//
// The rep was told "your manager will be notified" and nobody was: the appeal
// sat on the case until someone happened to open the compliance screen, while
// the rep waited with a locked account.
//
// Routing matches tour plans and DCRs — the rep's territory head owns the
// decision, admins see everything — so there is one rule for who approves what.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HERE = new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const source = readFileSync(`${HERE}account-integrity.ts`, "utf8");

const handler = source.slice(
  source.indexOf("app.post('/appeal'"),
  source.indexOf("// GET /strikes"),
);

describe("who hears about an appeal", () => {
  it("addresses the alert to the rep's own manager", () => {
    // It followed `rep.territory.managerId` until the reporting line became the
    // one hierarchy. The compliance queue an appeal lands in is scoped by the
    // reporting line, so routing the announcement by territory could tell
    // somebody about a case they had no way to act on.
    expect(handler).toContain("rep?.managerId");
    expect(handler).toContain("userId: approverId");
  });

  it("no longer routes by territory", () => {
    expect(handler).not.toContain("territory?.managerId");
  });

  it("falls back to tenant-wide rather than dropping it", () => {
    // The account stays locked until someone answers, so an unrouted appeal
    // must still reach somebody.
    expect(handler).toContain("?? null");
  });

  it("reaches the mobile bell too, which reads a different store", () => {
    expect(handler).toContain("appendNotification");
    expect(handler).toContain("deepLink: '/compliance'");
  });

  it("emails admins, who should not learn of it at next login", () => {
    expect(handler).toContain("EmailService.send");
    expect(handler).toContain("role: { in: ['admin', 'super_admin'] }");
  });

  it("de-duplicates an admin who is also the territory head", () => {
    expect(handler).toContain("new Set(await resolveNotificationRecipients");
  });

  it("never loses a saved appeal to a notification failure", () => {
    // The update and audit have already happened by this point.
    expect(handler).toContain("catch");
    expect(handler).toContain(".catch(() => {})");
  });
});
