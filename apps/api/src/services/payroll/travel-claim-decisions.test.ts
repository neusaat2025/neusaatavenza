import {beforeEach,describe,it,expect,vi} from 'vitest';
const mock=vi.hoisted(()=>({
 db:{$transaction:vi.fn(),$queryRaw:vi.fn(),tenant:{findUnique:vi.fn()},user:{findFirst:vi.fn(),findMany:vi.fn()},hrmsPayrollConnection:{findFirst:vi.fn()},payrollOutbox:{create:vi.fn()},travelClaim:{findFirst:vi.fn(),update:vi.fn()},travelClaimEvent:{findUnique:vi.fn(),create:vi.fn(),findMany:vi.fn()},travelClaimRevision:{findUnique:vi.fn(),findUniqueOrThrow:vi.fn(),create:vi.fn()}},
 gate:vi.fn(),permission:vi.fn(),subtree:vi.fn(),build:vi.fn(),quote:vi.fn(),notify:vi.fn(),builtinEvidence:vi.fn(),builtinQuote:vi.fn(),
}));
vi.mock('../../db.js',()=>({prisma:mock.db}));
vi.mock('./travel-claims.js',()=>({requireTravelClaimOrganization:mock.gate,travelClaimCalendar:async()=>[],travelClaimDeliveries:async()=>[]}));
vi.mock('../../routes/rbac.js',()=>({permissionForUser:mock.permission}));
vi.mock('../../lib/hierarchy.js',()=>({subtreeUserIds:mock.subtree}));
vi.mock('../../lib/access-control.js',()=>({isTenantAdmin:(a:any)=>a.role==='admin'||a.role==='super_admin'}));
vi.mock('./travel-claim-quote.js',()=>({buildClaimEvidence:mock.build,fetchClaimQuote:mock.quote}));
vi.mock('./travel-claim-builtin.js',async(orig)=>({...await orig<any>(),builtinClaimEvidence:mock.builtinEvidence,builtinQuote:mock.builtinQuote}));
vi.mock('../hr/payroll/expense-payroll.service.js',()=>({allocatePaySource:vi.fn(),paymentStatusFor:async()=>new Map()}));
vi.mock('./notifications.js',()=>({recordPayrollNotification:mock.notify}));
vi.mock('./workday-outbox.js',()=>({supersedeOlderRevisions:vi.fn()}));
import {claimVisibility,decideTravelClaim,startTravelClaimCorrection,reassignTravelClaim} from './travel-claim-decisions.js';
const actor=(id:string)=>({tenantId:'t',sub:id,role:'manager' as const});
const base={id:'c',tenantId:'t',employeeId:'e',connectionId:'local',state:'manager_review',version:3,revision:1,managerId:'m',finalApproverId:'f',alternateId:'a'};
const input={expectedVersion:3,mutationId:'uuid',action:'approve' as const,quoteHash:'q'};
const evidence={submittedAt:'2026-10-26T00:00:00.000Z',period:{configurationHash:'p'},draft:{},days:[],request:{protocolVersion:1,employeeId:'11111111-1111-4111-8111-111111111111',periodId:'p',lines:[{id:'day:2026-10-01',date:'2026-10-01',kind:'mileage',metres:1000,evidenceHash:'a'.repeat(64)}]},evidenceHash:'evidence'};
const quote={periodHash:'b'.repeat(64),quoteHash:'a'.repeat(64),submissionEnabled:true,blockers:[]};
beforeEach(()=>{
 vi.resetAllMocks();mock.db.user.findMany.mockResolvedValue([]);mock.permission.mockResolvedValue('full');mock.subtree.mockResolvedValue([]);
 mock.db.$transaction.mockImplementation(async f=>f(mock.db));mock.db.travelClaim.findFirst.mockResolvedValue(base);
 mock.db.travelClaim.update.mockImplementation(async({data})=>({...base,...data}));
 mock.db.user.findFirst.mockImplementation(async({where})=>({id:where.id,role:'manager',managerId:'m',hrmsStatus:'active'}));
 mock.db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true,finalApproverId:'f',alternateId:'a'}}});
 mock.build.mockResolvedValue(evidence);mock.quote.mockResolvedValue(quote);
 evidence.period.configurationHash=quote.periodHash;
 input.quoteHash=quote.quoteHash;
 mock.db.travelClaimRevision.findUnique.mockResolvedValue({snapshot:{...evidence,quote}});
 mock.db.travelClaimRevision.findUniqueOrThrow.mockResolvedValue({snapshot:{...evidence,quote}});
 mock.db.travelClaimEvent.findMany.mockResolvedValue([]);
 mock.db.hrmsPayrollConnection.findFirst.mockResolvedValue({mode:'shadow',configuration:{capabilities:['travel-claim-shadow-v1']}});
});
describe('durable claim decisions',()=>{
 it('locks and records manager approval before notifying only the final reviewer',async()=>{
  const result=await decideTravelClaim(actor('m'),'c',input);expect(result.claim.state).toBe('final_review');
  expect(mock.db.$queryRaw).toHaveBeenCalled();expect(mock.db.travelClaimEvent.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({action:'approve',detail:expect.objectContaining({completedStages:['manager']})})}));
  expect(mock.notify).toHaveBeenCalledTimes(1);expect(mock.notify.mock.calls[0]![1].userId).toBe('f');
 });
 it('completes both stages in one transaction when manager is final reviewer',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,finalApproverId:'m'});
  const result=await decideTravelClaim(actor('m'),'c',input);expect(result.claim.state).toBe('approved');
  expect(mock.db.travelClaimEvent.create.mock.calls[0]![0].data.detail.completedStages).toEqual(['manager','final']);
  expect(mock.db.payrollOutbox.create.mock.calls[0]![0].data.payload.approvals).toHaveLength(2);
 });
 it('blocks self approval and stale versions without writing a decision',async()=>{
  await expect(decideTravelClaim(actor('e'),'c',input)).rejects.toThrow('self_approval');
  await expect(decideTravelClaim(actor('m'),'c',{...input,expectedVersion:2})).rejects.toThrow('Refresh');
  expect(mock.db.travelClaim.update).not.toHaveBeenCalled();
 });
 it('requires a new revision when evidence changes after submission',async()=>{
  mock.db.travelClaimRevision.findUnique.mockResolvedValue({snapshot:{...evidence,evidenceHash:'old',quote}});
  await expect(decideTravelClaim(actor('m'),'c',input)).rejects.toThrow('new revision');expect(mock.db.travelClaim.update).not.toHaveBeenCalled();
 });
 it('rechecks evidence after acquiring the claim lock',async()=>{
  mock.build.mockResolvedValueOnce(evidence).mockResolvedValueOnce({...evidence,evidenceHash:'changed'});
  await expect(decideTravelClaim(actor('m'),'c',input)).rejects.toThrow('Travel evidence changed');expect(mock.db.travelClaim.update).not.toHaveBeenCalled();
 });
 it('deduplicates a retried decision without another quote or notification',async()=>{
  await decideTravelClaim(actor('m'),'c',input);
  const receipt=mock.db.travelClaimEvent.create.mock.calls[0]![0].data;
  mock.db.travelClaimEvent.findUnique.mockResolvedValue(receipt);mock.quote.mockClear();mock.notify.mockClear();
  expect((await decideTravelClaim(actor('m'),'c',input)).replayed).toBe(true);expect(mock.quote).not.toHaveBeenCalled();expect(mock.notify).not.toHaveBeenCalled();
 });
 it('lets an employee withdraw without network availability',async()=>{
  expect((await decideTravelClaim(actor('e'),'c',{expectedVersion:3,mutationId:'withdraw',action:'withdraw'})).claim.state).toBe('withdrawn');expect(mock.quote).not.toHaveBeenCalled();
 });
 it('freezes the server-derived route and quote in a new immutable revision',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'draft',revision:0});
  const result=await decideTravelClaim(actor('e'),'c',{...input,action:'submit'});expect(result.claim.revision).toBe(1);
  expect(mock.db.travelClaimRevision.create.mock.calls[0]![0].data.snapshot.route).toEqual({managerId:'m',additionalApproverId:null,finalApproverId:'f',alternateId:'a'});
 });
 it('does not approve while the HRMS receiver is unavailable',async()=>{
  mock.quote.mockResolvedValue({...quote,submissionEnabled:false});await expect(decideTravelClaim(actor('m'),'c',input)).rejects.toThrow('not ready');expect(mock.db.$transaction).not.toHaveBeenCalled();
 });
 it('does not expire an already submitted claim when its submission window closes',async()=>{
  mock.quote.mockResolvedValue({...quote,blockers:[{lineId:null,code:'submission_deadline_expired'}]});expect((await decideTravelClaim(actor('m'),'c',input)).claim.state).toBe('final_review');
 });
 it('retries a serialization conflict without duplicating the decision',async()=>{
  mock.db.$transaction.mockRejectedValueOnce({code:'P2034'});
  await decideTravelClaim(actor('m'),'c',input);
  expect(mock.db.$transaction).toHaveBeenCalledTimes(2);expect(mock.db.travelClaimEvent.create).toHaveBeenCalledTimes(1);
 });
 it('starts an owner correction without deleting the approved revision or receipt',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'approved'});
  await startTravelClaimCorrection(actor('e'),'c',{expectedVersion:3,mutationId:'correction',reason:'Correct missing journey'});
  expect(mock.db.travelClaim.update.mock.calls[0]![0].data).toEqual({state:'draft',version:{increment:1}});
  expect(mock.db.travelClaimRevision.create).not.toHaveBeenCalled();expect(mock.db.payrollOutbox.create).not.toHaveBeenCalled();
 });
 it('requires an independent administrator for reassignment',async()=>{
  await expect(reassignTravelClaim({...actor('e'),role:'admin'},'c',{expectedVersion:3,mutationId:'move',reviewerId:'f',reason:'Manager is unavailable'})).rejects.toThrow('own claim');
  expect(mock.db.travelClaim.update).not.toHaveBeenCalled();
 });
 it('audits a pending-stage reassignment and notifies the new reviewer once',async()=>{
  await reassignTravelClaim({...actor('admin'),role:'admin'},'c',{expectedVersion:3,mutationId:'move',reviewerId:'new-manager',reason:'Manager is unavailable'});
  expect(mock.db.travelClaim.update.mock.calls[0]![0].data).toEqual({managerId:'new-manager',version:{increment:1}});
  expect(mock.db.travelClaimEvent.create.mock.calls[0]![0].data.detail).toMatchObject({from:'m',to:'new-manager'});
  expect(mock.notify).toHaveBeenCalledTimes(1);
 });
});

