import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { dateOnly, sourceHash } from './source-contract.js';
import { payrollEndpoint } from './delivery.js';
import { recordPayrollNotification } from './notifications.js';

const amount=z.string().regex(/^-?\d{1,10}\.\d{2}$/);
export const settlementEvent=z.object({id:z.string().uuid(),payload:z.object({
 protocolVersion:z.literal(1),connectionId:z.string().uuid(),sourceType:z.enum(['expense','workday','travel_claim']),sourceId:z.string().min(1).max(160),
 revision:z.number().int().positive(),payloadHash:z.string().regex(/^[a-f0-9]{64}$/),employeeId:z.string().uuid(),sourceDate:dateOnly,
 stateVersion:z.number().int().positive(),state:z.enum(['held','accepted','included','paid','external_settled']),reason:z.string().nullable(),
 totalAmount:amount.nullable(),paidAmount:amount,currency:z.literal('INR'),
 entries:z.array(z.object({id:z.string().uuid(),amount,status:z.enum(['ready','allocated','paid']),payrollId:z.string().uuid().nullable(),month:z.number().int().min(1).max(12),year:z.number().int().min(2000).max(2200),paidAt:z.string().datetime().nullable()})).max(1000),
 externalSettlement:z.object({amount,reference:z.string().max(200),date:dateOnly,reason:z.string().max(2000),actor:z.string().uuid()}).nullable(),
}).strict()}).strict();
/** Save the receipt projection, history and employee event together before ACK.
 * An out-of-order event is retained as history, never allowed to regress state. */
export async function applySettlementEvent(connection:{id:string;tenantId:string;externalId:string},input:unknown) {
 const event=settlementEvent.parse(input),p=event.payload;
 if(p.connectionId!==connection.externalId)throw new Error('settlement_connection_mismatch');
 const id=sourceHash({connectionId:connection.id,eventId:event.id});
 return prisma.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`settlement:${connection.id}:${p.sourceType}:${p.sourceId}`}))`;
   if(await tx.payrollSettlementEvent.findUnique({where:{id}}))return;
   const outbox=await tx.payrollOutbox.findFirst({where:{tenantId:connection.tenantId,connectionId:connection.id,sourceType:p.sourceType,sourceId:p.sourceId,revision:p.revision}});
   if(!outbox||outbox.payloadHash!==p.payloadHash||(outbox.payload as Record<string,unknown>).employeeId!==p.employeeId)throw new Error('settlement_source_mismatch');
   const rep=await tx.user.findFirst({where:{tenantId:connection.tenantId,hrmsEmployeeId:p.employeeId},select:{id:true}});
   if(!rep)throw new Error('settlement_employee_not_mapped');
   await tx.payrollSettlementEvent.create({data:{id,tenantId:connection.tenantId,connectionId:connection.id,outboxId:outbox.id,remoteEventId:event.id,stateVersion:p.stateVersion,payload:p as Prisma.InputJsonObject}});
   const family=await tx.payrollOutbox.findMany({where:{tenantId:connection.tenantId,connectionId:connection.id,sourceType:p.sourceType,sourceId:p.sourceId},select:{financialStateVersion:true}});
   if(family.some(v=>v.financialStateVersion>=p.stateVersion))return;
   await tx.payrollOutbox.update({where:{id:outbox.id},data:{financialState:p as Prisma.InputJsonObject,financialStateVersion:p.stateVersion}});
   if(p.sourceType==='expense')await tx.payrollExpenseRevision.updateMany({where:{tenantId:connection.tenantId,expenseId:p.sourceId,revision:p.revision},data:{
     settlementStatus:p.state==='paid'?'paid':p.state==='external_settled'?'externally_settled':p.state==='included'?'payroll_included':'unpaid',
     ...(p.externalSettlement?{externalSettlement:p.externalSettlement}:{}),
   }});
   const allocationChanged=['allocation_moved','payroll_cancelled'].includes(p.reason??'');
   if(['included','paid','external_settled'].includes(p.state)||allocationChanged||p.state==='held'&&/correction|adjustment/.test(p.reason??'')) {
     const label=p.sourceType==='expense'?'Expense':p.sourceType==='travel_claim'?'Travel claim':'Mileage';
     const status=p.state==='paid'?'marked paid in HRMS':p.state==='external_settled'?'recorded as paid outside payroll':p.state==='included'?'included in payroll':allocationChanged?'payroll allocation changed':'requires payroll correction review';
     await recordPayrollNotification(tx,{id,tenantId:connection.tenantId,userId:rep.id,adminOnly:false,type:`hrms.payroll.settlement.${p.state}`,entityId:outbox.id,
       title:`${label} ${status}`,body:`${p.sourceId} · ${p.sourceDate}. ${p.totalAmount??'—'} INR. ${p.state==='included'?'Payroll inclusion is not confirmation of payment. ':''}Open the payment history for details.`,
       deepLink:p.sourceType==='travel_claim'?`/expenses/travel?claim=${p.sourceId}`:`/payroll-status?request=${outbox.id}`});
   }
 });
}
export async function reconcilePayrollSettlement(connectionId:string,fetcher:typeof fetch=fetch) {
 const c=await prisma.hrmsPayrollConnection.findUnique({where:{id:connectionId}});if(!c||!['shadow','live'].includes(c.mode))return;
 const integration=await prisma.hrmsIntegration.findUnique({where:{tenantId:c.tenantId}});if(!integration?.isEnabled)return;
 const options={redirect:'error' as const,signal:AbortSignal.timeout(15000),headers:{authorization:`Bearer ${integration.apiKey}`}};
 const response=await fetcher(payrollEndpoint(integration.baseUrl,'events'),options);
 if(!response.ok)throw new Error(`settlement_http_${response.status}`);
 const body=z.object({protocolVersion:z.literal(1),connectionId:z.literal(c.externalId),items:z.array(z.unknown()).max(100)}).parse(await response.json());
 const acknowledged:string[]=[];let failed=false;
 for(const event of body.items){try{await applySettlementEvent(c,event);acknowledged.push(settlementEvent.parse(event).id);}catch{failed=true;}}
 if(acknowledged.length){const ack=await fetcher(payrollEndpoint(integration.baseUrl,'events/ack'),{...options,signal:AbortSignal.timeout(15000),method:'POST',headers:{...options.headers,'content-type':'application/json'},body:JSON.stringify({ids:acknowledged})});if(!ack.ok)throw new Error('settlement_ack_failed');}
 if(failed)throw new Error('settlement_event_requires_review');
}
