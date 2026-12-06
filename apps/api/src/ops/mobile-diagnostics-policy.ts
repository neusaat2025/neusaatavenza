import {prisma} from '../db.js';
import {Prisma} from '@prisma/client';
const args=process.argv.slice(2);
const value=(key:string)=>{const i=args.indexOf(key);return i<0?undefined:args[i+1];};
const tenantId=value('--tenant');
if(!tenantId)throw new Error('--tenant required');
const ids=(value('--users')??'').split(',').map(v=>v.trim()).filter(Boolean);
const enabled=args.includes('--enable');
if(enabled && (!ids.length || ids.length>20))throw new Error('--enable requires --users with 1..20 pilot user IDs');
if(!enabled && !args.includes('--disable'))throw new Error('Choose --enable or --disable');
const timezone=value('--timezone')??'Asia/Kolkata';new Intl.DateTimeFormat('en',{timeZone:timezone});
try {
 const valid=await prisma.user.count({where:{tenantId,id:{in:ids}}});
 if(valid!==new Set(ids).size)throw new Error('Pilot user IDs must belong to this tenant');
 const policy={enabled,pilotUserIds:[...new Set(ids)],timezone,policyVersion:1};
 console.log(JSON.stringify({tenantId,policy,apply:args.includes('--apply')},null,2));
 if(args.includes('--apply'))await prisma.$transaction(async tx=>{
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), 2910)`;
  const tenant=await tx.tenant.findUniqueOrThrow({where:{id:tenantId},select:{settings:true}});
  const settings=(tenant.settings??{}) as Prisma.JsonObject;
  await tx.tenant.update({where:{id:tenantId},data:{settings:{...settings,mobileDiagnostics:policy}}});
  await tx.auditLog.create({data:{tenantId,action:'mobile_diagnostics_policy_updated',entityType:'Tenant',entityId:tenantId,diff:{mobileDiagnostics:policy}}});
 });
} finally {await prisma.$disconnect();}
