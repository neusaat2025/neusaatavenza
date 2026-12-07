// Password sign-in and token refresh refuse wage workers and the hidden
// "Neusaat Support" user; support only enters through a platform session.
import { expect, it } from "vitest";
import { isNoSignIn } from "./employment.js";

it("refuses wage workers and support accounts, allows everyone else", () => {
  expect(isNoSignIn({ accountStatus: "NO_SIGN_IN" })).toBe(true);
  expect(isNoSignIn({ accountStatus: "ACTIVE", employeeProfile: { employmentType: "wage" } })).toBe(true);
  expect(isNoSignIn({ accountStatus: "SUPPORT" })).toBe(true);
  expect(isNoSignIn({ accountStatus: "ACTIVE" })).toBe(false);
  expect(isNoSignIn({ accountStatus: "LOCKED" })).toBe(false);
});
