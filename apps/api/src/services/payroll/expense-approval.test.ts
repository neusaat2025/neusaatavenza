import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { db } = vi.hoisted(() => ({ db: {
  $transaction: vi.fn(), $queryRaw: vi.fn(),
  tenant:{findUniqueOrThrow:vi.fn()},
  expense: { findFirst: vi.fn(), update: vi.fn(), findFirstOrThrow: vi.fn() },
  user: { findFirst: vi.fn() }, approvalStep: { create: vi.fn() },
  payrollExpenseRevision: { create: vi.fn(),findFirst:vi.fn() }, hrmsPayrollEnrollment: { findMany: vi.fn() },
  payrollOutbox: { upsert: vi.fn(), updateMany: vi.fn() },
  payrollNotificationEvent:{upsert:vi.fn()},alert:{upsert:vi.fn()},
} }));
vi.mock('../../routes/rbac.js',()=>({permissionForUser:vi.fn().mockResolvedValue('full')}));
vi.mock('../../db.js', () => ({ prisma: db }));
// Not a company on the built-in payroll: approved expenses are not put in its payments ledger.
vi.mock("../entitlements/entitlements.service.js", async (original) => ({ ...(await original<object>()), isFeatureEnabled: vi.fn().mockResolvedValue(false) }));
vi.mock('../../lib/hierarchy.js',()=>({approverFor:vi.fn().mockResolvedValue('manager')}));
const {permissionForUser}=await import('../../routes/rbac.js');
const {approverFor}=await import('../../lib/hierarchy.js');
const { decideExpense, enqueueExpenseRevision,reviseExpense,requestExpenseInformation } = await import('./expense-approval.js');
const actor = { sub: 'manager', tenantId: 'tenant', role: 'manager' as const };
const date = new Date('2026-09-14T00:00:00Z');
const expense = { id: 'expense', tenantId: 'tenant', repId: 'rep', currentApproverId: 'manager', revision: 2,
  category: 'meals', amount: new Prisma.Decimal('123.45'), date, status: 'pending', isAllowance: false, distanceKm: null };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(permissionForUser).mockResolvedValue('full');
  db.tenant.findUniqueOrThrow.mockResolvedValue({settings:{}});
  vi.mocked(approverFor).mockResolvedValue('manager');
  db.$transaction.mockImplementation(async fn => fn(db));
  db.expense.findFirst.mockResolvedValue(expense);
  db.expense.update.mockImplementation(async ({ data }) => ({ ...expense, ...data }));
  db.expense.findFirstOrThrow.mockResolvedValue({ ...expense, status: 'approved', approvedById: 'manager', approvedAt: date });
  db.user.findFirst.mockResolvedValue({ role: 'manager', accountStatus: 'ACTIVE' });
  db.payrollExpenseRevision.create.mockImplementation(async ({ data }) => ({ ...data, settlementStatus: 'unpaid' }));
  db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{ connectionId: 'c', hrmsEmployeeId: '11111111-1111-4111-8111-111111111111', connection: { tenantId: 'tenant' } }]);
});