describe('additional approval persistence',()=>{
 it('routes to a non-admin named reviewer and never queues delivery early',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,additionalApproverId:'s'});
  expect((await decideTravelClaim(actor('m'),'c',input)).claim.state).toBe('additional_review');
  expect(mock.notify.mock.calls[0]![1].userId).toBe('s');expect(mock.db.payrollOutbox.create).not.toHaveBeenCalled();
 });
 it('the named manager can complete additional review before final',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'additional_review',additionalApproverId:'s'});
  expect((await decideTravelClaim(actor('s'),'c',input)).claim.state).toBe('final_review');
  expect(mock.notify.mock.calls[0]![1].userId).toBe('f');expect(mock.db.payrollOutbox.create).not.toHaveBeenCalled();
 });
 it('snapshots the alternate for the additional reviewer own claim',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'draft',revision:0});
  mock.db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true,finalApproverId:'f',additionalApproverId:'e',additionalAlternateId:'s'}}});
  mock.db.hrmsPayrollConnection.findFirst.mockResolvedValue({configuration:{capabilities:['travel-claim-additional-approval-v1']}});
  await decideTravelClaim(actor('e'),'c',{...input,action:'submit'});
  expect(mock.db.travelClaimRevision.create.mock.calls[0]![0].data.snapshot.route.additionalApproverId).toBe('s');
 });
 it('blocks new three-stage submission against an older HRMS receiver',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'draft',revision:0});
  mock.db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true,finalApproverId:'f',additionalApproverId:'s'}}});
  await expect(decideTravelClaim(actor('e'),'c',{...input,action:'submit'})).rejects.toThrow('Update HRMS');
  expect(mock.db.travelClaim.update).not.toHaveBeenCalled();
 });
 it('does not add a new stage to an already submitted two-stage route',async()=>{
  mock.db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true,finalApproverId:'new-final',additionalApproverId:'s'}}});
  expect((await decideTravelClaim(actor('m'),'c',input)).claim.state).toBe('final_review');
  expect(mock.notify.mock.calls[0]![1].userId).toBe('f');
 });
 it('delivers all three audited approvals only after final approval',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'final_review',additionalApproverId:'s'});
  mock.db.hrmsPayrollConnection.findFirst.mockResolvedValue({mode:'shadow',configuration:{capabilities:['travel-claim-shadow-v1','travel-claim-additional-approval-v1']}});
  mock.db.travelClaimEvent.findMany.mockResolvedValue([{actorId:'m',createdAt:new Date('2026-10-26T01:00:00Z'),detail:{completedStages:['manager']}},{actorId:'s',createdAt:new Date('2026-10-26T02:00:00Z'),detail:{completedStages:['additional']}}]);
  expect((await decideTravelClaim(actor('f'),'c',input)).claim.state).toBe('approved');
  const payload=mock.db.payrollOutbox.create.mock.calls[0]![0].data.payload;
  expect(payload.route.additionalApproverId).toBe('s');expect(payload.approvals.map((a:any)=>a.stage)).toEqual(['manager','additional','final']);
 });
 it('audits and notifies additional-stage reassignment',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'additional_review',additionalApproverId:'s'});
  await reassignTravelClaim({...actor('admin'),role:'admin'},'c',{expectedVersion:3,mutationId:'move',reviewerId:'replacement',reason:'Reviewer is unavailable'});
  expect(mock.db.travelClaim.update.mock.calls[0]![0].data).toEqual({additionalApproverId:'replacement',version:{increment:1}});
  expect(mock.notify.mock.calls[0]![1].userId).toBe('replacement');
 });
});

