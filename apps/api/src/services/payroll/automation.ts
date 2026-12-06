import { eligibleExpenseReviewer } from './assigned-reviewer.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { syncHrmsTenant } from '../../routes/integrations.js';
import { payrollEndpoint } from './delivery.js';
import { payrollConfiguration, refreshPayrollConfiguration } from './configuration.js';
import { publishMissingExpenseCategories, verifyPublishedExpenseCategories } from './expense-catalogue.js';

export const automationEnvelope = z.object({
  protocolVersion:z.literal(1),capability:z.literal('coordinated-automation-v1'),
  connectionId:z.string().uuid(),version:z.number().int().positive(),hash:z.string().regex(/^[a-f0-9]{64}$/),
  enabled:z.boolean(),policyVersion:z.number().int().nonnegative(),policy:z.record(z.unknown()).nullable(),
  configuration:payrollConfiguration,paused:z.boolean(),activation:z.object({
    id:z.string().uuid(),status:z.enum(['scheduled','live','paused']),attendance:z.boolean(),
    effective_from:z.string(),configuration_version:z.number().int(),
  }).nullable(),
}).strict().refine(v=>v.connectionId===v.configuration.connectionId&&v.version===v.configuration.configurationVersion,'Configuration identity/version mismatch');
const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

async function localReadiness(tenantId:string,configuration:z.infer<typeof payrollConfiguration>,skipped:string[]) {
  const issues:{code:string;message:string}[]=[];
  const add=(code:string,message:string)=>issues.push({code,message});
  if(process.env.TRAVEL_CLAIMS_ENABLED!=='true')add('server_capability','Avenza travel claims are not enabled on the server.');
  if(process.env.HRMS_PAYROLL_SHADOW_SYNC_ENABLED!=='true'&&process.env.HRMS_PAYROLL_SYNC_ENABLED!=='true')add('delivery_disabled','Enable HRMS delivery on the Avenza API and worker deployment.');
  else if(configuration.mode==='live'&&process.env.HRMS_PAYROLL_SYNC_ENABLED!=='true')add('live_delivery_disabled','This connection already uses live attendance. Enable its live delivery capability on the Avenza API and worker.');
  const tenant=await prisma.tenant.findUnique({where:{id:tenantId},select:{settings:true}});
  const settings=(tenant?.settings as any)?.travelClaims;
  if(!settings?.enabled)add('claims_disabled','Enable travel claims in Avenza Settings.');
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:configuration.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const eligibleIds=configuration.enrollments.filter(e=>!e.effective_to||e.effective_to>=today).map(e=>e.employee_id);
  const missing=skipped.filter(id=>eligibleIds.includes(id));
  if(missing.length)add('employee_mapping',`${missing.length} currently enrolled employee(s) are missing from the Avenza directory. Review onboarding groups.`);
  const users=await prisma.user.findMany({where:{tenantId,accountStatus:'ACTIVE',hrmsEmployeeId:{in:eligibleIds}},select:{id:true,managerId:true}});
  const reviewerIds=[...new Set([settings?.finalApproverId,settings?.alternateId,settings?.additionalApproverId,settings?.additionalAlternateId,...users.map(u=>u.managerId)].filter((id):id is string=>!!id))];
  const reviewers=await prisma.user.findMany({where:{tenantId,id:{in:reviewerIds},accountStatus:'ACTIVE',OR:[{hrmsEmployeeId:null},{hrmsStatus:'active'}]},select:{id:true,role:true}});
  const valid=new Set<string>();
  for(const u of reviewers)if(await eligibleExpenseReviewer({tenantId,sub:u.id,role:u.role},'travel_claim_approvals'))valid.add(u.id);
  if(settings?.additionalApproverId){
    if(!configuration.capabilities?.includes('travel-claim-additional-approval-v1'))add('additional_approval_capability','Update HRMS and synchronize configuration to support additional travel approval.');
    if(!valid.has(settings.additionalApproverId))add('additional_approver','Select an active additional reviewer with travel approval access.');
    if(users.some(u=>u.id===settings.additionalApproverId&&(!valid.has(settings.additionalAlternateId)||settings.additionalAlternateId===u.id)))add('additional_self_approval','Configure an independent alternate additional reviewer for their own claims.');
  }
  if(!valid.has(settings?.finalApproverId))add('final_approver','Select an active final approver with travel approval access.');
  if(users.some(u=>!u.managerId||u.managerId===u.id||!valid.has(u.managerId)))add('reporting_manager','Some enrolled employees need an eligible reporting manager.');
  if(users.some(u=>u.id===settings?.finalApproverId&&!valid.has(settings?.alternateId)))add('self_approval','Configure an alternate final approver for claims from the final approver.');
  const generalExpenseIssues:string[]=[];
  if(!configuration.capabilities?.includes('general-expense-approvals-v1')||!configuration.capabilities?.includes('general-expense-finance-v1'))generalExpenseIssues.push('Update HRMS to support shared expense approvals and independent expense processing.');
  if(!settings?.generalExpensesEnabled)generalExpenseIssues.push('Enable the shared sequence for general expenses in Avenza.');
  if(missing.length)generalExpenseIssues.push('Resolve missing enrolled employee mappings.');
  const expenseReviewers=new Set<string>();
  for(const u of reviewers)if(await eligibleExpenseReviewer({tenantId,sub:u.id,role:u.role},'expenses'))expenseReviewers.add(u.id);
  if(!expenseReviewers.has(settings?.finalApproverId))generalExpenseIssues.push('Configure a final approver eligible for assigned expense review.');
  if(users.some(u=>!u.managerId||u.managerId===u.id||!expenseReviewers.has(u.managerId)))generalExpenseIssues.push('Some employees need an independent reporting manager eligible for assigned expense review.');
  for(const [primary,alternate] of [[settings?.finalApproverId,settings?.alternateId],[settings?.additionalApproverId,settings?.additionalAlternateId]])if(primary&&(!expenseReviewers.has(primary)||users.some(u=>u.id===primary&&(!alternate||alternate===u.id||!expenseReviewers.has(alternate)))))generalExpenseIssues.push('Review additional/final approver permissions and independent alternates.');
  if(process.env.HRMS_PAYROLL_SYNC_ENABLED!=='true')generalExpenseIssues.push('Enable HRMS_PAYROLL_SYNC_ENABLED on the Avenza API and worker before live expense processing.');
  return {ready:issues.length===0,attendanceReady:process.env.HRMS_PAYROLL_SYNC_ENABLED==='true',issues,generalExpensesReady:generalExpenseIssues.length===0,generalExpenseIssues};
}