describe('approved expense corrections',()=>{
 beforeEach(()=>{db.expense.findFirst.mockResolvedValue({...expense,status:'approved'});db.payrollExpenseRevision.findFirst.mockResolvedValue({revision:2});});
 it('creates a pending revision and notifies only the reviewer, preserving the approved snapshot',async()=>{
  await reviseExpense({...actor,sub:'rep',role:'mr'},'expense',{expectedRevision:2,amount:80,reason:'Correct the duplicated meal amount'});
  expect(db.expense.update.mock.calls[0]![0].data).toMatchObject({amount:80,status:'pending',revision:{increment:1},approvedAt:null,currentApproverId:'manager'});
  expect(db.payrollExpenseRevision.create).not.toHaveBeenCalled();expect(db.payrollOutbox.upsert).not.toHaveBeenCalled();
  expect(db.payrollNotificationEvent.upsert.mock.calls[0]![0].create.userId).toBe('manager');
 });
 it('rejects stale corrections, historical claims and calculated allowance overrides',async()=>{
  const v={expectedRevision:1,amount:80,reason:'Correct the duplicated meal amount'};
  await expect(reviseExpense({...actor,sub:'rep'},'expense',v)).rejects.toThrow('changed');
  db.expense.findFirst.mockResolvedValue({...expense,status:'approved',isAllowance:true});
  await expect(reviseExpense({...actor,sub:'rep'},'expense',{...v,expectedRevision:2})).rejects.toThrow('allowances');
  db.expense.findFirst.mockResolvedValue({...expense,status:'approved'});db.payrollExpenseRevision.findFirst.mockResolvedValue(null);
  await expect(reviseExpense({...actor,sub:'rep'},'expense',{...v,expectedRevision:2})).rejects.toThrow('Historical');
 });
});
describe('expense approval is atomic with its source snapshot', () => {
  it('publishes an approved non-travel expense without any attendance/tour-plan test', async () => {
    await decideExpense(actor, 'expense', 'approved');
    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    expect(db.payrollExpenseRevision.create).toHaveBeenCalledOnce();
    expect(db.payrollOutbox.upsert.mock.calls[0]![0].create).toMatchObject({ sourceId: 'expense', revision: 2,
      status: 'pending', payload: { amount: '123.45', categoryCode: 'meals' } });
  });
  it('does not export rejection', async () => {
    await decideExpense(actor, 'expense', 'rejected');
    expect(db.payrollExpenseRevision.create).not.toHaveBeenCalled();
  });
  it.each(['approved', 'rejected'])('refuses a second decision on %s', async status => {
    db.expense.findFirst.mockResolvedValue({ ...expense, status });
    await expect(decideExpense(actor, 'expense', 'approved')).rejects.toMatchObject({ statusCode: 409 });
    expect(db.expense.update).not.toHaveBeenCalled();
  });
  it('blocks inactive reviewers and self-approval including administrators', async () => {
    db.user.findFirst.mockResolvedValue(null);
    await expect(decideExpense(actor, 'expense', 'approved')).rejects.toMatchObject({ statusCode: 403 });
    db.user.findFirst.mockResolvedValue({ role: 'admin' });
    await expect(decideExpense({ ...actor, sub: 'rep', role: 'admin' }, 'expense', 'approved')).rejects.toThrow('self_approval');
  });
  it('propagates outbox failure so the enclosing transaction rolls back', async () => {
    db.payrollOutbox.upsert.mockRejectedValue(new Error('database unavailable'));
    await expect(decideExpense(actor, 'expense', 'approved')).rejects.toThrow('database unavailable');
  });
  it.each(['travel', 'unknown historical category'])('holds %s instead of silently paying it', async category => {
    db.expense.findFirstOrThrow.mockResolvedValue({ ...expense, category, status: 'approved', approvedAt: date, approvedById: 'manager' });
    await decideExpense(actor, 'expense', 'approved');
    expect(db.payrollOutbox.upsert.mock.calls[0]![0].create.status).toBe('held');
  });
  it('never enqueues externally settled revisions', async () => {
    await enqueueExpenseRevision(db as never, { tenantId: 'tenant', expenseId: 'expense', revision: 1, repId: 'rep', expenseDate: date,
      categoryCode: 'meals', amount: expense.amount, approvedAt: date, approvedById: 'manager', settlementStatus: 'external', snapshot: {} });
    expect(db.payrollOutbox.upsert).not.toHaveBeenCalled();
  });
});

describe('shared-route delivery boundary',()=>{
 const route={policyVersion:1,stages:[{stage:'manager',userId:'manager',name:'Manager'},{stage:'final',userId:'finance',name:'Finance'}]};
 beforeEach(()=>db.expense.findFirst.mockResolvedValue({...expense,approvalRoute:route,approvalStage:0,approvalVersion:1,approvalHistory:[]}));
 it('records manager approval without exporting or marking approved',async()=>{
  const result=await decideExpense(actor,'expense','approved',undefined,{expectedRevision:2,expectedApprovalVersion:1});
  expect(result).toMatchObject({status:'pending',currentApproverId:'finance',approvalStage:1});
  expect(db.payrollExpenseRevision.create).not.toHaveBeenCalled();expect(db.payrollOutbox.upsert).not.toHaveBeenCalled();
 });
 it('refuses old clients, stale decisions and admin stage bypass',async()=>{
  await expect(decideExpense(actor,'expense','approved')).rejects.toThrow('Update the app');
  await expect(decideExpense(actor,'expense','approved',undefined,{expectedRevision:2,expectedApprovalVersion:0})).rejects.toThrow('changed');
  await expect(decideExpense({...actor,sub:'admin',role:'admin'},'expense','approved',undefined,{expectedRevision:2,expectedApprovalVersion:1})).rejects.toThrow('another reviewer');
  expect(db.payrollExpenseRevision.create).not.toHaveBeenCalled();
 });
 it('exports exactly at the final stage',async()=>{
  db.expense.findFirst.mockResolvedValue({...expense,currentApproverId:'finance',approvalRoute:route,approvalStage:1,approvalVersion:2,approvalHistory:[]});
  await decideExpense({...actor,sub:'finance'},'expense','approved',undefined,{expectedRevision:2,expectedApprovalVersion:2});
  expect(db.expense.update.mock.calls[0]![0].data).toMatchObject({status:'approved',currentApproverId:null,approvedById:'finance'});
  expect(db.payrollExpenseRevision.create).toHaveBeenCalledOnce();
 });
});

