// An empty HR_FROM_EMAIL= in .env must fall back to SMTP_FROM, not send with a
// blank sender (`??` treated the empty string as set).
import { afterEach, expect, it } from "vitest";
import { hrFromAddress } from "./mail-from.js";

afterEach(() => { delete process.env.HR_FROM_EMAIL; delete process.env.SMTP_FROM; });

it("uses HR_FROM_EMAIL, then SMTP_FROM, ignoring empty values", () => {
  process.env.SMTP_FROM = "Neusaat Avenza <avenza@neusaat.com>";
  process.env.HR_FROM_EMAIL = "";
  expect(hrFromAddress()).toBe("Neusaat Avenza <avenza@neusaat.com>");
  process.env.HR_FROM_EMAIL = "HR <hr@neusaat.com>";
  expect(hrFromAddress()).toBe("HR <hr@neusaat.com>");
  delete process.env.HR_FROM_EMAIL; delete process.env.SMTP_FROM;
  expect(hrFromAddress()).toBe("Neusaat Avenza <noreply@localhost>");
});
