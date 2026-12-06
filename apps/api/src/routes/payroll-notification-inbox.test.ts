import Fastify from 'fastify';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const {db,permission}=vi.hoisted(()=>({db:{
  alert:{findMany:vi.fn(),updateMany:vi.fn()},
  clientChangeEvent:{findMany:vi.fn(),updateMany:vi.fn()},stockRequestEvent:{findMany:vi.fn(),updateMany:vi.fn()},
  payrollNotificationEvent:{findMany:vi.fn(),updateMany:vi.fn()},
},permission:vi.fn()}));
vi.mock('../db.js',()=>({prisma:db}));
vi.mock('../lib/kv.js',()=>({kvGetJson:vi.fn().mockResolvedValue([]),kvSetJson:vi.fn()}));
vi.mock('./rbac.js',()=>({permissionFor:permission}));
const {notificationRoutes}=await import('./notifications.js');
const apps:ReturnType<typeof Fastify>[]=[];
beforeEach(()=>{
  vi.resetAllMocks();db.alert.findMany.mockResolvedValue([]);db.clientChangeEvent.findMany.mockResolvedValue([]);db.stockRequestEvent.findMany.mockResolvedValue([]);
  db.payrollNotificationEvent.findMany.mockResolvedValue([]);permission.mockResolvedValue('full');
});
afterEach(async()=>{for(const app of apps.splice(0)) await app.close();});
async function appFor(role='mr') {
  const app=Fastify();apps.push(app);
  app.decorate('authenticate',async(req:any)=>{req.user={tenantId:'tenant',sub:'recipient',role};});
  await app.register(notificationRoutes,{prefix:'/notifications'});return app;
}
describe('payroll mobile inbox scope',()=>{
  it('includes primary workflow alerts with the same ID used by FCM and the web inbox',async()=>{
    db.alert.findMany.mockResolvedValue([{id:'order-event',entityId:'order1',title:'Order approved',body:'Apex',isRead:false,createdAt:new Date('2026-09-19')}]);
    const app=await appFor();const response=await app.inject('/notifications/');
    expect(response.json().rows).toEqual([expect.objectContaining({id:'order-event',type:'primary_order',deepLink:'/order-fulfilment?view=assigned&order=order1',read:false})]);
    expect(db.alert.findMany.mock.calls[0]![0].where).toEqual({tenantId:'tenant',userId:'recipient',type:'primary_order'});
  });
  it('filters technical events out of a representative inbox',async()=>{
    const app=await appFor();expect((await app.inject('/notifications/')).statusCode).toBe(200);
    expect(db.payrollNotificationEvent.findMany.mock.calls[0]![0].where).toEqual({tenantId:'tenant',userId:'recipient',adminOnly:false});
  });
  it('requires full integration permission even for administrators',async()=>{
    permission.mockResolvedValue('read');const app=await appFor('admin');await app.inject('/notifications/');
    expect(db.payrollNotificationEvent.findMany.mock.calls[0]![0].where.adminOnly).toBe(false);
  });
  it('preserves the stable notification ID and deep link for the authorized recipient',async()=>{
    db.payrollNotificationEvent.findMany.mockResolvedValue([{id:'stable-id',title:'Expense approved',body:'Not yet paid',adminOnly:false,read:false,deepLink:'/expenses',createdAt:new Date('2026-09-16')}]);
    const app=await appFor();const response=await app.inject('/notifications/');
    expect(response.json().rows).toEqual([expect.objectContaining({id:'stable-id',deepLink:'/expenses',userId:'recipient'})]);
  });
  it('cannot mark another tenant or recipient inbox as read',async()=>{
    const app=await appFor();expect((await app.inject({method:'POST',url:'/notifications/mark-read',payload:{ids:['event']}})).statusCode).toBe(200);
    expect(db.payrollNotificationEvent.updateMany.mock.calls[0]![0].where).toEqual({tenantId:'tenant',userId:'recipient',id:{in:['event']}});
  });
});
