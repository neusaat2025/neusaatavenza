import Fastify from 'fastify';
import {describe,it,expect,vi,beforeEach} from 'vitest';
const db=vi.hoisted(()=>({tenant:{findUnique:vi.fn()},$transaction:vi.fn(),$executeRaw:vi.fn()}));
vi.mock('../db.js',()=>({prisma:db}));
import {diagnosticsPolicy,diagnosticBatch,registerMobileDiagnostics} from './mobile-diagnostics.js';
const id='11111111-1111-4111-8111-111111111111';
function batch(){const now=new Date();return {installationId:id,buckets:[{id,revision:1,bucketAt:now.toISOString(),workDate:new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(now),timezone:'Asia/Kolkata',appVersion:'1.0',deviceModel:'Samsung',schemaVersion:1,summary:{counters:{httpCount:2},battery:[],interrupted:true,examples:[]}}]};}
beforeEach(()=>{vi.clearAllMocks();db.tenant.findUnique.mockResolvedValue({settings:{mobileDiagnostics:{enabled:true,pilotUserIds:['u']}}});db.$transaction.mockImplementation(async f=>f(db));});
describe('mobile diagnostics',()=>{
 it('accepts additive connection summaries but rejects unbounded labels and private fields',()=>{
  const b:any=batch();
  b.buckets[0].summary.networks={wifi:{connectionMeasured:2,httpSuccess:1,receiveTimeout:1}};
  b.buckets[0].summary.counters={httpCount:2,connectionMeasured:2,businessDeliveryMaxMs:1000,serviceStarts:1,evidenceDependencyWait:2,evidenceTerminalRejected:1,evidenceOutsideCheckin:1,evidenceSequenceConflict:0};
  b.buckets[0].summary.examples=[{requestId:'req-safe',code:'receive_timeout'}];
  expect(diagnosticBatch.safeParse(b).success).toBe(true);
  b.buckets[0].summary.networks['hotspot-name']={httpCount:1};
  expect(diagnosticBatch.safeParse(b).success).toBe(false);
  delete b.buckets[0].summary.networks['hotspot-name'];
  b.buckets[0].summary.examples[0].message='private exception';
  expect(diagnosticBatch.safeParse(b).success).toBe(false);
 });
 it('requires explicit pilot membership and defaults disabled',()=>{
  expect(diagnosticsPolicy({},'u').enabled).toBe(false);
  expect(diagnosticsPolicy({mobileDiagnostics:{enabled:true,pilotUserIds:['other']}},'u').enabled).toBe(false);
  expect(diagnosticsPolicy({mobileDiagnostics:{enabled:true,pilotUserIds:['u']}},'u').enabled).toBe(true);
 });
 it('rejects personal fields, arbitrary metrics, invalid counts and excess examples',()=>{
  const b:any=batch();b.buckets[0].summary.coordinates=[1,2];expect(diagnosticBatch.safeParse(b).success).toBe(false);
  delete b.buckets[0].summary.coordinates;b.buckets[0].summary.counters={email:1};expect(diagnosticBatch.safeParse(b).success).toBe(false);
  b.buckets[0].summary.counters={httpCount:-1};expect(diagnosticBatch.safeParse(b).success).toBe(false);
  b.buckets[0].summary.counters={httpCount:1};b.buckets[0].summary.examples=Array(21).fill({requestId:'req-1',code:'http'});expect(diagnosticBatch.safeParse(b).success).toBe(false);
 });
 it('derives ownership from auth and returns exact receipts with monotonic SQL',async()=>{
  const app=Fastify();app.decorate('authenticate',async(req:any)=>{req.user={tenantId:'t',sub:'u'};});await registerMobileDiagnostics(app);
  const b=batch();const r=await app.inject({method:'POST',url:'/diagnostics/batches',payload:b});expect(r.statusCode).toBe(200);expect(r.json().acknowledged).toEqual([{id,revision:1}]);
  const call=db.$executeRaw.mock.calls[0]!;expect(call[0].join('')).toContain('"revision" < EXCLUDED."revision"');expect(call).toContain('t');expect(call).toContain('u');
  const other:any=batch();other.userId='another';expect((await app.inject({method:'POST',url:'/diagnostics/batches',payload:other})).statusCode).toBe(400);
  await app.close();
 });
 it('rejects disabled pilots without writing',async()=>{
  db.tenant.findUnique.mockResolvedValue({settings:{}});const app=Fastify();app.decorate('authenticate',async(req:any)=>{req.user={tenantId:'t',sub:'u'};});await registerMobileDiagnostics(app);
  expect((await app.inject({method:'POST',url:'/diagnostics/batches',payload:batch()})).statusCode).toBe(403);expect(db.$transaction).not.toHaveBeenCalled();await app.close();
 });
 it('rejects oversized batches before database writes',async()=>{
  const app=Fastify();app.decorate('authenticate',async(req:any)=>{req.user={tenantId:'t',sub:'u'};});await registerMobileDiagnostics(app);
  const b:any=batch();b.buckets[0].summary.examples=Array(20).fill({requestId:'r'.repeat(100),code:'http'});
  b.buckets=Array(32).fill(b.buckets[0]);
  expect((await app.inject({method:'POST',url:'/diagnostics/batches',payload:b})).statusCode).toBe(413);
  expect(db.$executeRaw).not.toHaveBeenCalled();await app.close();
 });
 it('does not acknowledge expired or future evidence',async()=>{
  const app=Fastify();app.decorate('authenticate',async(req:any)=>{req.user={tenantId:'t',sub:'u'};});await registerMobileDiagnostics(app);
  const b=batch();b.buckets[0]!.bucketAt=new Date(Date.now()-31*86400000).toISOString();const r=await app.inject({method:'POST',url:'/diagnostics/batches',payload:b});expect(r.json().acknowledged).toEqual([]);expect(db.$executeRaw).not.toHaveBeenCalled();await app.close();
 });
});
