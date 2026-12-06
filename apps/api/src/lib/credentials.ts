/**
 * Who owns an account's password.
 *
 * Exists so the routes that *refuse* a password change and the response that
 * tells a client whether to *offer* one cannot disagree. They were separate
 * judgements before this: `/me/password` and `/reset-password` each inlined the
 * rule, and no endpoint published it at all, so both clients showed a change
 * password form to every user and an HRMS employee only discovered otherwise by
 * filling it in and getting a 409.
 *
 * The same lesson as `currentApproverId` in approval routing: when a permission
 * is decided in one place and displayed from another, the two drift, and the
 * visible half is the one users believe.
 */

/** The fields this decision needs, and no more, so callers can select narrowly. */
export interface CredentialOwner {
  hrmsEmployeeId?: string | null;
}

/**
 * Whether the password lives in the HR system rather than here.
 *
 * Deliberately **not** conditioned on the integration being currently enabled,
 * unlike the sign-in gate in `auth.ts`, which does check `isEnabled` before
 * handing authentication to HRMS. The asymmetry is intentional and worth
 * stating, because the obvious "fix" of adding `isEnabled` here would be a bug:
 *
 * A synced user's local `passwordHash` is a random, unmatchable string — there
 * is no local credential to change, whatever the integration's current state.
 * Turning the integration off does not conjure one. If this returned false while
 * the integration was disabled, the app would offer a change password form whose
 * "current password" field no one on earth could satisfy, and a successful
 * *reset* would mint a second credential that keeps working after HRMS has
 * deactivated the employee — reopening by the back door the local fallback that
 * sign-in deliberately dropped.
 */
export function passwordManagedExternally(user: CredentialOwner): boolean {
  return Boolean(user.hrmsEmployeeId);
}

/** Whether to offer this user a change-password form. The inverse, named for the UI. */
export function canChangePassword(user: CredentialOwner): boolean {
  return !passwordManagedExternally(user);
}

/** What to say when a password change is refused, in one voice across the routes. */
export const MANAGED_EXTERNALLY = {
  error: "managed_externally",
  message:
    "Your password is managed by the HR system. Change it there and it applies here too.",
} as const;
