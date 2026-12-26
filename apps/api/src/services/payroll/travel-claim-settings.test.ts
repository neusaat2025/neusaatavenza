import {beforeEach,describe,it,expect,vi} from 'vitest';
const mock=vi.hoisted(()=>({db:{$transaction:vi.fn(),$queryRaw:vi.fn(),tenant:{findUniqueOrThrow:vi.fn(),update:vi.fn()},user:{findFirst:vi.fn(),findMany:vi.fn()},auditLog:{create:vi.fn()}},permission:vi.fn()}));
vi.mock('../../db.js',()=>({prisma:mock.db}));
vi.mock('../../routes/rbac.js',()=>({permissionForUser:mock.permission}));
const pay=vi.hoisted(()=>({builtin:vi.fn()}));
vi.mock('../hr/payroll/expense-payroll.service.js',()=>({builtInPayActive:pay.builtin}));
import {saveTravelClaimSettings,listTravelClaimApprovers} from './travel-claim-settings.js';
const admin={tenantId:'t',sub:'admin',role:'admin' as const};
const input={enabled:true,version:0,finalApproverId:'final',alternateId:null,additionalApproverId:'manager',additionalAlternateId:'alternate',reason:'Introduce senior review'};
beforeEach(()=>{
 vi.resetAllMocks();vi.stubEnv('TRAVEL_CLAIMS_ENABLED','true');mock.permission.mockResolvedValue('full');
 mock.db.$transaction.mockImplementation(async f=>f(mock.db));mock.db.tenant.findUniqueOrThrow.mockResolvedValue({settings:{otherPolicy:true}});
 mock.db.user.findFirst.mockImplementation(async({where})=>({id:where.id,role:'manager'}));
});
describe('named additional reviewer settings',()=>{
 it('accepts non-admin managers and audits the policy without touching claims',async()=>{
  const result=await saveTravelClaimSettings(admin,input);expect(result.settings).toMatchObject({additionalApproverId:'manager',additionalAlternateId:'alternate',version:1});
  expect(mock.db.auditLog.create).toHaveBeenCalledOnce();expect(mock.db.tenant.update.mock.calls[0]![0].data.settings.otherPolicy).toBe(true);
 });
 it('lists managers with permission diagnostics instead of hiding them',async()=>{
  mock.db.user.findMany.mockResolvedValue([{id:'manager',name:'Manager',role:'manager'},{id:'other',role:'manager'}]);
  mock.permission.mockImplementation(async(a:any,module:string)=>module==='integrations'||a.sub==='manager'?'full':'read');
  expect((await listTravelClaimApprovers(admin,'')).users.map(u=>u.id)).toEqual(['manager','other']);
  expect((await listTravelClaimApprovers(admin,'')).users[1]).toMatchObject({travelPermission:'read',expensePermission:'read'});
 });
 it('rejects non-manager candidates without permission and inactive or cross-tenant candidates',async()=>{
  mock.db.user.findFirst.mockResolvedValue({id:'mr',role:'mr'});
  mock.permission.mockImplementation(async(a:any,module:string)=>module==='integrations'?'full':'read');
  await expect(saveTravelClaimSettings(admin,input)).rejects.toThrow('Full permission');
  mock.permission.mockResolvedValue('full');mock.db.user.findFirst.mockResolvedValue(null);
  await expect(saveTravelClaimSettings(admin,input)).rejects.toThrow('active manager');
  expect(mock.db.tenant.update).not.toHaveBeenCalled();
 });
 it('denies an ordinary manager access to organizational settings',async()=>await expect(saveTravelClaimSettings({...admin,role:'manager'},input)).rejects.toThrow('administrator'));
 it('rejects an alternate who is the same person',async()=>await expect(saveTravelClaimSettings(admin,{...input,additionalAlternateId:'manager'})).rejects.toThrow('different person'));
 it('preserves additional routing when an older client omits the new fields',async()=>{
  mock.db.tenant.findUniqueOrThrow.mockResolvedValue({settings:{travelClaims:{enabled:true,version:0,finalApproverId:'final',alternateId:null,additionalApproverId:'manager',additionalAlternateId:'alternate'}}});
  const {additionalApproverId,additionalAlternateId,...legacy}=input;
  const result=await saveTravelClaimSettings(admin,legacy);expect(result.settings.additionalApproverId).toBe('manager');
 });
});


it('selecting a manager enables assigned review for both workflows without granting module permissions',async()=>{
 mock.permission.mockImplementation(async(_:unknown,module:string)=>module==='integrations'?'full':'none');
 const result=await saveTravelClaimSettings(admin,{...input,generalExpensesEnabled:true});
 expect(result.settings).toMatchObject({additionalApproverId:'manager',generalExpensesEnabled:true});
 expect(mock.db.tenant.update.mock.calls[0]![0].data.settings).toEqual({otherPolicy:true,travelClaims:result.settings});
});

describe('enabling route fares',()=>{
 const connections=vi.fn();
 beforeEach(()=>{connections.mockReset();(mock.db as any).hrmsPayrollConnection={findMany:connections};});
 it('requires every active HRMS connection to understand route fares',async()=>{
  for(const list of [[],[{configuration:{capabilities:['travel-claim-live-v1']}}],[{configuration:{capabilities:['travel-claim-route-fare-v1']}},{configuration:null}]]) {
   connections.mockResolvedValue(list);
   await expect(saveTravelClaimSettings(admin,{...input,routeFareEnabled:true})).rejects.toThrow('Update HRMS');
  }
  expect(mock.db.tenant.update).not.toHaveBeenCalled();
  connections.mockResolvedValue([{configuration:{capabilities:['travel-claim-route-fare-v1']}}]);
  expect((await saveTravelClaimSettings(admin,{...input,routeFareEnabled:true})).settings.routeFareEnabled).toBe(true);
 });
 it('needs no HRMS when the company runs the built-in payroll',async()=>{
  pay.builtin.mockResolvedValue(true);connections.mockResolvedValue([]);
  expect((await saveTravelClaimSettings(admin,{...input,routeFareEnabled:true})).settings.routeFareEnabled).toBe(true);
  expect(connections).not.toHaveBeenCalled();
 });
 it('stays off by default and survives a save from an older screen',async()=>{
  expect((await saveTravelClaimSettings(admin,input)).settings.routeFareEnabled).toBe(false);
  mock.db.tenant.findUniqueOrThrow.mockResolvedValue({settings:{travelClaims:{enabled:true,routeFareEnabled:true,version:0,finalApproverId:'final'}}});
  expect((await saveTravelClaimSettings(admin,input)).settings.routeFareEnabled).toBe(true);
 });
});
