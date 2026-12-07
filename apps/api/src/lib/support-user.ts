/**
 * The hidden "Neusaat Support" user a platform admin acts as inside a company
 * (services/platform/support-session.service.ts). It never signs in with a
 * password, and it must never appear in a company's lists, counts, pickers,
 * seat totals or notification fan-outs, so db.ts applies this to every
 * multi-row user query.
 */
export const SUPPORT_ACCOUNT_STATUS = "SUPPORT";

type Args = { where?: Record<string, unknown> } & Record<string, unknown>;

/**
 * Adds `accountStatus != SUPPORT` unless the query names a specific user by id
 * (the session's own user, an actor's name on a record) or asks for support
 * users explicitly. Other status filters are kept and combined with it.
 */
export function hideSupportUsers<T extends Args | undefined>(args: T): T {
  const where = args?.where ?? {};
  if ("id" in where && where.id !== undefined) return args;
  const status = where.accountStatus as unknown;
  if (status === SUPPORT_ACCOUNT_STATUS || (status && typeof status === "object" && (status as { equals?: unknown }).equals === SUPPORT_ACCOUNT_STATUS)) return args;
  return { ...(args ?? {}), where: { AND: [where, { accountStatus: { not: SUPPORT_ACCOUNT_STATUS } }] } } as unknown as T;
}

/** Drops rows written by the support user (a company audit log never shows Neusaat's visits). */
export async function withoutSupportRows<T extends { userId?: string | null }>(rows: T[], isSupport: (id: string | null | undefined) => Promise<boolean>): Promise<T[]> {
  const keep = await Promise.all(rows.map(async (r) => !(await isSupport(r.userId))));
  return rows.filter((_, i) => keep[i]);
}

/** Cached "is this user id the support user?". The answer for an id never changes. */
export function supportUserCheck(lookup: (id: string) => Promise<boolean>) {
  const cache = new Map<string, boolean>();
  return async (id: string | null | undefined): Promise<boolean> => {
    if (!id) return false;
    const known = cache.get(id);
    if (known !== undefined) return known;
    const answer = await lookup(id);
    if (cache.size > 20_000) cache.clear();
    cache.set(id, answer);
    return answer;
  };
}
