import {dailyDiagnosticReports,connectionReport,compareDiagnosticVersions} from '../services/mobile-diagnostic-report.js';
import { prisma } from '../db.js';
const args=process.argv.slice(2);
function option(key:string) { const i=args.indexOf(key);return i<0?undefined:args[i+1]; }
const tenant=option('--tenant');
const days=Number(option('--days') ?? 7);
if(!tenant || !Number.isInteger(days) || days<1 || days>30) throw new Error('--tenant and --days 1..30 required');
try {
 const email=option('--email'),id=option('--user-id'),name=option('--name');
 const compare=args.includes('--compare-versions');
 if(!email && !id && !name && !compare) throw new Error('Choose --email, --user-id, --name or --compare-versions');
 const users=await prisma.user.findMany({where:{tenantId:tenant,...(email?{email}:id?{id}:name?{name:{contains:name,mode:'insensitive' as const}}:{})},select:{id:true,name:true,email:true}});
 if(name && users.length!==1) { console.log(JSON.stringify({candidates:users},null,2)); }
 else {
 const rows=await prisma.mobileDiagnosticBucket.findMany({where:{tenantId:tenant,userId:{in:users.map(u=>u.id)},bucketAt:{gte:new Date(Date.now()-days*86400000)}},orderBy:{bucketAt:'asc'},take:20001});
 if(rows.length>20000) throw new Error('Report too large; narrow employee/date selection');
 const previous=new Map<string,{at:number,level:number,charging:boolean}>();
 const bucketRows=rows.map(row=>{
   const user=users.find(u=>u.id===row.userId)!;
   const summary=row.summary as any,c=summary.counters;
   let observedDrop=0, unpluggedMs=0;
   const battery=summary.battery as Array<{at:string,level:number|null,charging:boolean}>;
   const key=`${row.userId}:${row.installationId}:${row.workDate}`;
   for(const b of battery){const at=Date.parse(b.at),before=previous.get(key);if(b.level!==null){if(before && !before.charging && !b.charging && at>before.at && at-before.at<=20*60000 && b.level<=before.level){observedDrop+=before.level-b.level;unpluggedMs+=at-before.at;}previous.set(key,{at,level:b.level,charging:b.charging});}}
   return {name:user.name,email:user.email,userId:user.id,installation:row.installationId,date:row.workDate,version:row.appVersion,device:row.deviceModel,received:row.receivedAt.toISOString(),observedHours:(c.observedMs??0)/3600000,trackingHours:(c.trackingMs??0)/3600000,cpuSeconds:(c.cpuMs??0)/1000,http:c.httpCount??0,errors:c.httpError??0,slow:c.httpSlow??0,queue:c.pendingCount??null,nativeQueue:c.nativePendingCount??null,interrupted:summary.interrupted,observedDeviceDropPercentagePoints:observedDrop,observedUnpluggedHours:unpluggedMs/3600000,memoryAverageMB:c.memorySamples?c.memoryBytes/c.memorySamples/1048576:null,locationCallbacks:c.locationCallbacks??0,restarts:c.serviceRestarts??0,oldestPendingMinutes:c.nativeOldestPendingMs===undefined?null:c.nativeOldestPendingMs/60000,foregroundHours:(c.foregroundMs??0)/3600000,backgroundHours:(c.backgroundMs??0)/3600000,metrics:JSON.stringify(c),features:JSON.stringify(summary.features??{}),battery:JSON.stringify(summary.battery),...connectionReport(c,summary.networks??{}),correlationExamples:JSON.stringify(summary.examples??[]),flags:[summary.interrupted?'partial observations':'',c.serviceRestarts?'tracking restarts observed':'',c.httpError?'request failures observed':''].filter(Boolean).join('; ')};
 });
 const grouped:Record<string,any>[]=args.includes('--buckets')?bucketRows:dailyDiagnosticReports(bucketRows);
 const result=compare?compareDiagnosticVersions(grouped):grouped;
 if(option('--format')==='csv') {
   const keys=Object.keys(result[0]??{name:'',email:'',date:''});
   const cell=(v:unknown)=>{const text=typeof v==='object' && v!==null?JSON.stringify(v):String(v??'');return '"'+(/^[=+@\-\t\r]/.test(text)?"'":'')+text.replaceAll('"','""')+'"';};
   console.log(keys.join(','));for(const row of result)console.log(keys.map(k=>cell((row as any)[k])).join(','));
 } else if(compare) {
   console.log(JSON.stringify({notice:'Descriptive comparison only; usage and coverage differ. HTTP execution includes transport, server processing and decoding; it is not pure network latency. No per-feature battery attribution.',groups:result},null,2));
 } else console.log(JSON.stringify({notice:'No report received is not proof of no usage. Battery is device-wide; observations are partial. HTTP timings are not pure network latency. Delivery delays include offline time, dependencies and scheduling.',employees:users.map(u=>({...u,state:rows.some(r=>r.userId===u.id)?'received activity':'no report received'})),rows:result},null,2));
 }
} finally {await prisma.$disconnect();}
