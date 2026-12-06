/** Run within the same transaction as the employee's canonical HQ update. */
export async function moveHrmsAssignment(tx: any, tenantId: string, repId: string, territoryId: string | null) {
  const other = territoryId ? {territoryId:{not:territoryId}} : {};
  await tx.repTerritoryAssignment.deleteMany({where:{tenantId,repId,hrmsManaged:true,manualGranted:false,...other}});
  await tx.repTerritoryAssignment.updateMany({where:{tenantId,repId,hrmsManaged:true,...other},data:{hrmsManaged:false,isPrimary:false}});
  await tx.repTerritoryAssignment.updateMany({where:{tenantId,repId,isPrimary:true,...other},data:{isPrimary:false}});
  if (territoryId) await tx.repTerritoryAssignment.upsert({
    where:{repId_territoryId:{repId,territoryId}},
    create:{tenantId,repId,territoryId,isPrimary:true,hrmsManaged:true,manualGranted:false},
    update:{isPrimary:true,hrmsManaged:true},
  });
}
