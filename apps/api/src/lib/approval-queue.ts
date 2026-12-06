/**
 * Which pending expense claims count as "waiting on you" for the home tile.
 *
 * A manager can only decide claims addressed to them (`currentApproverId`),
 * never their own, so the tile counts exactly those, matching the
 * "Needs my review" list. Admins can decide any pending claim in scope.
 */
export function pendingExpenseQueueWhere(
  user: { sub: string; role: string },
  repWhere: Record<string, unknown>,
): Record<string, unknown> {
  if (user.role === "admin" || user.role === "super_admin") return { status: "pending", ...repWhere };
  return { status: "pending", currentApproverId: user.sub, repId: { not: user.sub } };
}
