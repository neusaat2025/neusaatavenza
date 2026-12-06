/** Aggregate observed buckets without adding queue gauges or inventing coverage. */
export function dailyDiagnosticReports(rows:Record<string,any>[]):Record<string,any>[] {
 const groups=new Map<string,Record<string,any>>();
 const sums=['observedHours','trackingHours','cpuSeconds','http','errors','slow','locationCallbacks','restarts','foregroundHours','backgroundHours','observedDeviceDropPercentagePoints','observedUnpluggedHours'];
 const gauges=new Set(['pendingCount','oldestPendingMs','nativePendingCount','nativeOldestPendingMs']);
 for(const row of rows){
  const key=JSON.stringify([row.userId,row.installation,row.date,row.version]);
  let group=groups.get(key);
  if(!group){group={...row,bucketCount:0,metrics:'{}',features:'{}',networks:'{}',correlationExamples:'[]',battery:'[]',flags:'',interrupted:false};for(const field of sums)group[field]=0;groups.set(key,group);}
  group.bucketCount++;
  for(const field of sums)group[field]+=Number(row[field]??0);
  for(const field of ['queue','nativeQueue','oldestPendingMinutes'])if(row[field]!=null)group[field]=row[field];
  if(row.received>group.received)group.received=row.received;
  group.interrupted ||= row.interrupted;
  group.flags=[...new Set([...String(group.flags).split('; '),...String(row.flags).split('; ')].filter(Boolean))].join('; ');
  const counters=JSON.parse(group.metrics);for(const [metric,value] of Object.entries(JSON.parse(row.metrics??'{}')))counters[metric]=gauges.has(metric)?value:metric.endsWith('DeliveryMaxMs')?Math.max(counters[metric]??0,Number(value)):Number(counters[metric]??0)+Number(value);
  group.metrics=JSON.stringify(counters);
  group.memoryAverageMB=counters.memorySamples?counters.memoryBytes/counters.memorySamples/1048576:null;
  const features=JSON.parse(group.features);for(const [feature,values] of Object.entries(JSON.parse(row.features??'{}'))){features[feature]??={};for(const [metric,value] of Object.entries(values as object))features[feature][metric]=metric.endsWith('DeliveryMaxMs')?Math.max(features[feature][metric]??0,Number(value)):(features[feature][metric]??0)+Number(value);}
  group.features=JSON.stringify(features);
  group.networks=JSON.stringify(mergeNetworkMetrics(JSON.parse(group.networks??'{}'),JSON.parse(row.networks??'{}')));
  const examples=[...JSON.parse(group.correlationExamples??'[]'),...JSON.parse(row.correlationExamples??'[]')];
  group.correlationExamples=JSON.stringify([...new Map(examples.map((e:any)=>[e.requestId+':'+e.code,e])).values()].slice(0,20));
  group.battery=JSON.stringify([...JSON.parse(group.battery),...JSON.parse(row.battery??'[]')]);
 }
 return [...groups.values()].map(row=>({...row,...connectionReport(JSON.parse(row.metrics),JSON.parse(row.networks??'{}'))}));
}

type Counters = Record<string,number>;
export function mergeNetworkMetrics(target:Record<string,Counters>,source:Record<string,Counters>) {
 for(const [network,values] of Object.entries(source)){
  target[network]??={};for(const [key,value] of Object.entries(values))target[network][key]=(target[network][key]??0)+value;
 }
 return target;
}

