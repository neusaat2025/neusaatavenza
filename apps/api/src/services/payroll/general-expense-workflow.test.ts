import {describe,it,expect,vi} from 'vitest';
vi.mock('../../routes/rbac.js',()=>({permissionForUser:vi.fn().mockResolvedValue('none')}));
vi.mock('../approval-routing.service.js',()=>({initialApprover:vi.fn().mockResolvedValue('first')}));
import {buildExpenseRoute,advanceExpenseRoute,validateTravelFare,type ExpenseRoute} from './general-expense-workflow.js';
import {expenseContribution} from './source-contract.js';
const route=(ids:string[]):ExpenseRoute=>({policyVersion:3,stages:ids.map((userId,i)=>({stage:i===0?'manager':i===ids.length-1?'final':'additional',userId,name:userId}))});
describe('general expense staged approval',()=>{
 it('requires the intervening reviewer before returning to the final reviewer',()=>{
  const r=route(['a','b','a']);expect(advanceExpenseRoute(r,0,'a','employee')).toEqual({next:1,completed:['manager'],final:false});
  expect(advanceExpenseRoute(r,1,'b','employee').final).toBe(false);expect(advanceExpenseRoute(r,2,'a','employee').final).toBe(true);
 });
 it('collapses only consecutive assignments',()=>{
  expect(advanceExpenseRoute(route(['a','a','b']),0,'a','employee').completed).toEqual(['manager','additional']);
  expect(advanceExpenseRoute(route(['a','a']),0,'a','employee').final).toBe(true);
 });
 it('denies self and out-of-stage decisions',()=>{
  expect(()=>advanceExpenseRoute(route(['a','b']),0,'a','a')).toThrow('own expense');
  expect(()=>advanceExpenseRoute(route(['a','b']),0,'b','owner')).toThrow('another reviewer');
 });
 it('requires travel fare evidence and excludes mileage',()=>{
  expect(()=>validateTravelFare({category:'travel_fares',amount:100,date:'2026-11-01'})).toThrow('receipt');
  const bill={category:'travel_fares',amount:100,date:'2026-11-01',receiptUrl:'receipt',notes:'Client meeting train'};
  expect(()=>validateTravelFare(bill)).not.toThrow();expect(()=>validateTravelFare({...bill,distanceKm:10})).toThrow('kilometre');
 });
 it('validates final approval identity and completeness at the integration boundary',()=>{
  const at='2026-11-03T10:00:00.000Z';const payload={protocolVersion:1,sourceType:'expense',sourceId:'e',revision:1,employeeId:'00000000-0000-4000-8000-000000000001',expenseDate:'2026-11-01',categoryCode:'meals',amount:'100.00',currency:'INR',approvedById:'b',approvedAt:at,receiptReference:null,approvalEvidence:{ownerId:'owner',route:route(['a','b']),decisions:[{revision:1,version:1,action:'approved',stages:['manager'],actorId:'a',at,comment:null,policyVersion:3},{revision:1,version:2,action:'approved',stages:['final'],actorId:'b',at,comment:null,policyVersion:3}]}};
  expect(expenseContribution.safeParse(payload).success).toBe(true);
  expect(expenseContribution.safeParse({...payload,approvedById:'a'}).success).toBe(false);
  expect(expenseContribution.safeParse({...payload,approvalEvidence:{...payload.approvalEvidence,decisions:payload.approvalEvidence.decisions.slice(0,1)}}).success).toBe(false);
 });
});

it('snapshots the selected managers on submission without module permissions',async()=>{
 const tx={tenant:{findUniqueOrThrow:vi.fn().mockResolvedValue({settings:{travelClaims:{generalExpensesEnabled:true,version:8,additionalApproverId:'senior',finalApproverId:'final'}}})},user:{findFirst:vi.fn().mockImplementation(async({where}:any)=>({id:where.id,name:where.id,role:'manager'}))},hrmsPayrollConnection:{findMany:vi.fn().mockResolvedValue([{configuration:{capabilities:['general-expense-approvals-v1']}}])}};
 expect(await buildExpenseRoute(tx as never,'tenant','employee')).toEqual({policyVersion:8,stages:[{stage:'manager',userId:'first',name:'first'},{stage:'additional',userId:'senior',name:'senior'},{stage:'final',userId:'final',name:'final'}]});
 expect(tx.user.findFirst.mock.calls.every(([args])=>args.where.tenantId==='tenant'&&args.where.accountStatus==='ACTIVE')).toBe(true);
 tx.user.findFirst.mockResolvedValue({id:'senior',name:'Senior',role:'mr'});
 await expect(buildExpenseRoute(tx as never,'tenant','employee')).rejects.toThrow('active, independent manager');
});
