import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
const {db,directory,refresh}=vi.hoisted(()=>({
  db:{$queryRaw:vi.fn(),$executeRaw:vi.fn(),hrmsIntegration:{findUnique:vi.fn()},hrmsPayrollConnection:{update:vi.fn(),updateMany:vi.fn()},tenant:{findUnique:vi.fn()},user:{findMany:vi.fn()},payrollOutbox:{updateMany:vi.fn()}},
  directory:vi.fn(),refresh:vi.fn(),
}));
vi.mock('../../db.js',()=>({prisma:db}));
vi.mock('../../routes/integrations.js',()=>({syncHrmsTenant:directory}));
vi.mock('../../routes/rbac.js',()=>({permissionForUser:vi.fn().mockResolvedValue('full')}));
vi.mock('./configuration.js',async importOriginal=>({...await importOriginal<object>(),refreshPayrollConfiguration:refresh}));
import {permissionForUser} from '../../routes/rbac.js';
import {synchronizeHrmsAutomation} from './automation.js';
import {EXPENSE_CATEGORY_CATALOGUE} from './source-contract.js';
const id='11111111-1111-4111-8111-111111111111';
const configuration={protocolVersion:1,connectionId:id,mode:'shadow',postingEnabled:false,configurationVersion:2,timezone:'Asia/Kolkata',enrollments:[],categories:[],gradeRates:[],attendanceShiftId:null,mileageComponentId:null,mileageTreatmentConfirmed:false,payrollCycle:{}};
const envelope={protocolVersion:1,capability:'coordinated-automation-v1',connectionId:id,version:2,hash:'a'.repeat(64),enabled:true,policyVersion:1,policy:{},configuration,paused:false,activation:null};
beforeEach(()=>{
 vi.clearAllMocks();vi.mocked(permissionForUser).mockResolvedValue('full');vi.stubEnv('TRAVEL_CLAIMS_ENABLED','true');vi.stubEnv('HRMS_PAYROLL_SHADOW_SYNC_ENABLED','true');
 db.$queryRaw.mockResolvedValue([{owner:'lease'}]);db.$executeRaw.mockResolvedValue(1);
 db.hrmsIntegration.findUnique.mockResolvedValue({tenantId:'t',isEnabled:true,baseUrl:'https://hrms.example/api/employees',apiKey:'synthetic',fieldMappings:{},roleExceptions:{},onboardDepartmentIds:[],onboardDivisionIds:[],syncIntervalHours:0});
 refresh.mockResolvedValue({connectionId:'local',skipped:[]});db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true,finalApproverId:'manager'}}});
 db.user.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{id:'manager',role:'manager'}]);
 vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(envelope))).mockResolvedValueOnce(new Response('{}')));
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
describe('coordinated configuration synchronization',()=>{
 it('applies the directory and exact configuration before acknowledging its version/hash',async()=>{
  expect(await synchronizeHrmsAutomation('t')).toMatchObject({synchronized:true,readiness:{ready:true}});
  expect(directory).toHaveBeenCalledOnce();expect(refresh).toHaveBeenCalledWith('t',id,null,expect.any(String),expect.any(Function),{syncCatalogue:false});
  const calls=vi.mocked(fetch).mock.calls;expect(JSON.parse(calls[1]![1]!.body as string)).toMatchObject({version:2,hash:envelope.hash});
  expect(db.hrmsPayrollConnection.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({automationError:null})}));
  expect(db.$executeRaw).toHaveBeenCalled();
 });
 it('does not perform work while another process holds the lease',async()=>{db.$queryRaw.mockResolvedValue([]);expect(await synchronizeHrmsAutomation('t')).toEqual({busy:true});expect(fetch).not.toHaveBeenCalled();});
 it('publishes categories and acknowledges the refreshed hash, never the pre-publication hash',async()=>{
  const initial={...envelope,configuration:{...configuration,capabilities:['expense-catalogue-v1']}};
  const categories=EXPENSE_CATEGORY_CATALOGUE.map(({code,label})=>({code,label,active:true,component_id:null,treatment_confirmed:false}));
  const updated={...initial,hash:'b'.repeat(64),configuration:{...initial.configuration,categories}};
  vi.stubGlobal('fetch',vi.fn()
   .mockResolvedValueOnce(new Response(JSON.stringify(initial)))
   .mockResolvedValueOnce(new Response('{}'))
   .mockResolvedValueOnce(new Response(JSON.stringify(updated)))
   .mockResolvedValueOnce(new Response('{}')));
  await synchronizeHrmsAutomation('t');
  const calls=vi.mocked(fetch).mock.calls;
  expect(String(calls[1]![0])).toContain('/catalogues/expense-categories');
  expect(calls[1]![1]).toMatchObject({method:'PUT',redirect:'error'});
  expect(JSON.parse(calls[3]![1]!.body as string)).toMatchObject({hash:updated.hash,version:2});
  const imported=await refresh.mock.calls[0]![4]();
  expect(await imported.json()).toMatchObject({categories});
 });
 it('retains the previous configuration and reports a missing catalogue scope without acknowledging',async()=>{
  vi.stubGlobal('fetch',vi.fn()
   .mockResolvedValueOnce(new Response(JSON.stringify({...envelope,configuration:{...configuration,capabilities:['expense-catalogue-v1']}})))
   .mockResolvedValueOnce(new Response('',{status:403})));
  await expect(synchronizeHrmsAutomation('t')).rejects.toThrow('avenza:catalogue');
  expect(refresh).not.toHaveBeenCalled();expect(fetch).toHaveBeenCalledTimes(2);
  expect(db.hrmsPayrollConnection.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{automationError:expect.stringContaining('avenza:catalogue')}}));
 });
 it('does not import or acknowledge a different connection returned after publication',async()=>{
  const initial={...envelope,configuration:{...configuration,capabilities:['expense-catalogue-v1']}};
  const other='22222222-2222-4222-8222-222222222222';
  vi.stubGlobal('fetch',vi.fn()
   .mockResolvedValueOnce(new Response(JSON.stringify(initial)))
   .mockResolvedValueOnce(new Response('{}'))
   .mockResolvedValueOnce(new Response(JSON.stringify({...initial,connectionId:other,configuration:{...initial.configuration,connectionId:other}}))));
  await expect(synchronizeHrmsAutomation('t')).rejects.toThrow('identity/version');
  expect(refresh).not.toHaveBeenCalled();expect(fetch).toHaveBeenCalledTimes(3);
 });
 it('leaves an older HRMS deployment on its existing behavior',async()=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('',{status:404})));expect(await synchronizeHrmsAutomation('t')).toEqual({legacy:true});expect(refresh).not.toHaveBeenCalled();});
 it('does not automatically opt an existing connection in',async()=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({...envelope,enabled:false}))));expect(await synchronizeHrmsAutomation('t')).toEqual({disabled:true});expect(directory).not.toHaveBeenCalled();expect(refresh).not.toHaveBeenCalled();});
 it('reports a missing live-delivery capability for an already-live attendance connection',async()=>{
  vi.stubEnv('HRMS_PAYROLL_SYNC_ENABLED','false');vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({...envelope,configuration:{...configuration,mode:'live',postingEnabled:true}}))).mockResolvedValueOnce(new Response('{}')));
  expect(await synchronizeHrmsAutomation('t')).toMatchObject({readiness:{ready:false,issues:[{code:'live_delivery_disabled'}]}});
 });
 it('requires a compatible receiver and an eligible additional reviewer',async()=>{
  db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true,finalApproverId:'manager',additionalApproverId:'senior'}}});
  expect(await synchronizeHrmsAutomation('t')).toMatchObject({readiness:{ready:false,issues:expect.arrayContaining([{code:'additional_approval_capability',message:expect.any(String)},{code:'additional_approver',message:expect.any(String)}])}});
 });
 it('acknowledges an assigned manager without broad claim approval access',async()=>{
  vi.mocked(permissionForUser).mockResolvedValue('none');
  db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true,finalApproverId:'manager',additionalApproverId:'senior'}}});
  db.user.findMany.mockReset();db.user.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{id:'manager',role:'manager'},{id:'senior',role:'manager'}]);
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({...envelope,configuration:{...configuration,capabilities:['travel-claim-additional-approval-v1']}}))).mockResolvedValueOnce(new Response('{}')));
  expect(await synchronizeHrmsAutomation('t')).toMatchObject({readiness:{ready:true}});
 });
 it('rejects cross-connection configurations without changing local settings',async()=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(JSON.stringify({...envelope,connectionId:'22222222-2222-4222-8222-222222222222'}))));await expect(synchronizeHrmsAutomation('t')).rejects.toThrow('incompatible');expect(refresh).not.toHaveBeenCalled();expect(db.hrmsPayrollConnection.update).not.toHaveBeenCalled();});
 it('keeps acknowledgment pending after an HRMS version conflict and records recovery diagnostics',async()=>{vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(envelope))).mockResolvedValueOnce(new Response('',{status:409})));await expect(synchronizeHrmsAutomation('t')).rejects.toThrow('409');expect(db.hrmsPayrollConnection.update).not.toHaveBeenCalled();expect(db.hrmsPayrollConnection.updateMany).toHaveBeenCalled();});
});
