import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ findUnique: vi.fn(), send: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../db.js", () => ({ prisma: { user: { findUnique: m.findUnique } } }));
vi.mock("./email.service.js", () => ({ EmailService: { send: m.send } }));

const { sendInviteEmail } = await import("./invite-email.service.js");
const { verifyResetToken } = await import("../lib/reset-token.js");

describe("sendInviteEmail", () => {
  beforeEach(() => vi.clearAllMocks());

  it("emails a password-setting link, never a password", async () => {
    m.findUnique.mockResolvedValue({ id: "u1", name: "Asha", tenant: { name: "Apex Pharma" } });
    expect(await sendInviteEmail({ to: "asha@apex.com" })).toBe("sent");
    const mail = m.send.mock.calls[0]![0];
    expect(mail.to).toBe("asha@apex.com");
    expect(mail.subject).toContain("Apex Pharma");
    const link = /https?:\/\/\S+reset-password\S+/.exec(mail.text)![0];
    expect(verifyResetToken(new URL(link).searchParams.get("token")!)).toEqual({ userId: "u1" });
    expect(mail.text).not.toMatch(/password:/i);
  });

  it("ignores a legacy tempPassword on the job", async () => {
    m.findUnique.mockResolvedValue({ id: "u1", name: "Asha", tenant: { name: "Apex" } });
    await sendInviteEmail({ to: "asha@apex.com", tempPassword: "Secret123!" } as never);
    expect(JSON.stringify(m.send.mock.calls)).not.toContain("Secret123!");
  });

  it("skips quietly when the user no longer exists", async () => {
    m.findUnique.mockResolvedValue(null);
    expect(await sendInviteEmail({ to: "gone@x.com" })).toBe("skipped");
    expect(m.send).not.toHaveBeenCalled();
  });

  it("escapes the name in the HTML body", async () => {
    m.findUnique.mockResolvedValue({ id: "u1", name: "<b>x</b>", tenant: { name: "A & B" } });
    await sendInviteEmail({ to: "a@b.com" });
    const mail = m.send.mock.calls[0]![0];
    expect(mail.html).not.toContain("<b>x</b>");
    expect(mail.html).toContain("A &amp; B");
  });
});
