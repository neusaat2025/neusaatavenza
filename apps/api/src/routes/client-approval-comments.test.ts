import Fastify from 'fastify';
import {z} from 'zod';
import {beforeEach,expect,it,vi} from 'vitest';
import type {AuthContext} from '../lib/access-control.js';
const {db,permission,descendant}=vi.hoisted(()=>{
  const table=()=>({findFirst:vi.fn(),findUnique:vi.fn(),updateMany:vi.fn()});
  return {db:{$transaction:vi.fn(),user:{findFirst:vi.fn(),findMany:vi.fn()},
    clientChangeRequest:{findFirst:vi.fn(),update:vi.fn()},territory:{findFirst:vi.fn()},
    doctor:table(),chemist:table(),stockist:table(),farm:table(),
    approvalStep:{create:vi.fn()},mobileSyncChange:{create:vi.fn()},
    clientChangeEvent:{create:vi.fn()},alert:{create:vi.fn()},tenant:{findUnique:vi.fn()}},permission:vi.fn(),descendant:vi.fn()};
});
vi.mock('../db.js',()=>({prisma:db}));
vi.mock('./rbac.js',()=>({permissionFor:permission,accessAtLeast:(actual:string,required:string)=>['none','read','write','full'].indexOf(actual)>=['none','read','write','full'].indexOf(required)}));
vi.mock('../lib/access-control.js',()=>({writableTerritoryIds:async()=>null}));
vi.mock('../services/reporting-approval.service.js',()=>({canReviewDescendant:descendant,closeApprovalNotifications:vi.fn(),reportingApprovalSubjects:vi.fn()}));
vi.mock('../services/client-org-placement.service.js',()=>({preparePlacement:vi.fn(),materializePlacementDetailed:vi.fn()}));
vi.mock('../services/client-import.routes.js',()=>({registerClientImport:vi.fn()}));
vi.mock('../services/client-change-delivery.service.js',()=>({reconcileClientApprovals:vi.fn()}));
vi.mock('../queues.js',()=>({notificationsQueue:{add:vi.fn().mockResolvedValue(undefined)}}));
import {clientChangeRoutes} from './client-change-requests.js';
import {decide,registerClientWrites,type ClientType} from '../services/client-changes.service.js';
let actor:AuthContext={tenantId:'tenant',sub:'manager',role:'manager'};
const request={id:'request',tenantId:'tenant',clientType:'doctor',operation:'update',entityId:'client',
  submitterId:'rep',currentApproverId:'manager',status:'pending',revision:2,baseVersion:1,
  proposed:{name:'Updated client',territoryId:'hq'},original:{}};
beforeEach(()=>{
  vi.resetAllMocks();actor={tenantId:'tenant',sub:'manager',role:'manager'};
  db.$transaction.mockImplementation(task=>task(db));
  permission.mockImplementation(async (_tenant,role)=>role==='admin'?'full':'write');
  descendant.mockResolvedValue(false);
  db.user.findFirst.mockImplementation(async args=>({id:args.where.id,role:args.where.id==='rep'?'mr':actor.role}));
  db.user.findMany.mockResolvedValue([]);
  db.territory.findFirst.mockResolvedValue({id:'hq',name:'Headquarter'});
  db.tenant.findUnique.mockResolvedValue({settings:{}});
  db.clientChangeRequest.findFirst.mockResolvedValue({...request});
  db.clientChangeRequest.update.mockImplementation(async args=>({...request,...args.data}));
  for(const type of ['doctor','chemist','stockist','farm'] as const) {
    db[type].findFirst.mockResolvedValue({id:'client',masterVersion:1,territoryId:'hq'});
    db[type].findUnique.mockResolvedValue({id:'client',masterVersion:2});
    db[type].updateMany.mockResolvedValue({count:1});
    registerClientWrites({addHook:vi.fn(),requirePermission:vi.fn(),post:vi.fn(),patch:vi.fn()} as any,
      {type,create:z.object({name:z.string(),territoryId:z.string()}),update:z.object({name:z.string(),territoryId:z.string()}),clean:v=>v});
  }
});
async function send(action:string,body:Record<string,unknown>) {
  const app=Fastify();app.decorate('authenticate',async(req:any)=>{req.user=actor;});
  await app.register(clientChangeRoutes,{prefix:'/client-change-requests'});
  try {return await app.inject({method:'POST',url:`/client-change-requests/request/${action}`,payload:{revision:2,...body}});}
  finally {await app.close();}
}
for(const type of ['doctor','chemist','stockist','farm'] as ClientType[]) {
  it.each(['assigned manager','ancestor manager','administrator'])(`${type}: %s can approve without a comment through the actual API and service`,async reviewer=>{
    db.clientChangeRequest.findFirst.mockResolvedValue({...request,clientType:type});
    if(reviewer!=='assigned manager') actor.sub='other-reviewer';
    if(reviewer==='ancestor manager') descendant.mockResolvedValue(true);
    if(reviewer==='administrator') actor.role='admin';
    const response=await send('approve',{});
    expect(response.statusCode,response.body).toBe(200);
    expect(response.json().status).toBe('approved');
    expect(db[type].updateMany).toHaveBeenCalledOnce();
    expect(JSON.parse(db.approvalStep.create.mock.calls[0]![0].data.comment).text).toBe('');
  });
}
it.each(['','   ','Approved after checking'])('accepts optional approval comment %j',async comment=>{
  expect((await send('approve',{comment})).statusCode).toBe(200);
});
it.each(['reject','return','escalate','assign'])('still requires a reason for %s in the route and service',async action=>{
  if(action==='assign') actor.role='admin';
  expect((await send(action,{comment:'  '})).statusCode).toBe(400);
  await expect(decide(actor,'request',action,{revision:2,comment:''})).rejects.toThrow('Reason or comment is required');
  expect(db.doctor.updateMany).not.toHaveBeenCalled();
});
it('accepts rejection with a reason and retains it in the audit history',async()=>{
  const response=await send('reject',{comment:'Duplicate client'});
  expect(response.statusCode,response.body).toBe(200);
  expect(response.json()).toMatchObject({status:'rejected',resolutionReason:'Duplicate client'});
  expect(JSON.parse(db.approvalStep.create.mock.calls[0]![0].data.comment).text).toBe('Duplicate client');
  expect(db.doctor.updateMany).not.toHaveBeenCalled();
});
it('rejects unauthorized approval even when comments are optional',async()=>{
  actor.sub='unrelated-manager';
  expect((await send('approve',{})).statusCode).toBe(403);
  expect(db.doctor.updateMany).not.toHaveBeenCalled();
});
it('keeps revision concurrency checks and the comment length limit',async()=>{
  db.clientChangeRequest.findFirst.mockResolvedValue({...request,revision:3});
  expect((await send('approve',{})).statusCode).toBe(409);
  expect((await send('approve',{comment:'x'.repeat(2001)})).statusCode).toBe(400);
  expect(db.doctor.updateMany).not.toHaveBeenCalled();
});
