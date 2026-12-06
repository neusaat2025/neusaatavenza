import type { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { permissionFor } from '../../routes/rbac.js';
import { sendPushToUser, type PushOutcome } from '../push.service.js';

type Event = { id:string; tenantId:string; userId:string; type:string; entityId:string; title:string; body:string; adminOnly:boolean;deepLink?:string };
/** Preparation is an operational diagnostic, not an approval or payment event.
 * Recognize legacy titles too so already queued notifications stop on deployment. */
export function isPreparationDiagnostic(event: Pick<Event, 'adminOnly' | 'type' | 'title'>) {
  return event.adminOnly && (
    ['hrms.payroll.preparation.failure', 'hrms.payroll.preparation.recovered'].includes(event.type)
    || (['hrms.payroll.failure', 'hrms.payroll.recovered'].includes(event.type)
      && ['HRMS source preparation recovered', 'HRMS source preparation needs attention'].includes(event.title))
  );
}
/** One stable ID backs the web alert, durable mobile inbox and FCM retry. */
export async function recordPayrollNotification(tx: Prisma.TransactionClient, event: Event) {
  const deepLink = event.deepLink ?? (event.adminOnly ? '/settings/integrations/payroll' : '/expenses');
  const diagnostic = isPreparationDiagnostic(event);
  await tx.payrollNotificationEvent.upsert({where:{id:event.id},update:{},create:{...event,deepLink,
    ...(diagnostic ? {deliveredAt:new Date(),lastError:'technical_preparation_inbox_only'} : {})}});
  await tx.alert.upsert({where:{id:event.id},update:{},create:{id:event.id,tenantId:event.tenantId,userId:event.userId,
    type:event.type,entityId:event.entityId,title:event.title,body:event.body,
    severity:event.type.endsWith('failure') || event.type.endsWith('rejected') ? 'warning' : 'info'}});
  await (tx as any).notification?.upsert({
    where:{tenantId_userId_dedupeKey:{tenantId:event.tenantId,userId:event.userId,dedupeKey:`payroll-event:${event.id}`}},
    create:{id:event.id,tenantId:event.tenantId,userId:event.userId,type:event.type,category:event.adminOnly?'general':'approval',
      severity:event.type.endsWith('failure') || event.type.endsWith('rejected') ? 'warning' : 'info',
      title:event.title,body:event.body,deepLink,sourceType:'payroll',sourceEntityId:event.entityId,
      dedupeKey:`payroll-event:${event.id}`,pushRequired:false,pushStatus:diagnostic?'not_required':'delegated'},update:{},
  });
}
export function payrollPushUpdate(outcome:PushOutcome, attempts:number, now=new Date()) {
  const done = (outcome.sent > 0 && outcome.failed === 0) || outcome.skipped === 'preference_off';
  return {attempts:{increment:1},deliveredAt:done ? now : null,
    nextAttemptAt:new Date(+now+(outcome.skipped==='quiet_hours' ? 60 : Math.min(360,2**Math.min(attempts,8)))*60000),
    lastError:done ? null : outcome.skipped ?? (outcome.failed ? 'push_delivery_failed' : 'push_unavailable')};
}
export async function deliverPayrollNotifications() {
  const events = await prisma.payrollNotificationEvent.findMany({where:{deliveredAt:null,nextAttemptAt:{lte:new Date()}},orderBy:{nextAttemptAt:'asc'},take:100});
  for (const event of events) {
    try {
      await prisma.$transaction(async tx=>{
        const lock=await tx.$queryRaw<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(hashtext(${event.id})) AS locked`;
        if (!lock[0]?.locked) return;
        const current=await tx.payrollNotificationEvent.findUnique({where:{id:event.id}});
        if (!current || current.deliveredAt || current.nextAttemptAt>new Date()) return;
        if (isPreparationDiagnostic(current)) {
          // deliveredAt is the existing dispatch completion marker; no push is sent.
          await tx.payrollNotificationEvent.update({where:{id:current.id},data:{
            deliveredAt:new Date(),lastError:'technical_preparation_inbox_only'}});
          await (tx as any).notification?.updateMany({where:{id:current.id,tenantId:current.tenantId,userId:current.userId},data:{
            pushRequired:false,pushStatus:'cancelled',pushLastError:'technical_preparation_inbox_only'}});
          return;
        }
        const user=await tx.user.findFirst({where:{id:current.userId,tenantId:current.tenantId,accountStatus:'ACTIVE'}});
        const eligible=!!user && (!user.hrmsEmployeeId || user.hrmsStatus==='active') && (!current.adminOnly || (['admin','super_admin'].includes(user.role) && await permissionFor(current.tenantId,user.role,'integrations')==='full'));
        if (!eligible) {
          await tx.payrollNotificationEvent.update({where:{id:current.id},data:{deliveredAt:new Date(),lastError:'recipient_no_longer_authorized'}});
          return;
        }
        const outcome=await sendPushToUser({tenantId:current.tenantId,userId:current.userId,title:current.title,body:current.body,
          category:current.adminOnly ? 'general' : 'approval',route:current.deepLink,entityType:'payroll',entityId:current.entityId,eventId:current.id,notificationId:current.id});
        const delivery=payrollPushUpdate(outcome,current.attempts);
        await tx.payrollNotificationEvent.update({where:{id:current.id},data:delivery});
        const pushDone=outcome.sent>0 || outcome.skipped==='preference_off';
        await (tx as any).notification?.updateMany({where:{id:current.id,tenantId:current.tenantId,userId:current.userId},data:{
          pushAttempts:{increment:1},pushStatus:pushDone?'delivered':'retry',pushDeliveredAt:pushDone?new Date():null,
          nextPushAt:delivery.nextAttemptAt,pushLastError:pushDone?null:outcome.error ?? outcome.skipped ?? 'Push delivery failed'}});
      },{timeout:30000});
    } catch {
      // A broken record or unavailable push transport cannot abort other events.
      await prisma.payrollNotificationEvent.updateMany({where:{id:event.id,deliveredAt:null},data:{nextAttemptAt:new Date(Date.now()+60000),lastError:'notification_attempt_failed'}}).catch(()=>{});
    }
  }
}
