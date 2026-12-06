import { z } from "zod";

/**
 * Email addresses are stored trimmed and in lower case, so "Asha@Apex.com" and
 * "asha@apex.com" are one account.
 *
 * Do not look users up with Prisma's `mode: "insensitive"`. On PostgreSQL it
 * becomes ILIKE without escaping, where "_" matches any character: typing
 * a_b@x.com would find acb@x.com, which is somebody else.
 */
export const normaliseEmail = (email: string) => email.trim().toLowerCase();

/** For anything that creates an account. */
export const newEmail = z.string().trim().toLowerCase().email().max(160);

/** For sign-in and password reset, where an older mixed-case account may exist. */
export const typedEmail = z.string().trim().email().max(160);

/**
 * Find by the address exactly as typed, then in lower case. Exact comes first so
 * an account saved before addresses were normalised still opens for its owner.
 */
export async function findByTypedEmail<T>(typed: string, find: (email: string) => Promise<T | null>): Promise<T | null> {
  const exact = await find(typed);
  if (exact) return exact;
  const lower = normaliseEmail(typed);
  return lower === typed ? null : find(lower);
}
