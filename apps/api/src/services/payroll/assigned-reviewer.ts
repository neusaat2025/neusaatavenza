import type { AuthContext } from '../../lib/access-control.js';
import { permissionForUser } from '../../routes/rbac.js';

/** Eligibility to be named on a route is not a module-wide permission grant.
 * Callers must separately check active membership and the recorded assignment. */
export async function eligibleExpenseReviewer(actor: AuthContext, module: 'expenses' | 'travel_claim_approvals') {
  return ['manager', 'admin', 'super_admin'].includes(actor.role) ||
    await permissionForUser(actor, module) === 'full';
}
