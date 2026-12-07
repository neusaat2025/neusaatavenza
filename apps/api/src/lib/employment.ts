import { SUPPORT_ACCOUNT_STATUS } from "./support-user.js";
/**
 * Only people whose employment is `active` may use the product, as in HRMS.
 * Users without an employee record are unaffected.
 */
export function hasLeftEmployment(user: { employeeProfile?: { status: string } | null }): boolean {
  return !!user.employeeProfile && user.employeeProfile.status !== "active";
}

export const EMPLOYMENT_INACTIVE = {
  error: "EMPLOYMENT_INACTIVE",
  code: "EMPLOYMENT_INACTIVE",
  message: "Your employee account is not active. Please contact your HR team.",
};

/**
 * The account status of a wage worker. They are employees with an account so
 * attendance and devices work, but they never sign in and are not paid seats
 * (seats count ACTIVE accounts only). Sign-in and token refresh refuse it.
 */
export const NO_SIGN_IN = "NO_SIGN_IN";
/** Their account email: unique, never shown, and on a domain that can never receive mail (RFC 2606). */
export const NO_SIGN_IN_DOMAIN = "no-sign-in.invalid";
/** Also the hidden "Neusaat Support" user (lib/support-user.ts), which enters only through a platform support session. */
export const isNoSignIn = (user: { accountStatus: string; employeeProfile?: { employmentType?: string | null } | null }) =>
  user.accountStatus === NO_SIGN_IN || user.accountStatus === SUPPORT_ACCOUNT_STATUS || user.employeeProfile?.employmentType === "wage";
