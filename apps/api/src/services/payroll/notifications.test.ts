import {beforeEach,describe,expect,it,vi} from 'vitest';
const {db,push,permission} = vi.hoisted(()=>({db:{$transaction:vi.fn(),$queryRaw:vi.fn(),
  payrollNotificationEvent:{upsert:vi.fn(),findMany:vi.fn(),findUnique:vi.fn(),update:vi.fn(),updateMany:vi.fn()},
  alert:{upsert:vi.fn()},notification:{upsert:vi.fn(),updateMany:vi.fn()},user:{findFirst:vi.fn()}},push:vi.fn(),permission:vi.fn()}));
vi.mock('../../db.js',()=>({prisma:db}));
vi.mock('../push.service.js',()=>({sendPushToUser:push}));
vi.mock('../../routes/rbac.js',()=>({permissionFor:permission}));
const {recordPayrollNotification,deliverPayrollNotifications,payrollPushUpdate}=await import('./notifications.js');
const event={id:'event',tenantId:'tenant',userId:'admin',type:'hrms.payroll.failure',entityId:'source',title:'Failure',body:'Needs review',adminOnly:true,
  attempts:0,deliveredAt:null,nextAttemptAt:new Date(0),deepLink:'/settings/integrations/payroll'};
beforeEach(()=>{
  vi.resetAllMocks();db.$transaction.mockImplementation(fn=>fn(db));db.$queryRaw.mockResolvedValue([{locked:true}]);
  db.payrollNotificationEvent.findMany.mockResolvedValue([event]);db.payrollNotificationEvent.findUnique.mockResolvedValue(event);
  db.user.findFirst.mockResolvedValue({role:'admin'});permission.mockResolvedValue('full');push.mockResolvedValue({sent:1,failed:0});
});
describe('durable payroll notification delivery',()=>{
  it.each(['failure','recovered'])('retains new preparation %s diagnostics without scheduling push',async state=>{
    await recordPayrollNotification(db as any,{...event,type:`hrms.payroll.preparation.${state}`});
    expect(db.payrollNotificationEvent.upsert.mock.calls[0]![0].create).toMatchObject({
      deliveredAt:expect.any(Date),lastError:'technical_preparation_inbox_only'});
    expect(db.alert.upsert).toHaveBeenCalledOnce();
    expect(db.notification.upsert.mock.calls[0]![0].create).toMatchObject({pushRequired:false,pushStatus:'not_required'});
    expect(push).not.toHaveBeenCalled();
  });
  it.each([
    {type:'hrms.payroll.recovered',title:'HRMS source preparation recovered'},
    {type:'hrms.payroll.failure',title:'HRMS source preparation needs attention'},
    {type:'hrms.payroll.preparation.recovered',title:'HRMS source preparation recovered'},
  ])('cancels already queued preparation pushes: $type',async diagnostic=>{
    db.payrollNotificationEvent.findUnique.mockResolvedValue({...event,...diagnostic,attempts:4});
    await deliverPayrollNotifications();
    expect(push).not.toHaveBeenCalled();
    expect(db.payrollNotificationEvent.update.mock.calls[0]![0].data).toMatchObject({
      deliveredAt:expect.any(Date),lastError:'technical_preparation_inbox_only'});
    expect(db.notification.updateMany.mock.calls[0]![0].data).toMatchObject({pushRequired:false,pushStatus:'cancelled'});
  });
  it('continues delivering employee expense decisions',async()=>{
    db.payrollNotificationEvent.findUnique.mockResolvedValue({...event,adminOnly:false,type:'expense.approved',title:'Expense approved'});
    await deliverPayrollNotifications();
    expect(push).toHaveBeenCalledOnce();
    expect(push.mock.calls[0]![0]).toMatchObject({category:'approval',title:'Expense approved'});
  });
  it('uses the same identity for the web and mobile inbox',async()=>{
    await recordPayrollNotification(db as any,event);
    expect(db.alert.upsert.mock.calls[0]![0].where).toEqual({id:'event'});
    expect(db.payrollNotificationEvent.upsert.mock.calls[0]![0].where).toEqual({id:'event'});
    expect(push).not.toHaveBeenCalled();
  });
  it('rechecks recipient tenant and administrator permission before sending',async()=>{
    permission.mockResolvedValue('read');await deliverPayrollNotifications();
    expect(db.user.findFirst.mock.calls[0]![0].where).toMatchObject({tenantId:'tenant',id:'admin',accountStatus:'ACTIVE'});
    expect(push).not.toHaveBeenCalled();
    expect(db.payrollNotificationEvent.update.mock.calls[0]![0].data.lastError).toBe('recipient_no_longer_authorized');
  });
  it('delivers one event ID with an authorized destination',async()=>{
    await deliverPayrollNotifications();
    expect(push.mock.calls[0]![0]).toMatchObject({tenantId:'tenant',userId:'admin',eventId:'event',route:event.deepLink});
    expect(db.payrollNotificationEvent.update.mock.calls[0]![0].data.deliveredAt).toBeInstanceOf(Date);
  });
  it('does not push to an inactive HRMS-governed account',async()=>{
    db.user.findFirst.mockResolvedValue({role:'admin',hrmsEmployeeId:'hrms-employee',hrmsStatus:'inactive'});
    await deliverPayrollNotifications();expect(push).not.toHaveBeenCalled();
  });
  it('another worker cannot deliver while the advisory lease is held',async()=>{
    db.$queryRaw.mockResolvedValue([{locked:false}]);await deliverPayrollNotifications();expect(push).not.toHaveBeenCalled();
  });
  it('checks a due event again after acquiring its lock',async()=>{
    db.payrollNotificationEvent.findUnique.mockResolvedValue({...event,nextAttemptAt:new Date(Date.now()+60000)});
    await deliverPayrollNotifications();expect(push).not.toHaveBeenCalled();
  });
  it.each(['no_device','disabled','quiet_hours'] as const)('keeps %s deliveries retryable',skipped=>{
    expect(payrollPushUpdate({sent:0,failed:0,skipped},100).deliveredAt).toBeNull();
  });
  it('does not forget failed devices in a partially successful fan-out',()=>{
    expect(payrollPushUpdate({sent:1,failed:1},1).deliveredAt).toBeNull();
    expect(payrollPushUpdate({sent:0,failed:0,skipped:'preference_off'},1).deliveredAt).toBeInstanceOf(Date);
  });
});