describe('request expense information',()=>{
 const route={policyVersion:3,stages:[{stage:'manager',userId:'manager',name:'Manager'},{stage:'additional',userId:'senior',name:'Senior'},{stage:'final',userId:'final',name:'Final'}]};
 it.each([0,1,2])('returns stage %i to the employee without HRMS delivery',async stage=>{
  const reviewer=route.stages[stage]!.userId;
  db.expense.findFirst.mockResolvedValue({...expense,currentApproverId:reviewer,approvalRoute:route,approvalStage:stage,approvalVersion:4,approvalHistory:[]});
  await requestExpenseInformation({...actor,sub:reviewer},'expense',{expectedRevision:2,expectedApprovalVersion:4,comment:'Please attach the correct receipt'});
  expect(db.expense.update.mock.calls[0]![0].data).toMatchObject({status:'rejected',currentApproverId:null,approvalVersion:{increment:1},approvalHistory:[expect.objectContaining({action:'information_requested',stages:[route.stages[stage]!.stage]})]});
  expect(db.payrollExpenseRevision.create).not.toHaveBeenCalled();expect(db.payrollOutbox.upsert).not.toHaveBeenCalled();
 });
 it('rejects a different reviewer, stale decisions and missing explanations',async()=>{
  db.expense.findFirst.mockResolvedValue({...expense,approvalVersion:4});
  await expect(requestExpenseInformation({...actor,sub:'other'},'expense',{expectedRevision:2,expectedApprovalVersion:4,comment:'More information please'})).rejects.toThrow('assigned reviewer');
  await expect(requestExpenseInformation(actor,'expense',{expectedRevision:2,expectedApprovalVersion:3,comment:'More information please'})).rejects.toThrow('changed');
  await expect(requestExpenseInformation(actor,'expense',{expectedRevision:2,expectedApprovalVersion:4,comment:''})).rejects.toThrow('explain');
  expect(db.expense.update).not.toHaveBeenCalled();
 });
});

describe('assignment-scoped manager authorization',()=>{
 const route={policyVersion:1,stages:[{stage:'manager',userId:'first',name:'First'},{stage:'additional',userId:'manager',name:'Manager'},{stage:'final',userId:'finance',name:'Finance'}]};
 const token={expectedRevision:2,expectedApprovalVersion:4};
 beforeEach(()=>{
  vi.mocked(permissionForUser).mockResolvedValue('none');
  db.expense.findFirst.mockResolvedValue({...expense,approvalRoute:route,approvalStage:1,approvalVersion:4,approvalHistory:[]});
 });
 it('advances only the assigned stage without Full Expenses and does not deliver to HRMS early',async()=>{
  expect(await decideExpense(actor,'expense','approved','Reviewed',token)).toMatchObject({status:'pending',currentApproverId:'finance',approvalStage:2});
  expect(db.payrollOutbox.upsert).not.toHaveBeenCalled();expect(db.payrollExpenseRevision.create).not.toHaveBeenCalled();
 });
 it.each(['approved','rejected'] as const)('denies an unrelated manager attempting %s',async action=>{
  await expect(decideExpense({...actor,sub:'stranger'},'expense',action,undefined,token)).rejects.toMatchObject({statusCode:403});
  expect(db.expense.update).not.toHaveBeenCalled();
 });
 it('lets the assigned manager request information and preserves the revision',async()=>{
  expect(await requestExpenseInformation(actor,'expense',{...token,comment:'Please attach the missing receipt'})).toMatchObject({status:'rejected',currentApproverId:null});
  expect(db.payrollOutbox.upsert).not.toHaveBeenCalled();
 });
 it('does not extend assignment access to legacy approval routes',async()=>{
  db.expense.findFirst.mockResolvedValue(expense);
  await expect(decideExpense(actor,'expense','approved')).rejects.toMatchObject({statusCode:403});
  expect(db.expense.update).not.toHaveBeenCalled();
 });
 it('denies a demoted reviewer without permission',async()=>{
  db.user.findFirst.mockResolvedValue({role:'mr',accountStatus:'ACTIVE'});
  await expect(decideExpense(actor,'expense','approved',undefined,token)).rejects.toMatchObject({statusCode:403});
 });
});
