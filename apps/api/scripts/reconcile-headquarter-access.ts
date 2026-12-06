import { prisma } from '../src/db.js';
import { operationalTerritories } from '../src/lib/access-control.js';

// Read-only by default. IDs are deliberately printed without names/emails.
const args = process.argv.slice(2);
const value = (name: string) => args[args.indexOf(name) + 1];
const tenantId = args.includes('--tenant') ? value('--tenant') : '';
if (!tenantId) throw new Error('Provide --tenant TENANT_ID. Preview is the default; --apply is explicit.');
try {
  const tenant = await prisma.tenant.findUniqueOrThrow({where:{id:tenantId}});
  const rows = await prisma.repTerritoryAssignment.findMany({where:{tenantId,manualGranted:null,isPrimary:false},take:501,orderBy:{id:'asc'}});
  if (rows.length > 500) throw new Error('More than 500 ambiguous assignments. Narrow the tenant reconciliation before applying.');
  console.log(JSON.stringify({tenantId,unknownSecondary:rows.map(row=>({id:row.id,repId:row.repId,territoryId:row.territoryId,hrmsManaged:row.hrmsManaged}))}));
  if (args.includes('--manager')) {
    const actor = await prisma.user.findFirstOrThrow({where:{tenantId,id:value('--manager'),role:'manager',accountStatus:'ACTIVE'}});
    console.log(JSON.stringify({managerId:actor.id,scope:await operationalTerritories({sub:actor.id,tenantId,role:'manager'}),proposedScope:await operationalTerritories({sub:actor.id,tenantId,role:'manager'},true)}));
  }
  const keep = args.includes('--retain') ? value('--retain').split(',') : [];
  const remove = args.includes('--remove') ? value('--remove').split(',') : [];
  const prior = await prisma.repTerritoryAssignment.findMany({where:{tenantId,id:{in:[...keep,...remove]}}});
  if (keep.some(id=>!rows.some(row=>row.id===id) && !prior.some(row=>row.id===id && row.manualGranted===true && !row.isPrimary)) || remove.some(id=>prior.some(row=>row.id===id && (row.isPrimary || row.manualGranted===true))) || keep.some(id=>remove.includes(id))) throw new Error('Decisions must reference unknown secondary IDs from this preview or the same already-applied decision.');
  console.log(JSON.stringify({apply:args.includes('--apply'),retain:keep,remove,enableScope:args.includes('--enable-scope')}));
  if (args.includes('--apply')) await prisma.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`hq-reconciliation:${tenantId}`}))`;
    if (keep.length) await tx.repTerritoryAssignment.updateMany({where:{tenantId,id:{in:keep},manualGranted:null,isPrimary:false},data:{manualGranted:true}});
    if (remove.length) {
      await tx.repTerritoryAssignment.deleteMany({where:{tenantId,id:{in:remove},manualGranted:null,isPrimary:false,hrmsManaged:false}});
      await tx.repTerritoryAssignment.updateMany({where:{tenantId,id:{in:remove},manualGranted:null,isPrimary:false,hrmsManaged:true},data:{manualGranted:false}});
    }
    const current = await tx.tenant.findUniqueOrThrow({where:{id:tenantId}});
    const settings = (current.settings ?? {}) as Record<string,any>;
    await tx.tenant.update({where:{id:tenantId},data:{accessScopeRevision:{increment:1},...(args.includes('--enable-scope')?{settings:{...settings,features:{...settings.features,managerEffectiveHeadquarterScope:true}}}:{})}});
    await tx.auditLog.create({data:{tenantId,action:'headquarter_access_reconciled',entityType:'tenant',entityId:tenantId,diff:{retain:keep,remove,enabled:args.includes('--enable-scope')}}});
  });
} finally { await prisma.$disconnect(); }