describe('travel assignment without module-wide approval permission',()=>{
 beforeEach(()=>mock.permission.mockResolvedValue('none'));
 it('permits the named additional manager and advances to final without delivery',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'additional_review',additionalApproverId:'s'});
  expect((await decideTravelClaim(actor('s'),'c',input)).claim.state).toBe('final_review');
  expect(mock.db.payrollOutbox.create).not.toHaveBeenCalled();
 });
 it('does not turn assignment eligibility into hierarchy approval authority',async()=>{
  mock.subtree.mockResolvedValue(['e']);
  await expect(decideTravelClaim(actor('ancestor'),'c',input)).rejects.toThrow('claim_review_permission_required');
  expect(mock.db.travelClaim.update).not.toHaveBeenCalled();
 });
 it('limits visibility to own claims and recorded assignments when module access is absent',async()=>{
  expect(await claimVisibility(actor('s'))).toEqual({tenantId:'t',OR:[{employeeId:'s'},{managerId:'s'},{additionalApproverId:'s'},{finalApproverId:'s'},{alternateId:'s'}]});
  expect(mock.subtree).not.toHaveBeenCalled();
 });
 it('allows assigned request-information without a quotation',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'additional_review',additionalApproverId:'s'});
  expect((await decideTravelClaim(actor('s'),'c',{...input,action:'return',comment:'Please explain the missing journey'})).claim.state).toBe('returned');
  expect(mock.quote).not.toHaveBeenCalled();expect(mock.db.payrollOutbox.create).not.toHaveBeenCalled();
 });
 it('a built-in payroll claim never mentions HRMS when the quote is stale or blocked',async()=>{
  const builtin={...base,connectionId:null};
  mock.db.travelClaim.findFirst.mockResolvedValue(builtin);
  mock.builtinEvidence.mockResolvedValue(evidence);mock.builtinQuote.mockResolvedValue({...quote,provider:'builtin'});
  const stale=decideTravelClaim(actor('m'),'c',{...input,quoteHash:'c'.repeat(64)});
  await expect(stale).rejects.toThrow('Refresh and review the current quotation before continuing');
  mock.builtinQuote.mockResolvedValue({...quote,provider:'builtin',submissionEnabled:false});
  const blocked=decideTravelClaim(actor('m'),'c',input);
  await expect(blocked).rejects.toThrow('Claim submission is not ready; resolve quotation blockers first');
  await expect(decideTravelClaim(actor('m'),'c',input)).rejects.not.toThrow(/HRMS/);
  expect(mock.db.travelClaim.update).not.toHaveBeenCalled();
 });
 it('a claim priced by an external HRMS still says so',async()=>{
  await expect(decideTravelClaim(actor('m'),'c',{...input,quoteHash:'c'.repeat(64)})).rejects.toThrow('Refresh and review the current HRMS quotation before continuing');
 });
});

