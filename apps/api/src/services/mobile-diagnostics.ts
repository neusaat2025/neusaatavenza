import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../db.js';

export function diagnosticsPolicy(settings: unknown, userId: string) {
  const config = (settings as any)?.mobileDiagnostics;
  return { enabled: config?.enabled === true && Array.isArray(config?.pilotUserIds) && config.pilotUserIds.includes(userId), policyVersion: 1,
    timezone: validTimezone(config?.timezone), notice: 'Avenza collects limited app activity and device battery trends to improve reliability. No other-app activity or location coordinates are collected. Reports are retained for 30 days.' };
}
function validTimezone(value: unknown): string {
  try { if (typeof value === 'string') { new Intl.DateTimeFormat('en', {timeZone:value}); return value; } } catch { /* default */ }
  return 'Asia/Kolkata';
}
export const metricNames = ['observedMs','foregroundMs','backgroundMs','trackingMs','movingMs','stationaryMs','cpuMs','memoryBytes','memorySamples','locationCallbacks','accuracyGood','accuracyWeak','preciseRequests','preciseMs','serviceRestarts','serviceStarts','evidenceDependencyWait','evidenceTerminalRejected','evidenceOutsideCheckin','evidenceSequenceConflict','httpCount','httpError','httpMs','httpSlow','httpRetry','requestBytes','responseBytes','refreshCount','pendingCount','oldestPendingMs','nativePendingCount','nativeOldestPendingMs','workerMs','acknowledged','rejected','screenCachedMs','screenFreshMs','screenCachedCount','screenFreshCount','collectorMicros','localWrites','uploadAttempts','payloadBytes','httpLt250','httpLt1000','httpLt5000','httpGe5000','connectionMeasured','connectionObservations','connectionChanges','observedRecoveries','httpSuccess','httpAuth','authClassificationMeasured','httpUnauthorized','httpForbidden','routineUploadAttempts','businessUploadAttempts','retryUploadAttempts','backlogUploadAttempts','businessUploadStarts','businessUploadStartMs','businessUploadStartWithin1m','evidenceDelivery20mMeasured','evidenceDeliveryWithin20m','httpRateLimited','httpServerError','httpClientError','httpSlowSuccess','transportFailure','connectTimeout','sendTimeout','receiveTimeout','connectionFailure','dnsFailure','tlsFailure','transportUnknown','httpExecutionMs','executionCount','executionLt250','executionLt1000','executionLt5000','executionGe5000','httpPreparationMs','preparationCount','preparationLt50','preparationLt250','preparationGe250','businessDeliveryCount','businessDeliveryMs','businessDeliveryMaxMs','businessDeliveryLt1m','businessDeliveryLt15m','businessDeliveryLt6h','businessDeliveryGe6h','businessDelayUnavailable','evidenceDeliveryCount','evidenceDeliveryMs','evidenceDeliveryMaxMs','evidenceDeliveryLt1m','evidenceDeliveryLt15m','evidenceDeliveryLt6h','evidenceDeliveryGe6h','evidenceDelayUnavailable'] as const;
const counters = z.record(z.enum(metricNames), z.number().finite().min(0).max(1e15));
const battery = z.object({ at:z.string().datetime(), level:z.number().int().min(0).max(100).nullable(), charging:z.boolean(), thermal:z.number().int().min(0).max(6).nullable(), powerSave:z.boolean(), restricted:z.boolean() }).strict();
export const diagnosticBatch = z.object({ installationId:z.string().uuid(), buckets:z.array(z.object({
  id:z.string().uuid(), revision:z.number().int().positive().max(2147483647), bucketAt:z.string().datetime(), workDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/), timezone:z.string().max(80), appVersion:z.string().max(80), deviceModel:z.string().max(120), schemaVersion:z.literal(1),
  summary:z.object({ counters, networks:z.record(z.enum(['wifi','cellular','other','none','unknown']),counters).optional(), features:z.record(z.enum(['auth','field-days','visits','doctors','tour-plan','dashboard','orders','samples','mobile','other']),counters).optional(), battery:z.array(battery).max(2), interrupted:z.boolean(), examples:z.array(z.object({requestId:z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),code:z.enum(['slow','http','network','connect_timeout','send_timeout','receive_timeout','connection','dns','tls','transport_unknown'])}).strict()).max(20) }).strict()
}).strict()).min(1).max(32) }).strict();

export async function registerMobileDiagnostics(app:FastifyInstance) {
  app.get('/diagnostics/config', {preHandler:app.authenticate}, async req => {
    const tenant = await prisma.tenant.findUnique({where:{id:req.user.tenantId},select:{settings:true}});
    return diagnosticsPolicy(tenant?.settings, req.user.sub);
  });
  app.post('/diagnostics/batches', {preHandler:app.authenticate, bodyLimit:65536, config:{rateLimit:{max:12,timeWindow:'1 hour'}}}, async (req,reply) => {
    const parsed = diagnosticBatch.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({error:'invalid_diagnostics'});
    const tenant = await prisma.tenant.findUnique({where:{id:req.user.tenantId},select:{settings:true}});
    if (!diagnosticsPolicy(tenant?.settings,req.user.sub).enabled) return reply.code(403).send({error:'diagnostics_disabled'});
    const acknowledged = await prisma.$transaction(async tx => {
      const receipts = [];
      for (const b of parsed.data.buckets) {
        const at = new Date(b.bucketAt);
        if (at.getTime() < Date.now()-30*86400000 || at.getTime()>Date.now()+300000 || validTimezone(b.timezone)!==b.timezone) continue;
        const expected = new Intl.DateTimeFormat('en-CA',{timeZone:b.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(at);
        if (b.workDate!==expected) continue;
        const id = createHash('sha256').update([req.user.tenantId,req.user.sub,parsed.data.installationId,b.id].join(':')).digest('hex');
        await tx.$executeRaw`INSERT INTO "MobileDiagnosticBucket" ("id","tenantId","userId","installationId","bucketAt","workDate","timezone","revision","appVersion","deviceModel","schemaVersion","summary")
          VALUES (${id},${req.user.tenantId},${req.user.sub},${parsed.data.installationId},${at},${b.workDate},${b.timezone},${b.revision},${b.appVersion},${b.deviceModel},${b.schemaVersion},${JSON.stringify(b.summary)}::jsonb)
          ON CONFLICT ("id") DO UPDATE SET "revision"=EXCLUDED."revision", "summary"=EXCLUDED."summary", "receivedAt"=CURRENT_TIMESTAMP
          WHERE "MobileDiagnosticBucket"."revision" < EXCLUDED."revision"`;
        receipts.push({id:b.id,revision:b.revision});
      }
      return receipts;
    });
    return {acknowledged};
  });
}
