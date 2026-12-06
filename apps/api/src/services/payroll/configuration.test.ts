import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXPENSE_CATEGORY_CATALOGUE } from './source-contract.js';
const {db} = vi.hoisted(()=>({db:{$transaction:vi.fn(),$executeRaw:vi.fn(),
  hrmsIntegration:{findUnique:vi.fn()},hrmsPayrollConnection:{findUnique:vi.fn(),upsert:vi.fn()},
  user:{findMany:vi.fn()},hrmsPayrollEnrollment:{findMany:vi.fn(),upsert:vi.fn()},auditLog:{create:vi.fn()},
}}));
vi.mock('../../db.js',()=>({prisma:db}));
const {refreshPayrollConfiguration,payrollConfiguration} = await import('./configuration.js');
const id='11111111-1111-4111-8111-111111111111';
const employeeId='22222222-2222-4222-8222-222222222222';
const config={protocolVersion:1,connectionId:id,mode:'shadow',postingEnabled:false,configurationVersion:1,timezone:'Asia/Kolkata',
  enrollments:[{employee_id:employeeId,effective_from:'2026-09-01',effective_to:'2026-09-30'}],categories:[],gradeRates:[],attendanceShiftId:null,
  mileageComponentId:null,mileageTreatmentConfirmed:false,payrollCycle:{enabled:false}};
