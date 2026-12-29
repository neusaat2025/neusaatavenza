import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import type { AuthContext } from '../../lib/access-control.js';
import { authorizeClaimAdministrator } from './travel-claim-settings.js';
import { dateOnly } from './source-contract.js';
import { fareOn } from './travel-claim-route-days.js';
import { tenantToday } from '../hr/leave.service.js';

export const ROUTE_FARE_CAPABILITY='travel-claim-route-fare-v1';
const fail=(message:string,statusCode=409)=>Object.assign(new Error(message),{statusCode});
const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const day=(value:Date)=>value.toISOString().slice(0,10);
const input=z.object({routeId:z.string().min(1).max(100),amount:z.string().regex(/^(0|[1-9]\d{0,6})\.\d{2}$/,'Enter an amount with two decimals'),effectiveFrom:dateOnly,reason:z.string().trim().min(10).max(1000)}).strict();

/** Only new submissions need the setting. A claim already in review keeps its submitted fares. */
export async function requireRouteFareSubmission(db:Prisma.TransactionClient,claim:{tenantId:string;connectionId:string|null}) {
  const [tenant,connection]=await Promise.all([
    db.tenant.findUnique({where:{id:claim.tenantId},select:{settings:true}}),
    claim.connectionId===null?null:db.hrmsPayrollConnection.findFirst({where:{id:claim.connectionId,tenantId:claim.tenantId}}),
  ]);
  if((tenant?.settings as any)?.travelClaims?.routeFareEnabled!==true)throw fail('Route fares are not enabled for this organization. Choose travelled kilometres for this claim');
  // The built-in payroll prices the claim here.
  if(claim.connectionId===null)return;
  if(!(connection?.configuration as any)?.capabilities?.includes(ROUTE_FARE_CAPABILITY))throw fail('Update HRMS and synchronize configuration before submitting route fares');
}

export const routeFareToday=(tenantId:string)=>tenantToday(prisma,tenantId);

export async function listRouteFares(actor:AuthContext,headquarterId?:string) {
  await authorizeClaimAdministrator(actor);
  const tenantId=actor.tenantId,today=await routeFareToday(tenantId);
  const [units,rows]=await Promise.all([
    prisma.orgUnit.findMany({where:{tenantId,isActive:true,type:{in:['hq','zone']}},select:{id:true,name:true,type:true,parentId:true},orderBy:{name:'asc'}}),
    prisma.routeFare.findMany({where:{tenantId},orderBy:[{effectiveFrom:'desc'},{createdAt:'desc'}]}),
  ]);
  const active=rows.filter(r=>!r.voidedAt).map(r=>({id:r.id,routeId:r.orgUnitId,amount:r.amount.toFixed(2),effectiveFrom:day(r.effectiveFrom)}));
  const headquarters=units.filter(u=>u.type==='hq').map(hq=>{
    const routes=units.filter(u=>u.type==='zone'&&u.parentId===hq.id);
    return {id:hq.id,name:hq.name,routes:routes.length,routesWithoutFare:routes.filter(r=>!fareOn(active,r.id,today)).length};
  });
  if(!headquarterId)return {today,headquarters,routes:[],clientsWithoutRoute:null};
  if(!headquarters.some(h=>h.id===headquarterId))throw fail('Headquarter not found',404);
  const routes=units.filter(u=>u.type==='zone'&&u.parentId===headquarterId),routeIds=new Set(routes.map(r=>r.id));
  const authors=await prisma.user.findMany({where:{tenantId,id:{in:[...new Set(rows.filter(r=>routeIds.has(r.orgUnitId)).map(r=>r.createdById))]}},select:{id:true,name:true}});
  // A client placed on the Headquarter itself has no Route either.
  const unplaced={tenantId,territoryRef:{headquarterOrgUnitId:headquarterId},OR:[{orgUnitId:null},{orgUnit:{type:{notIn:['zone' as const,'area' as const]}}}]};
  const counts=await Promise.all([prisma.doctor.count({where:unplaced}),prisma.chemist.count({where:{...unplaced,isActive:true}}),prisma.stockist.count({where:{...unplaced,isActive:true}}),prisma.farm.count({where:{...unplaced,isActive:true}})]);
  return {today,headquarters,clientsWithoutRoute:counts.reduce((a,b)=>a+b,0),routes:routes.map(route=>{
    const current=fareOn(active,route.id,today);
    return {id:route.id,name:route.name,current:current?{amount:current.amount,effectiveFrom:current.effectiveFrom}:null,
      upcoming:active.filter(f=>f.routeId===route.id&&f.effectiveFrom>today).map(f=>({amount:f.amount,effectiveFrom:f.effectiveFrom})).reverse(),
      history:rows.filter(r=>r.orgUnitId===route.id).map(r=>({id:r.id,amount:r.amount.toFixed(2),effectiveFrom:day(r.effectiveFrom),reason:r.reason,createdAt:r.createdAt,createdBy:authors.find(a=>a.id===r.createdById)?.name??'Former user',voidedAt:r.voidedAt}))};
  })};
}

/** Append-only: a same-date entry replaces the earlier one, which stays visible as void. */
export async function saveRouteFare(actor:AuthContext,body:unknown) {
  await authorizeClaimAdministrator(actor);
  const {routeId,amount,effectiveFrom,reason}=input.parse(body),tenantId=actor.tenantId;
  return prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "OrgUnit" WHERE id=${routeId} AND "tenantId"=${tenantId} FOR UPDATE`;
    const route=await tx.orgUnit.findFirst({where:{id:routeId,tenantId,type:'zone',isActive:true},select:{id:true,name:true}});
    if(!route)throw fail('Select an active Route in your organization',404);
    const previous=await tx.routeFare.findFirst({where:{tenantId,orgUnitId:routeId,effectiveFrom:new Date(effectiveFrom),voidedAt:null}});
    if(previous?.amount.toFixed(2)===amount)throw fail('This Route already has that fare from this date');
    if(previous)await tx.routeFare.update({where:{id:previous.id},data:{voidedAt:new Date()}});
    const fare=await tx.routeFare.create({data:{tenantId,orgUnitId:routeId,amount,effectiveFrom:new Date(effectiveFrom),reason,createdById:actor.sub}});
    await tx.auditLog.create({data:{tenantId,userId:actor.sub,action:'route_fare.saved',entityType:'org_unit',entityId:routeId,diff:json({route:route.name,replaced:previous?{id:previous.id,amount:previous.amount.toFixed(2)}:null,fareId:fare.id,amount,effectiveFrom,reason})}});
    return {fare:{id:fare.id,routeId,amount,effectiveFrom}};
  });
}
