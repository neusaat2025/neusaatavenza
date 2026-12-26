import {beforeEach,describe,it,expect,vi} from 'vitest';
const db=vi.hoisted(()=>({tenant:{findUnique:vi.fn()},user:{findFirst:vi.fn()},hrmsIntegration:{findUnique:vi.fn()},hrmsPayrollEnrollment:{findMany:vi.fn()},travelClaim:{findFirst:vi.fn(),findUnique:vi.fn(),create:vi.fn(),update:vi.fn()},travelClaimEvent:{findUnique:vi.fn(),create:vi.fn()},$queryRaw:vi.fn(),$executeRaw:vi.fn(),$transaction:vi.fn()}));
vi.mock('../../db.js',()=>({prisma:db}));
// These claims go through an external HRMS: not a company on the built-in payroll.
vi.mock('../entitlements/entitlements.service.js',async(original)=>({...(await original<object>()),isFeatureEnabled:vi.fn().mockResolvedValue(false)}));
vi.mock('./travel-claim-periods.js',async importOriginal=>({...await importOriginal<typeof import('./travel-claim-periods.js')>(),fetchTravelClaimPeriods:vi.fn()}));
import {fetchTravelClaimPeriods} from './travel-claim-periods.js';
import {createTravelClaim,saveTravelClaim} from './travel-claims.js';
const actor={tenantId:'t',sub:'e',role:'mr' as const};
const p={id:'period',connectionId:'11111111-1111-4111-8111-111111111111',year:2026,month:10,start:'2026-09-26',end:'2026-10-25',timezone:'Asia/Kolkata',configurationHash:'a'.repeat(64),opensOn:'2026-10-26',closesOn:null};
const input={expectedVersion:1,mutationId:'22222222-2222-4222-8222-222222222222',draft:{note:'Saved draft'}};
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv('TRAVEL_CLAIMS_ENABLED','true');db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true}}});db.user.findFirst.mockResolvedValue({hrmsEmployeeId:'hr',hrmsStatus:'active'});db.$transaction.mockImplementation(async f=>f(db));db.travelClaim.findFirst.mockResolvedValue({id:'c',tenantId:'t',employeeId:'e',version:1,state:'draft',periodSnapshot:p});db.travelClaim.update.mockResolvedValue({id:'c',version:2});});