describe('route fare claims need HRMS support',()=>{
 const draft={method:'route'},capable={mode:'shadow',configuration:{capabilities:['travel-claim-shadow-v1','travel-claim-route-fare-v1']}};
 const settings=(routeFareEnabled:boolean)=>mock.db.tenant.findUnique.mockResolvedValue({settings:{travelClaims:{enabled:true,routeFareEnabled,finalApproverId:'f',alternateId:'a'}}});
 it('blocks submission when the setting is off or HRMS is older',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'draft',revision:0,draft});
  mock.db.hrmsPayrollConnection.findFirst.mockResolvedValue(capable);settings(false);
  await expect(decideTravelClaim(actor('e'),'c',{...input,action:'submit'})).rejects.toThrow('not enabled');
  settings(true);mock.db.hrmsPayrollConnection.findFirst.mockResolvedValue({mode:'shadow',configuration:{capabilities:['travel-claim-shadow-v1']}});
  await expect(decideTravelClaim(actor('e'),'c',{...input,action:'submit'})).rejects.toThrow('Update HRMS');
  mock.db.hrmsPayrollConnection.findFirst.mockResolvedValue(capable);
  expect((await decideTravelClaim(actor('e'),'c',{...input,action:'submit'})).claim.state).toBe('manager_review');
 });
 it('lets a claim already in review finish after the setting is turned off',async()=>{
  settings(false);mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'final_review',draft});
  mock.db.hrmsPayrollConnection.findFirst.mockResolvedValue(capable);
  mock.db.travelClaimEvent.findMany.mockResolvedValue([{actorId:'m',createdAt:new Date('2026-10-26T01:00:00Z'),detail:{completedStages:['manager']}}]);
  expect((await decideTravelClaim(actor('f'),'c',input)).claim.state).toBe('approved');
 });
 it('does not finally approve against an HRMS without the capability',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,state:'final_review',draft});
  await expect(decideTravelClaim(actor('f'),'c',input)).rejects.toThrow('route fare capability');expect(mock.db.payrollOutbox.create).not.toHaveBeenCalled();
 });
 it('a built-in payroll claim needs only the company setting, never HRMS',async()=>{
  mock.db.travelClaim.findFirst.mockResolvedValue({...base,connectionId:null,state:'draft',revision:0,draft});
  mock.builtinEvidence.mockResolvedValue(evidence);mock.builtinQuote.mockResolvedValue({...quote,provider:'builtin'});
  settings(false);
  await expect(decideTravelClaim(actor('e'),'c',{...input,action:'submit'})).rejects.toThrow('not enabled');
  settings(true);mock.db.hrmsPayrollConnection.findFirst.mockClear();
  expect((await decideTravelClaim(actor('e'),'c',{...input,action:'submit'})).claim.state).toBe('manager_review');
  expect(mock.db.hrmsPayrollConnection.findFirst).not.toHaveBeenCalled();
 });
});