/** A durable lease survives worker restarts. Renewal keeps a slow directory sync exclusive. */
export async function synchronizeHrmsAutomation(tenantId:string) {
  const owner=randomUUID();
  const leased=await prisma.$queryRaw<{owner:string}[]>`INSERT INTO "HrmsAutomationLease" ("tenantId",owner,"expiresAt") VALUES (${tenantId},${owner},now()+interval '2 minutes')
    ON CONFLICT ("tenantId") DO UPDATE SET owner=EXCLUDED.owner,"expiresAt"=EXCLUDED."expiresAt" WHERE "HrmsAutomationLease"."expiresAt"<now() RETURNING owner`;
  if(!leased.length)return {busy:true};
  let lost=false;
  const heartbeat=setInterval(()=>{void prisma.$executeRaw`UPDATE "HrmsAutomationLease" SET "expiresAt"=now()+interval '2 minutes' WHERE "tenantId"=${tenantId} AND owner=${owner}`.then(count=>{if(count!==1)lost=true;}).catch(()=>{lost=true;});},30000);
  heartbeat.unref();
  try {
    const integration=await prisma.hrmsIntegration.findUnique({where:{tenantId}});
    if(!integration?.isEnabled)return {disabled:true};
    const synchronizeDirectory=()=>syncHrmsTenant(tenantId,{...integration,fieldMappings:(integration.fieldMappings??{}) as Record<string,string>,roleExceptions:(integration.roleExceptions??{}) as Record<string,unknown>});
    const legacyDirectory=async()=>{
      if(integration.syncIntervalHours>0&&Date.now()-(integration.lastSyncAt?.getTime()??0)>=integration.syncIntervalHours*3600000)await synchronizeDirectory();
    };
    const request=async(path:string,body?:unknown)=>fetch(payrollEndpoint(integration.baseUrl,path),{
      method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{authorization:`Bearer ${integration.apiKey}`,accept:'application/json',...(body?{'content-type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),
    });
    const response=await request('automation-configuration');
    if(response.status===404){await legacyDirectory();return {legacy:true};}
    if(!response.ok)throw new Error(`HRMS automation returned HTTP ${response.status}`);
    let envelope=automationEnvelope.parse(await response.json());
    if(!envelope.enabled){await legacyDirectory();return {disabled:true};}
    // Existing onboarding rules and shrink protection remain authoritative in Avenza.
    await synchronizeDirectory();
    if(lost)throw new Error('Synchronization lease lost; retrying on next run');
    const published=await publishMissingExpenseCategories(integration,envelope.configuration);
    if(published.length){
      // Catalogue changes alter the configuration hash. Never acknowledge the old envelope.
      const updated=await request('automation-configuration');
      if(!updated.ok)throw new Error(`HRMS automation returned HTTP ${updated.status} after expense category synchronization`);
      const next=automationEnvelope.parse(await updated.json());
      if(next.connectionId!==envelope.connectionId||next.version<envelope.version)throw new Error('HRMS configuration identity/version changed during expense category synchronization');
      if(!next.enabled)throw new Error('HRMS automation was disabled during synchronization; retrying on next run');
      verifyPublishedExpenseCategories(next.configuration,published);
      envelope=next;
    }
    if(lost)throw new Error('Synchronization lease lost; retrying on next run');
    const imported=await refreshPayrollConfiguration(tenantId,envelope.connectionId,null,'Automatic HRMS configuration reconciliation',
      (async()=>new Response(JSON.stringify(envelope.configuration))) as typeof fetch,{syncCatalogue:false});
    const readiness=await localReadiness(tenantId,envelope.configuration,imported.skipped);
    if(lost)throw new Error('Synchronization lease lost before acknowledgment; retrying on next run');
    const applicationUrl=process.env.WEB_URL&&/^https?:\/\//.test(process.env.WEB_URL)?new URL(process.env.WEB_URL).origin:undefined;
    const ack=await request('automation-ack',{version:envelope.version,hash:envelope.hash,readiness,...(applicationUrl?{applicationUrl}:{})});
    if(!ack.ok)throw new Error(`HRMS acknowledgment returned HTTP ${ack.status}; configuration will be checked again`);
    await prisma.hrmsPayrollConnection.update({where:{id:imported.connectionId},data:{automation:json({...envelope,readiness}),automationSyncedAt:new Date(),automationError:null}});
    if(!envelope.paused)await prisma.payrollOutbox.updateMany({where:{tenantId,connectionId:imported.connectionId,status:'held',leaseToken:null,lastErrorCode:{in:['processing_paused','activation_pending','claim_finance_posting_disabled','claim_payment_cycle_unavailable']}},data:{status:'retry',nextAttemptAt:new Date()}});
    return {synchronized:true,readiness};
  } catch(error) {
    const message=error instanceof z.ZodError?'HRMS returned incompatible automation configuration':(error as Error).message;
    await prisma.hrmsPayrollConnection.updateMany({where:{tenantId},data:{automationError:message.slice(0,1000)}});
    throw new Error(message);
  } finally {
    clearInterval(heartbeat);
    await prisma.$executeRaw`DELETE FROM "HrmsAutomationLease" WHERE "tenantId"=${tenantId} AND owner=${owner}`;
  }
}

export async function automationStatus(tenantId:string) {
  const [connections,integration]=await Promise.all([
    prisma.hrmsPayrollConnection.findMany({where:{tenantId},select:{id:true,externalId:true,mode:true,automation:true,automationError:true,automationSyncedAt:true,configurationFetchedAt:true}}),
    prisma.hrmsIntegration.findUnique({where:{tenantId},select:{baseUrl:true,isEnabled:true,apiKey:true,providerName:true}}),
  ]);
  let readiness:any=null;
  if(integration?.isEnabled&&connections.some(c=>(c.automation as any)?.enabled)){
    try{const response=await fetch(payrollEndpoint(integration.baseUrl,'readiness'),{redirect:'error',signal:AbortSignal.timeout(5000),headers:{authorization:`Bearer ${integration.apiKey}`,accept:'application/json'}});if(response.ok)readiness=await response.json();}catch{/* Last applied policy remains visible during an HRMS outage. */}
  }
  return {connections:connections.map(c=>({...c,name:integration?.providerName||'HRMS connection',hrmsReadiness:readiness?.connectionId===c.externalId?readiness:null,hrmsUrl:integration?new URL(`/attendance-integration?tab=avenza&connection=${encodeURIComponent(c.externalId)}`,integration.baseUrl).toString():null})),enabled:integration?.isEnabled===true};
}

export async function integrationReport(tenantId:string,query:Record<string,string>) {
  const {connectionId,...filters}=query;
  const [integration,connection]=await Promise.all([
    prisma.hrmsIntegration.findUnique({where:{tenantId}}),
    prisma.hrmsPayrollConnection.findFirst({where:{tenantId,id:connectionId}}),
  ]);
  if(!integration?.isEnabled||!connection)throw Object.assign(new Error('Active integration connection required'),{statusCode:404});
  const url=new URL(payrollEndpoint(integration.baseUrl,'reports'));
  for(const [k,v] of Object.entries(filters))url.searchParams.set(k,v);
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:`Bearer ${integration.apiKey}`,accept:'application/json'}});
  if(!response.ok)throw Object.assign(new Error(`HRMS report returned HTTP ${response.status}`),{statusCode:502});
  const report=await response.json() as {connectionId:string};
  if(report.connectionId!==connection.externalId)throw Object.assign(new Error('Report connection identity mismatch'),{statusCode:502});
  return report;
}
