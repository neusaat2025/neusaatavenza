// Demo logins and wage workers use addresses that must never be mailed
// (demo.avenza.test, no-sign-in.invalid). Sending to them bounces and hurts
// the sender's reputation, so the shared transport drops them.
import { describe, expect, it, vi } from "vitest";
import { isUndeliverable, sendFiltered } from "./mail-transport.js";

describe("undeliverable addresses", () => {
  it("recognises reserved domains", () => {
    for (const a of ["owner@demo.avenza.test", "x@no-sign-in.invalid", "a@b.example", "a@example.com", "Name <a@demo.test>"]) expect(isUndeliverable(a)).toBe(true);
    for (const a of ["admin@neusaat.com", "Ravi <ravi@gmail.com>", "x@testing.in"]) expect(isUndeliverable(a)).toBe(false);
  });
});

describe("sendFiltered", () => {
  it("drops reserved recipients and keeps real ones", async () => {
    const sendMail = vi.fn(async () => ({ accepted: [] }));
    await sendFiltered({ sendMail } as never, { from: "f@neusaat.com", to: ["owner@demo.avenza.test", "real@neusaat.com"], cc: "c@x.invalid", subject: "s", text: "t" });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: ["real@neusaat.com"], cc: [] }));
  });

  it("sends nothing when every recipient is reserved", async () => {
    const sendMail = vi.fn();
    const result = await sendFiltered({ sendMail } as never, { from: "f@neusaat.com", to: "owner@demo.avenza.test", subject: "s", text: "t" });
    expect(sendMail).not.toHaveBeenCalled();
    expect(result).toEqual({ skipped: true });
  });
});