/** New measurements remain unavailable for older clients, never implied zero. */
export function connectionReport(c:Counters,networks:Record<string,Counters>={}) {
 const measured=c.connectionMeasured!==undefined;
 const histogram=(prefix:string,bins:string[])=>Object.fromEntries(bins.map(bin=>[bin,c[prefix+bin]??0]));
 const delivery=(kind:string)=>c[kind+'DeliveryCount']!==undefined?{
  count:c[kind+'DeliveryCount'],meanMs:c[kind+'DeliveryMs']!/c[kind+'DeliveryCount']!,
  maxMs:c[kind+'DeliveryMaxMs'],histogram:histogram(kind+'Delivery',['Lt1m','Lt15m','Lt6h','Ge6h']),
  unavailable:c[kind+'DelayUnavailable']??0,
 }:c[kind+'DelayUnavailable']?{unavailable:c[kind+'DelayUnavailable']}:null;
 return {
  connectionMeasurements:measured?c.connectionMeasured:null,
  transportFailures:measured?c.transportFailure??0:null,
  timeouts:measured?(c.connectTimeout??0)+(c.sendTimeout??0)+(c.receiveTimeout??0):null,
  serverErrors:measured?c.httpServerError??0:null,
  rateLimited:measured?c.httpRateLimited??0:null,
  evidenceWithin20MinutesPercent:c.evidenceDelivery20mMeasured ? 100*(c.evidenceDeliveryWithin20m??0)/c.evidenceDelivery20mMeasured : null,
  businessUploadWithin1MinutePercent:c.businessUploadStarts ? 100*(c.businessUploadStartWithin1m??0)/c.businessUploadStarts : null,
  routineUploadAttempts:c.routineUploadAttempts??null,
  unauthorizedResponses:c.authClassificationMeasured?c.httpUnauthorized??0:null,
  forbiddenResponses:c.authClassificationMeasured?c.httpForbidden??0:null,
  authenticationErrors:measured?c.httpAuth??0:null,
  connectionChanges:c.connectionObservations!==undefined?c.connectionChanges??0:null,
  observedRecoveries:measured?c.observedRecoveries??0:null,
  executionTiming:c.executionCount?JSON.stringify({count:c.executionCount,meanMs:c.httpExecutionMs!/c.executionCount,histogram:histogram('execution',['Lt250','Lt1000','Lt5000','Ge5000'])}):null,
  preparationTiming:c.preparationCount?JSON.stringify({count:c.preparationCount,meanMs:c.httpPreparationMs!/c.preparationCount,histogram:histogram('preparation',['Lt50','Lt250','Ge250'])}):null,
  businessDelivery:delivery('business')?JSON.stringify(delivery('business')):null,evidenceDelivery:delivery('evidence')?JSON.stringify(delivery('evidence')):null,
  networks:JSON.stringify(networks),
  connectionFlags:[c.transportFailure?'transport failures observed':'',c.httpServerError?'server errors observed':'',c.httpSlowSuccess?'successful requests were slow':'',!measured?'connection measurements unavailable':''].filter(Boolean).join('; '),
 };
}

export function compareDiagnosticVersions(rows:Record<string,any>[]) {
 const groups=new Map<string,Record<string,any>>();
 for(const row of rows) {
  const key=JSON.stringify([row.device,row.version]);
  const g=groups.get(key)??{device:row.device,version:row.version,buckets:0,observedHours:0,trackingHours:0,cpuSeconds:0,http:0,errors:0,metrics:{},networks:{}};
  for(const field of ['observedHours','trackingHours','cpuSeconds','http','errors'])g[field]+=Number(row[field]??0);
  g.buckets+=Number(row.bucketCount??1);
  for(const [metric,value] of Object.entries(JSON.parse(row.metrics??'{}'))){
   if(metric.endsWith('DeliveryMaxMs')) g.metrics[metric]=Math.max(g.metrics[metric]??0,Number(value));
   else if(!['pendingCount','oldestPendingMs','nativePendingCount','nativeOldestPendingMs'].includes(metric))g.metrics[metric]=(g.metrics[metric]??0)+Number(value);
  }
  mergeNetworkMetrics(g.networks,JSON.parse(row.networks??'{}'));groups.set(key,g);
 }
 return [...groups.values()].map(g=>({...g,...connectionReport(g.metrics,g.networks)}));
}
