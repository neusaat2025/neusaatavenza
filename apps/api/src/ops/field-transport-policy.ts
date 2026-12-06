import { prisma } from '../db.js';
import { Prisma } from '@prisma/client';
const args = process.argv.slice(2);
const value = (key: string) => { const i=args.indexOf(key); return i<0 ? undefined : args[i+1]; };
const tenantId=value('--tenant');
if (!tenantId) throw new Error('--tenant required');
const ids=[...new Set((value('--users')??'').split(',').filter(Boolean))];
const stationary=[...new Set((value('--stationary-users')??'').split(',').filter(Boolean))];
const enabled=args.includes('--enable');
if (enabled === args.includes('--rollback')) throw new Error('Choose --enable or --rollback');
if (enabled && !ids.length) throw new Error('--enable requires explicit --users IDs');
if (stationary.some(id=>!ids.includes(id))) throw new Error('Stationary pilot must be a subset of batching pilot');
const reason=value('--reason');
if (args.includes('--apply') && !reason?.trim()) throw new Error('--apply requires --reason');
try {
  const users=await prisma.user.findMany({where:{tenantId,id:{in:ids}},select:{id:true,name:true}});
  if (users.length!==ids.length) throw new Error('Every pilot employee must belong to this tenant');
  const policy={version:1,enabled,pilotUserIds:enabled?ids:[],stationaryUserIds:enabled?stationary:[]};
  const tenant=await prisma.tenant.findUniqueOrThrow({where:{id:tenantId},select:{settings:true}});
  console.log(JSON.stringify({tenantId,users,previous:(tenant.settings as Prisma.JsonObject)?.fieldTransport??null,proposed:policy,apply:args.includes('--apply')},null,2));
  if(args.includes('--apply')) await prisma.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), 2911)`;
    const current=await tx.tenant.findUniqueOrThrow({where:{id:tenantId},select:{settings:true}});
    const settings=(current.settings??{}) as Prisma.JsonObject;
    await tx.tenant.update({where:{id:tenantId},data:{settings:{...settings,fieldTransport:policy}}});
    await tx.auditLog.create({data:{tenantId,action:'field_transport_policy_updated',entityType:'Tenant',entityId:tenantId,
      diff:{before:settings.fieldTransport??null,after:policy,reason:reason!,operator:process.env.USER??process.env.USERNAME??'docker-ops'}}});
  });
} finally { await prisma.$disconnect(); }
