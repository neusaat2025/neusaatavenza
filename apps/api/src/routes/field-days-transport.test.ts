import Fastify from 'fastify';
import jwt from '@fastify/jwt';
import {beforeEach, expect, it, vi} from 'vitest';
const {db,start}=vi.hoisted(()=>({db:{tenant:{findUnique:vi.fn()},fieldDaySession:{findFirst:vi.fn()}},start:vi.fn()}));
vi.mock('../db.js',()=>({prisma:db}));
vi.mock('../services/payroll/field-evidence.js',()=>({acceptFieldEvidence:vi.fn()}));
vi.mock('../lib/access-control.js',()=>({assertOperationalRepVisible:vi.fn(),operationalVisibleRepScope:vi.fn()}));
vi.mock('../services/field-day.service.js',()=>({FieldDayService:{start},FIELD_DAY_POLICY:{maxBatchSize:100},summariseSegments:()=>({}),workDateFor:vi.fn(),FieldDayActionError:class extends Error{}}));
const {fieldDayRoutes}=await import('./field-days.js');
beforeEach(()=>{
  vi.resetAllMocks();
  db.tenant.findUnique.mockResolvedValue({settings:{fieldTransport:{enabled:true,pilotUserIds:['rep'],stationaryUserIds:[]}}});
  start.mockResolvedValue({id:'day',segments:[]});
});
async function app() {
  const server=Fastify();
  const auth=async (req:any)=>{req.user={tenantId:'tenant',sub:'rep',role:'mr'};};
  server.decorate('authenticate',auth);server.decorate('requireRole',()=>auth);
  await server.register(jwt,{secret:'transport-regression-test-only-secret'});
  await server.register(fieldDayRoutes,{prefix:'/field-days'});
  return server;
}
const payload={clientMutationId:'mutation-123',selfieId:'selfie',evidence:{lat:12,lng:77,accuracy:10,capturedAt:'2026-11-11T05:00:00.000Z'}};
it('keeps legacy config shape and negotiates the pilot explicitly',async()=>{
  const server=await app();try {
    expect((await server.inject('/field-days/config')).json()).not.toHaveProperty('transportPolicy');
    expect((await server.inject('/field-days/config?transportCapability=field_transport_v1')).json()).toMatchObject({transportPolicy:{mode:'batch_15m',stationaryPilot:false},managerPollSeconds:300});
  } finally {await server.close();}
});
it('chooses snapshots on the server and ignores client-supplied policy objects',async()=>{
  const server=await app();try {
    await server.inject({method:'POST',url:'/field-days/start',payload:{...payload,transportPolicy:{mode:'batch_15m'}}});
    expect(start.mock.calls[0]![0].transportPolicy).toBeUndefined();
    await server.inject({method:'POST',url:'/field-days/start',payload:{...payload,transportCapability:'field_transport_v1'}});
    expect(start.mock.calls[1]![0]).toMatchObject({tenantId:'tenant',mrId:'rep',transportPolicy:{mode:'batch_15m'}});
  } finally {await server.close();}
});
it('rollback returns legacy scheduling without deleting session or evidence data',async()=>{
  db.tenant.findUnique.mockResolvedValue({settings:{fieldTransport:{enabled:false,pilotUserIds:['rep']}}});
  const server=await app();try {
    expect((await server.inject('/field-days/config?transportCapability=field_transport_v1')).json()).toMatchObject({transportPolicy:{mode:'legacy'},managerPollSeconds:30});
    expect(start).not.toHaveBeenCalled();
  } finally {await server.close();}
});
it('does not renew another employee’s evidence credential',async()=>{
  db.fieldDaySession.findFirst.mockResolvedValue(null);
  const server=await app();try {
    expect((await server.inject('/field-days/other/evidence-credential')).statusCode).toBe(404);
    expect(db.fieldDaySession.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{id:'other',tenantId:'tenant',mrId:'rep'}}));
  } finally {await server.close();}
});
