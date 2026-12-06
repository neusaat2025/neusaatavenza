import { eligibleExpenseReviewer } from './assigned-reviewer.js';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { travelClaimSettings } from './travel-claim-settings.js';
import { initialApprover } from '../approval-routing.service.js';

export const expenseRoute = z.object({policyVersion:z.number().int(),stages:z.array(z.object({stage:z.enum(['manager','additional','final']),userId:z.string(),name:z.string()})).min(2).max(3)});
export type ExpenseRoute = z.infer<typeof expenseRoute>;
export const decisionToken = z.object({expectedRevision:z.number().int().positive(),expectedApprovalVersion:z.number().int().nonnegative()});
export const expenseFail=(message:string,statusCode=409)=>Object.assign(new Error(message),{statusCode});
export const asJson=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

export function advanceExpenseRoute(route:ExpenseRoute,index:number,actorId:string,ownerId:string) {
  if(actorId===ownerId)throw expenseFail('You cannot approve your own expense.',403);
  if(route.stages[index]?.userId!==actorId)throw expenseFail('This approval stage is assigned to another reviewer.',403);
  let next=index+1;
  while(next<route.stages.length&&route.stages[next]!.userId===actorId)next++;
  return {next,completed:route.stages.slice(index,next).map(s=>s.stage),final:next===route.stages.length};
}

export function validateTravelFare(v:{category:string;amount?:unknown;date?:unknown;receiptUrl?:string|null;notes?:string|null;isAllowance?:boolean;distanceKm?:number|null}) {
  if(v.category!=='travel_fares')return;
  if(!Number(v.amount)||!v.date||!v.receiptUrl||!v.notes?.trim())throw expenseFail('Travel tickets & fares require an amount, date, receipt and business purpose.',400);
  if(v.isAllowance||Number(v.distanceKm??0)>0)throw expenseFail('Use travel by payroll period for kilometre reimbursement.',400);
}

export async function buildExpenseRoute(tx:Prisma.TransactionClient,tenantId:string,ownerId:string):Promise<ExpenseRoute|null> {
  const tenant=await tx.tenant.findUniqueOrThrow({where:{id:tenantId},select:{settings:true}});
  const settings=travelClaimSettings.parse((tenant.settings as any)?.travelClaims??{});
  if(!settings.generalExpensesEnabled)return null;
  const managerId=await initialApprover(tenantId,ownerId);
  const additional=settings.additionalApproverId===ownerId?settings.additionalAlternateId:settings.additionalApproverId;
  const final=settings.finalApproverId===ownerId?settings.alternateId:settings.finalApproverId;
  if(!managerId||!final||(settings.additionalApproverId&&!additional))throw expenseFail('Configure an eligible reporting manager and independent expense approvers before submitting.');
  const ids=[{stage:'manager' as const,id:managerId},...(additional?[{stage:'additional' as const,id:additional}]:[]),{stage:'final' as const,id:final}];
  const stages:ExpenseRoute['stages']=[];
  for(const entry of ids){
    const u=await tx.user.findFirst({where:{id:entry.id,tenantId,accountStatus:'ACTIVE',OR:[{hrmsEmployeeId:null},{hrmsStatus:'active'}]},select:{id:true,name:true,role:true}});
    if(!u||u.id===ownerId||!await eligibleExpenseReviewer({tenantId,sub:u.id,role:u.role},'expenses'))throw expenseFail('Every expense reviewer must be an active, independent manager or have Full Expenses permission.');
    stages.push({stage:entry.stage,userId:u.id,name:u.name});
  }
  const connections=await tx.hrmsPayrollConnection.findMany({where:{tenantId},select:{configuration:true}});
  if(connections.some(c=>!(c.configuration as any)?.capabilities?.includes('general-expense-approvals-v1')))throw expenseFail('Update HRMS and synchronize its configuration before using shared expense approvals.');
  return {policyVersion:settings.version,stages};
}

export function routeData(route:ExpenseRoute|null) {
  return {approvalRoute:route?asJson(route):Prisma.DbNull,approvalStage:0,approvalVersion:{increment:1},...(route?{currentApproverId:route.stages[0]!.userId}:{})};
}
