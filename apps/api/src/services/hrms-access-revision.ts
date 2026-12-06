import { prisma } from '../db.js';

/** Compare access-bearing state, excluding sync timestamps and presentation data.
 * Check the entire sync: roles/status/reporting lines can change before HQ assignment.
 * A partially failed sync must still invalidate access if it committed changes. */
async function snapshot(tenantId: string) {
  const [people, headquarters, units, assignments] = await Promise.all([
    prisma.user.findMany({where:{tenantId},orderBy:{id:'asc'},select:{
      id:true,role:true,accountStatus:true,hrmsEmployeeId:true,hrmsStatus:true,
      managerId:true,territoryId:true,orgUnitId:true,complianceStatus:true,
    }}),
    prisma.territory.findMany({where:{tenantId},orderBy:{id:'asc'},select:{
      id:true,managerId:true,orgUnitId:true,headquarterOrgUnitId:true,isActive:true,readiness:true,
    }}),
    prisma.orgUnit.findMany({where:{tenantId},orderBy:{id:'asc'},select:{
      id:true,parentId:true,headUserId:true,isActive:true,
    }}),
    prisma.repTerritoryAssignment.findMany({where:{tenantId},orderBy:[{repId:'asc'},{territoryId:'asc'}],
      select:{repId:true,territoryId:true,isPrimary:true}}),
  ]);
  return JSON.stringify([people,headquarters,units,assignments]);
}

export async function withHrmsAccessRevision<T>(tenantId: string, dryRun: boolean, sync: () => Promise<T>): Promise<T> {
  if (dryRun) return sync();
  const before = await snapshot(tenantId);
  try { return await sync(); }
  finally {
    if (before !== await snapshot(tenantId)) {
      await prisma.tenant.update({where:{id:tenantId},data:{accessScopeRevision:{increment:1}}});
    }
  }
}