describe('opening a payroll-period draft',()=>{
 beforeEach(()=>{
  db.hrmsIntegration.findUnique.mockResolvedValue({isEnabled:true,baseUrl:'https://synthetic.invalid',apiKey:'synthetic'});
  db.hrmsPayrollEnrollment.findMany.mockResolvedValue([{connectionId:'local',effectiveFrom:new Date('2026-09-01'),effectiveTo:null,connection:{mode:'shadow',externalId:p.connectionId}}]);
  vi.mocked(fetchTravelClaimPeriods).mockResolvedValue({protocolVersion:1,connectionId:p.connectionId,enabled:true,periods:[p]});
  db.travelClaim.create.mockResolvedValue({id:'new',version:1});
  // PostgreSQL advisory locks return void, which Prisma cannot deserialize.
  db.$queryRaw.mockRejectedValue(new Error('Failed to deserialize column of type void'));
 });
 it('creates the draft after executing the lock without reading its void result',async()=>{
  await expect(createTravelClaim(actor,p.id)).resolves.toEqual({id:'new',version:1});
  expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  expect(db.$queryRaw).not.toHaveBeenCalled();
  expect(db.travelClaim.create).toHaveBeenCalledWith({data:expect.objectContaining({tenantId:'t',employeeId:'e',connectionId:'local',periodSnapshot:p})});
  expect(db.travelClaimEvent.create).toHaveBeenCalledWith({data:expect.objectContaining({action:'created',claimId:'new'})});
 });
 it('reopens an existing draft without creating another claim or event',async()=>{
  db.travelClaim.findUnique.mockResolvedValue({id:'existing',version:3});
  await expect(createTravelClaim(actor,p.id)).resolves.toEqual({id:'existing',version:3});
  expect(db.travelClaim.create).not.toHaveBeenCalled();
  expect(db.travelClaimEvent.create).not.toHaveBeenCalled();
 });
 it('does not lock or create a claim for a period outside the enrolled catalogue',async()=>{
  await expect(createTravelClaim(actor,'other-period')).rejects.toThrow('not available');
  expect(db.$transaction).not.toHaveBeenCalled();
 });
});
describe('durable draft edits',()=>{
 it('scopes the claim to its owner and records the accepted edit',async()=>{await saveTravelClaim(actor,'c',input);expect(db.travelClaim.findFirst).toHaveBeenCalledWith({where:{id:'c',tenantId:'t',employeeId:'e'}});expect(db.travelClaim.update).toHaveBeenCalledTimes(1);expect(db.travelClaimEvent.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({actorId:'e',version:2,action:'saved'})}));});
 it('does not overwrite a competing edit',async()=>{db.travelClaim.findFirst.mockResolvedValue({version:2,state:'draft',periodSnapshot:p});await expect(saveTravelClaim(actor,'c',input)).rejects.toThrow('Claim changed');expect(db.travelClaim.update).not.toHaveBeenCalled();});
 it('replays an identical mutation without editing again',async()=>{await saveTravelClaim(actor,'c',input);const receipt=db.travelClaimEvent.create.mock.calls[0]![0].data;db.travelClaimEvent.findUnique.mockResolvedValue(receipt);db.travelClaim.update.mockClear();expect((await saveTravelClaim(actor,'c',input)).replayed).toBe(true);expect(db.travelClaim.update).not.toHaveBeenCalled();});
 it('rejects mutation ID reuse with altered content',async()=>{db.travelClaimEvent.findUnique.mockResolvedValue({requestHash:'different'});await expect(saveTravelClaim(actor,'c',input)).rejects.toThrow('reused');expect(db.travelClaim.update).not.toHaveBeenCalled();});
 it('cannot edit a finally approved claim',async()=>{db.travelClaim.findFirst.mockResolvedValue({version:1,state:'approved',periodSnapshot:p});await expect(saveTravelClaim(actor,'c',input)).rejects.toThrow('correction');expect(db.travelClaim.update).not.toHaveBeenCalled();});
 it('does not access claim tables when disabled',async()=>{vi.stubEnv('TRAVEL_CLAIMS_ENABLED','false');await expect(saveTravelClaim(actor,'c',input)).rejects.toThrow('not enabled');expect(db.$transaction).not.toHaveBeenCalled();});
});

describe('choosing how a claim is paid',()=>{
 const saved=()=>db.travelClaim.update.mock.calls[0]![0].data.draft;
 const method=(value:unknown)=>({...input,draft:{note:'Saved draft',method:value}});
 const enable=(routeFareEnabled:boolean)=>db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true,routeFareEnabled}}});
 it('does not add a method to an existing claim',async()=>{await saveTravelClaim(actor,'c',input);expect(saved()).not.toHaveProperty('method');});
 it('refuses route fares until the organization enables them',async()=>{
  await expect(saveTravelClaim(actor,'c',method('route'))).rejects.toThrow('not enabled');expect(db.travelClaim.update).not.toHaveBeenCalled();
  enable(true);await saveTravelClaim(actor,'c',method('route'));expect(saved().method).toBe('route');
 });
 it('keeps the chosen method when an older app omits it',async()=>{
  db.travelClaim.findFirst.mockResolvedValue({id:'c',version:1,state:'draft',periodSnapshot:p,draft:{method:'route'}});
  await saveTravelClaim(actor,'c',input);expect(saved().method).toBe('route');
 });
 it('can always switch back to kilometres',async()=>{
  db.travelClaim.findFirst.mockResolvedValue({id:'c',version:1,state:'draft',periodSnapshot:p,draft:{method:'route'}});
  await saveTravelClaim(actor,'c',method('km'));expect(saved().method).toBe('km');
 });
 it('rejects an unknown method',async()=>{await expect(saveTravelClaim(actor,'c',method('bus'))).rejects.toThrow();});
});
