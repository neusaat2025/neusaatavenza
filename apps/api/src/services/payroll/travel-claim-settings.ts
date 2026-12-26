import { eligibleExpenseReviewer } from './assigned-reviewer.js';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { isTenantAdmin, type AuthContext } from '../../lib/access-control.js';
import { permissionForUser } from '../../routes/rbac.js';
import { builtInPayActive } from '../hr/payroll/expense-payroll.service.js';
const fail=(message:string,statusCode=409)=>Object.assign(new Error(message),{statusCode});
export const travelClaimSettings=z.object({enabled:z.boolean().default(false),generalExpensesEnabled:z.boolean().default(false),routeFareEnabled:z.boolean().default(false),version:z.number().int().nonnegative().default(0),additionalApproverId:z.string().min(1).max(100).nullable().default(null),additionalAlternateId:z.string().min(1).max(100).nullable().default(null),finalApproverId:z.string().min(1).max(100).nullable().default(null),alternateId:z.string().min(1).max(100).nullable().default(null)}).strict();
const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
export async function authorizeClaimAdministrator(actor:AuthContext) {
  if(!isTenantAdmin(actor)||await permissionForUser(actor,'integrations')!=='full')throw fail('Organization integration administrator required',403);
}
export async function getTravelClaimSettings(actor:AuthContext) {
  await authorizeClaimAdministrator(actor);
  const tenant=await prisma.tenant.findUnique({where:{id:actor.tenantId},select:{settings:true}});
  return {settings:travelClaimSettings.parse((tenant?.settings as any)?.travelClaims??{}),serverEnabled:process.env.TRAVEL_CLAIMS_ENABLED==='true'||await builtInPayActive(prisma,actor.tenantId)};
}
export async function listTravelClaimApprovers(actor:AuthContext,search:string) {
  await authorizeClaimAdministrator(actor);
  const users=await prisma.user.findMany({where:{tenantId:actor.tenantId,accountStatus:'ACTIVE',OR:[{hrmsEmployeeId:null},{hrmsStatus:'active'}],...(search?{name:{contains:search,mode:'insensitive' as const}}:{})},select:{id:true,name:true,role:true},orderBy:{name:'asc'},take:100});
  const access=await Promise.all(users.map(user=>permissionForUser({tenantId:actor.tenantId,sub:user.id,role:user.role},'travel_claim_approvals')));
  const expenses=await Promise.all(users.map(user=>permissionForUser({tenantId:actor.tenantId,sub:user.id,role:user.role},'expenses')));
  return {users:users.map((u,i)=>({...u,travelPermission:access[i],expensePermission:expenses[i]})).filter((u,i)=>['manager','admin','super_admin'].includes(u.role)||access[i]==='full'||expenses[i]==='full')};
}
export async function saveTravelClaimSettings(actor:AuthContext,body:unknown) {
  await authorizeClaimAdministrator(actor);
  const {reason,...input}=travelClaimSettings.extend({reason:z.string().trim().min(10).max(1000)}).parse(body);
  // The built-in payroll needs no server flag: that flag is for the external HRMS rollout.
  if(input.enabled&&process.env.TRAVEL_CLAIMS_ENABLED!=='true'&&!await builtInPayActive(prisma,actor.tenantId))throw fail('Travel claims have not been enabled on this server');
  return prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "Tenant" WHERE id=${actor.tenantId} FOR UPDATE`;
    const tenant=await tx.tenant.findUniqueOrThrow({where:{id:actor.tenantId}});
    const existing=(tenant.settings??{}) as Record<string,unknown>;
    const before=travelClaimSettings.parse(existing.travelClaims??{});
    for(const key of ['additionalApproverId','additionalAlternateId'] as const)if(!(key in (body as Record<string,unknown>)))input[key]=before[key];
    if(!('generalExpensesEnabled' in (body as Record<string,unknown>)))input.generalExpensesEnabled=before.generalExpensesEnabled;
    if(!('routeFareEnabled' in (body as Record<string,unknown>)))input.routeFareEnabled=before.routeFareEnabled;
    if(before.version!==input.version)throw fail('Settings changed; refresh before saving');
    // The built-in payroll prices route fares itself; an external HRMS must support them.
    if(input.routeFareEnabled&&!before.routeFareEnabled&&!await builtInPayActive(tx,actor.tenantId)) {
      const connections=await tx.hrmsPayrollConnection.findMany({where:{tenantId:actor.tenantId,mode:{not:'disabled'}},select:{configuration:true}});
      if(!connections.length||connections.some(c=>!(c.configuration as any)?.capabilities?.includes('travel-claim-route-fare-v1')))throw fail('Update HRMS and run Sync now before enabling route fares');
    }
    if((input.enabled||input.generalExpensesEnabled)&&!input.finalApproverId)throw fail('Select a final approver');
    if(input.alternateId&&input.alternateId===input.finalApproverId)throw fail('Alternate must be a different person');
    if(input.additionalAlternateId&&(!input.additionalApproverId||input.additionalAlternateId===input.additionalApproverId))throw fail('Additional alternate must be a different person and requires an additional reviewer');
    for(const id of [input.finalApproverId,input.alternateId,input.additionalApproverId,input.additionalAlternateId].filter((v):v is string=>!!v)) {
      const user=await tx.user.findFirst({where:{tenantId:actor.tenantId,id,accountStatus:'ACTIVE',OR:[{hrmsEmployeeId:null},{hrmsStatus:'active'}]}});
      if(!user||(input.enabled&&!await eligibleExpenseReviewer({tenantId:actor.tenantId,sub:user.id,role:user.role},'travel_claim_approvals'))||(input.generalExpensesEnabled&&!await eligibleExpenseReviewer({tenantId:actor.tenantId,sub:user.id,role:user.role},'expenses')))throw fail('Select an active manager or a reviewer with Full permission for each enabled expense workflow');
    }
    const saved={...input,version:before.version+1};
    await tx.tenant.update({where:{id:actor.tenantId},data:{settings:json({...existing,travelClaims:saved})}});
    await tx.auditLog.create({data:{tenantId:actor.tenantId,userId:actor.sub,action:'travel_claim_settings.updated',entityType:'tenant',entityId:actor.tenantId,diff:json({before,after:saved,reason})}});
    return {settings:saved,serverEnabled:process.env.TRAVEL_CLAIMS_ENABLED==='true'||await builtInPayActive(tx,actor.tenantId)};
  });
}