const request = (payload:unknown=config)=>vi.fn().mockResolvedValue(new Response(JSON.stringify(payload))) as typeof fetch;
beforeEach(()=>{
  vi.resetAllMocks();db.$transaction.mockImplementation(fn=>fn(db));
  db.hrmsIntegration.findUnique.mockResolvedValue({isEnabled:true,baseUrl:'https://hrms.example/api/employees',apiKey:'synthetic-key'});
  db.user.findMany.mockResolvedValue([{id:'rep',hrmsEmployeeId:employeeId}]);
  db.hrmsPayrollEnrollment.findMany.mockResolvedValue([]);db.hrmsPayrollConnection.upsert.mockResolvedValue({id:'local'});
});
describe('HRMS-owned configuration import',()=>{
  const catalogue=EXPENSE_CATEGORY_CATALOGUE.map(({code,label})=>({code,label,active:true,component_id:null,treatment_confirmed:false}));
  it('publishes missing category definitions on manual import and saves the refreshed configuration',async()=>{
    const initial={...config,capabilities:['expense-catalogue-v1']};
    const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(initial)))
      .mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(new Response(JSON.stringify({...initial,categories:catalogue})));
    await refreshPayrollConfiguration('tenant',id,'actor','Sync categories',fetcher);
    const body=JSON.parse(fetcher.mock.calls[1]![1].body);
    expect(body.categories).toContainEqual({code:'travel_fares',label:'Travel tickets & fares',active:true});
    expect(body.categories.every((category:object)=>Object.keys(category).length===3)).toBe(true);
    expect(db.hrmsPayrollConnection.upsert.mock.calls[0]![0].create.configuration.categories).toEqual(catalogue);
  });
  it('preserves inactive categories, custom labels and confirmed mappings without republishing',async()=>{
    const categories=catalogue.map(category=>({...category,active:false,label:'HRMS label',component_id:employeeId,treatment_confirmed:true}));
    const fetcher=request({...config,capabilities:['expense-catalogue-v1'],categories});
    await refreshPayrollConfiguration('tenant',id,'actor','Sync categories',fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(db.hrmsPayrollConnection.upsert.mock.calls[0]![0].create.configuration.categories).toEqual(categories);
  });
  it('publishes only absent codes when some categories already exist',async()=>{
    const initial={...config,capabilities:['expense-catalogue-v1'],categories:catalogue.slice(1)};
    const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(initial)))
      .mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(new Response(JSON.stringify({...initial,categories:catalogue})));
    await refreshPayrollConfiguration('tenant',id,'actor','Sync categories',fetcher);
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({categories:[{code:catalogue[0]!.code,label:catalogue[0]!.label,active:true}]});
  });
  it('does not publish to an unexpected connection',async()=>{
    const fetcher=request({...config,capabilities:['expense-catalogue-v1']});
    await expect(refreshPayrollConfiguration('tenant','wrong','actor','Sync categories',fetcher)).rejects.toThrow('identity');
    expect(fetcher).toHaveBeenCalledOnce();expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('requires the receiver to return the published categories before importing',async()=>{
    const initial={...config,capabilities:['expense-catalogue-v1']};
    const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(initial)))
      .mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(new Response(JSON.stringify(initial)));
    await expect(refreshPayrollConfiguration('tenant',id,'actor','Sync categories',fetcher)).rejects.toThrow('has not returned');
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('binds the key response to the explicitly selected HRMS connection',async()=>{
    await expect(refreshPayrollConfiguration('tenant','wrong','actor','Pilot setup',request())).rejects.toThrow('identity');
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('imports a shadow configuration and exact stable employee binding atomically',async()=>{
    const fetcher=request();
    expect(await refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',fetcher)).toMatchObject({enrollments:1,postingEnabled:false});
    expect(db.hrmsPayrollEnrollment.upsert.mock.calls[0]![0].create).toMatchObject({tenantId:'tenant',repId:'rep',hrmsEmployeeId:employeeId,connectionId:'local'});
    expect(db.auditLog.create).toHaveBeenCalledOnce();
    expect(vi.mocked(fetcher).mock.calls[0]![1]).toMatchObject({redirect:'error'});
  });
  it('skips an employee Avenza does not have, and imports everyone else',async()=>{
    // HRMS runs payroll for everyone; Avenza only holds field reps. Refusing the
    // whole configuration let one HR admin account stop payroll for every rep.
    db.user.findMany.mockResolvedValue([]);
    const result=await refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',request());
    expect(result).toMatchObject({enrollments:0,skipped:[employeeId]});
    expect(db.hrmsPayrollConnection.upsert).toHaveBeenCalledOnce();
    expect(db.hrmsPayrollEnrollment.upsert).not.toHaveBeenCalled();
  });
  // Undeclared, zod stripped it, so no connection ever recorded that HRMS takes
  // a manager's approval — and every approval was dropped before delivery while
  // HRMS went on holding the day. The snapshot has to carry it through.
  it('keeps the capabilities HRMS advertises in the stored configuration',async()=>{
    const capabilities=['expense-receipts-v1','workday-manager-approval-v1'];
    await refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',request({...config,capabilities}));
    const saved=db.hrmsPayrollConnection.upsert.mock.calls[0]![0];
    expect(saved.create.configuration.capabilities).toEqual(capabilities);
    expect(saved.update.configuration.capabilities).toEqual(capabilities);
  });
  it('imports an HRMS that advertises nothing, leaving the capability unset',async()=>{
    await refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',request());
    expect(db.hrmsPayrollConnection.upsert.mock.calls[0]![0].create.configuration.capabilities).toBeUndefined();
  });
  it('rejects overlapping incoming enrollment',async()=>{
    await expect(refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',request({...config,enrollments:[...config.enrollments,...config.enrollments]}))).rejects.toThrow('overlapping');
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('rejects enrollment which collides with another local connection',async()=>{
    db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{connectionId:'other',repId:'rep',effectiveFrom:new Date('2026-09-01'),effectiveTo:null}]);
    await expect(refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',request())).rejects.toThrow('another overlapping');
    expect(db.hrmsPayrollConnection.upsert).not.toHaveBeenCalled();
  });
  it('does not silently remove previously imported enrollment',async()=>{
    db.hrmsPayrollConnection.findUnique.mockResolvedValue({id:'local',mode:'shadow',timezone:config.timezone});
    db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{connectionId:'local',repId:'rep',hrmsEmployeeId:employeeId,effectiveFrom:new Date('2026-09-01'),effectiveTo:null}]);
    await expect(refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',request({...config,enrollments:[]}))).rejects.toThrow('is no longer in HRMS');
  });
  it('names the period and the way out when its end date was edited in HRMS',async()=>{
    // The health card tells admins to add a new period precisely because an
    // edited one lands here, and there is no correction path.
    db.hrmsPayrollConnection.findUnique.mockResolvedValue({id:'local',mode:'shadow',timezone:config.timezone});
    db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{connectionId:'local',repId:'rep',hrmsEmployeeId:employeeId,effectiveFrom:new Date('2026-09-01'),effectiveTo:new Date('2026-09-30')}]);
    const edited = request({...config,enrollments:[{employee_id:employeeId,effective_from:'2026-09-01',effective_to:null}]});
    await expect(refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',edited))
      .rejects.toThrow('now ends never in HRMS but 2026-09-30 here');
    expect(db.hrmsPayrollConnection.upsert).not.toHaveBeenCalled();
  });
  it('recognizes live configuration but rejects malformed versions',()=>{
    expect(payrollConfiguration.safeParse({...config,mode:'live',postingEnabled:true}).success).toBe(true);
    expect(payrollConfiguration.safeParse({...config,configurationVersion:0}).success).toBe(false);
  });
  it('reconciles a versioned enrollment end change without deleting evidence',async()=>{
    db.hrmsPayrollConnection.findUnique.mockResolvedValue({id:'local',timezone:config.timezone,configuration:{configurationVersion:1}});
    db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{connectionId:'local',repId:'rep',hrmsEmployeeId:employeeId,effectiveFrom:new Date('2026-09-01'),effectiveTo:null}]);
    await refreshPayrollConfiguration('tenant',id,null,'Automatic reconciliation',request({...config,configurationVersion:2,capabilities:['coordinated-automation-v1']}));
    expect(db.hrmsPayrollEnrollment.upsert.mock.calls[0]![0].update).toEqual({effectiveTo:new Date('2026-09-30')});
    expect(db.auditLog.create.mock.calls[0]![0].data).toMatchObject({userId:null,diff:{actorKind:'system',enrollmentChanges:[{before:null,after:'2026-09-30'}]}});
  });
  it('retains the last valid configuration when HRMS responds with an older version',async()=>{
    db.hrmsPayrollConnection.findUnique.mockResolvedValue({id:'local',timezone:config.timezone,configuration:{configurationVersion:3}});
    await expect(refreshPayrollConfiguration('tenant',id,null,'Automatic reconciliation',request())).rejects.toThrow('older configuration');
    expect(db.hrmsPayrollConnection.upsert).not.toHaveBeenCalled();
  });
  it('names this server and its flag when the live import is refused',async()=>{
    vi.stubEnv('HRMS_PAYROLL_SYNC_ENABLED','false');
    // "matching rollout flags" left admins guessing which of the two servers to change.
    try {await expect(refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',request({...config,mode:'live',postingEnabled:true}))).rejects.toThrow('HRMS_PAYROLL_SYNC_ENABLED=true');}
    finally {vi.unstubAllEnvs();}
    expect(db.hrmsPayrollConnection.upsert).not.toHaveBeenCalled();
  });
  it('points at the HRMS server when live posting is off there',async()=>{
    vi.stubEnv('HRMS_PAYROLL_SYNC_ENABLED','true');
    try {await expect(refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',request({...config,mode:'live',postingEnabled:false}))).rejects.toThrow('AVENZA_PAYROLL_POSTING_ENABLED');}
    finally {vi.unstubAllEnvs();}
    expect(db.hrmsPayrollConnection.upsert).not.toHaveBeenCalled();
  });
  it('does not follow a redirect or accept an unbound authentication error',async()=>{
    await expect(refreshPayrollConfiguration('tenant',id,'actor','Pilot setup',vi.fn().mockResolvedValue(new Response('',{status:403})))).rejects.toThrow('HTTP 403');
    expect(db.hrmsPayrollConnection.upsert).not.toHaveBeenCalled();
  });
});
