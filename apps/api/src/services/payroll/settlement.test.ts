import {beforeEach,describe,expect,it,vi} from 'vitest';
const {db,notify}=vi.hoisted(()=>({db:{$transaction:vi.fn(),$executeRaw:vi.fn(),
 payrollSettlementEvent:{findUnique:vi.fn(),create:vi.fn()},payrollOutbox:{findFirst:vi.fn(),findMany:vi.fn(),update:vi.fn()},
 user:{findFirst:vi.fn()},payrollExpenseRevision:{updateMany:vi.fn()},hrmsPayrollConnection:{findUnique:vi.fn()},hrmsIntegration:{findUnique:vi.fn()}},notify:vi.fn()}));
vi.mock('../../db.js',()=>({prisma:db}));
vi.mock('./notifications.js',()=>({recordPayrollNotification:notify}));
const {applySettlementEvent,reconcilePayrollSettlement}=await import('./settlement.js');
const connection={id:'local',tenantId:'tenant',externalId:'11111111-1111-4111-8111-111111111111',mode:'live'};
const event={id:'22222222-2222-4222-8222-222222222222',payload:{protocolVersion:1,connectionId:connection.externalId,
 sourceType:'expense',sourceId:'expense',revision:2,payloadHash:'a'.repeat(64),employeeId:'33333333-3333-4333-8333-333333333333',sourceDate:'2026-09-14',
 stateVersion:5,state:'paid',reason:null,totalAmount:'80.00',paidAmount:'80.00',currency:'INR',entries:[],externalSettlement:null}};
beforeEach(()=>{
 vi.resetAllMocks();db.$transaction.mockImplementation(fn=>fn(db));
 db.payrollOutbox.findFirst.mockResolvedValue({id:'outbox',payloadHash:event.payload.payloadHash,payload:{employeeId:event.payload.employeeId}});
 db.payrollOutbox.findMany.mockResolvedValue([{financialStateVersion:4}]);db.user.findFirst.mockResolvedValue({id:'rep'});
 db.hrmsPayrollConnection.findUnique.mockResolvedValue(connection);db.hrmsIntegration.findUnique.mockResolvedValue({isEnabled:true,baseUrl:'https://hrms.example',apiKey:'synthetic'});
});
describe('durable payment reconciliation',()=>{
 it('projects travel claim settlement and links the claimant to its approved history',async()=>{
  await applySettlementEvent(connection,{...event,payload:{...event.payload,sourceType:'travel_claim',sourceId:'claim1'}});
  expect(db.payrollExpenseRevision.updateMany).not.toHaveBeenCalled();
  expect(db.payrollOutbox.update).toHaveBeenCalled();
  expect(notify.mock.calls[0]![1]).toMatchObject({userId:'rep',deepLink:'/expenses/travel?claim=claim1'});
 });
 it('persists the exact source status and targeted notification in one transaction',async()=>{
  await applySettlementEvent(connection,event);
  expect(db.payrollOutbox.findFirst.mock.calls[0]![0].where).toMatchObject({tenantId:'tenant',connectionId:'local',revision:2});
  expect(db.payrollExpenseRevision.updateMany.mock.calls[0]![0]).toMatchObject({where:{tenantId:'tenant',expenseId:'expense',revision:2},data:{settlementStatus:'paid'}});
  expect(notify.mock.calls[0]![1]).toMatchObject({userId:'rep',tenantId:'tenant',type:'hrms.payroll.settlement.paid',deepLink:'/payroll-status?request=outbox'});
 });
 it('does not repeat history or notifications after an acknowledgement retry',async()=>{
  db.payrollSettlementEvent.findUnique.mockResolvedValue({id:'already-applied'});
  await applySettlementEvent(connection,event);expect(db.payrollSettlementEvent.create).not.toHaveBeenCalled();expect(notify).not.toHaveBeenCalled();
 });
 it('retains out-of-order history without regressing status or notifying again',async()=>{
  db.payrollOutbox.findMany.mockResolvedValue([{financialStateVersion:6}]);await applySettlementEvent(connection,event);
  expect(db.payrollSettlementEvent.create).toHaveBeenCalledOnce();expect(db.payrollOutbox.update).not.toHaveBeenCalled();expect(notify).not.toHaveBeenCalled();
 });
 it('rejects a mismatched connection before writing anything',async()=>{
  await expect(applySettlementEvent({...connection,externalId:'wrong'},event)).rejects.toThrow('connection_mismatch');expect(db.$transaction).not.toHaveBeenCalled();
 });
 it.each(['hash','employee','missing'])('rejects %s source mismatches',async kind=>{
  db.payrollOutbox.findFirst.mockResolvedValue(kind==='missing'?null:{id:'outbox',payloadHash:kind==='hash'?'b'.repeat(64):event.payload.payloadHash,payload:{employeeId:kind==='employee'?'wrong':event.payload.employeeId}});
  await expect(applySettlementEvent(connection,event)).rejects.toThrow('source_mismatch');expect(db.payrollSettlementEvent.create).not.toHaveBeenCalled();
 });
 it.each(['closed_cycle_adjustment_required','correction_review_required','payroll_cancelled','allocation_moved'])('notifies actionable %s changes',async reason=>{
  await applySettlementEvent(connection,{...event,payload:{...event.payload,state:reason.includes('required')?'held':'accepted',reason}});expect(notify).toHaveBeenCalledOnce();
 });
 it('does not notify the employee for routine receipt acceptance',async()=>{
  await applySettlementEvent(connection,{...event,payload:{...event.payload,state:'accepted'}});expect(notify).not.toHaveBeenCalled();
 });
 it('acknowledges only successfully committed events and retains failed records for retry',async()=>{
  const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({protocolVersion:1,connectionId:connection.externalId,items:[event,{id:'malformed'}]}))).mockResolvedValueOnce(new Response('{}'));
  await expect(reconcilePayrollSettlement('local',fetcher)).rejects.toThrow('requires_review');
  expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ids:[event.id]});expect(db.payrollSettlementEvent.create).toHaveBeenCalledOnce();
 });
 it('surfaces lost ACKs so the worker retries without forgetting the event',async()=>{
  const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({protocolVersion:1,connectionId:connection.externalId,items:[event]}))).mockResolvedValueOnce(new Response('{}',{status:503}));
  await expect(reconcilePayrollSettlement('local',fetcher)).rejects.toThrow('ack_failed');expect(notify).toHaveBeenCalledOnce();
 });
});
