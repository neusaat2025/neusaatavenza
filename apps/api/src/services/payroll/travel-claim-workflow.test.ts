import {describe,it,expect} from 'vitest';
import {transitionClaim,ClaimWorkflow,ClaimActor} from './travel-claim-workflow.js';
const claim:ClaimWorkflow={tenantId:'t',employeeId:'e',managerId:'m',finalApproverId:'f',alternateId:'a',state:'manager_review',version:3,revision:1};
const actor=(id:string):ClaimActor=>({tenantId:'t',id,active:true,canReview:true,reportingEmployeeIds:[]});
describe('period travel claim approval',()=>{
 it('requires manager then final approval',()=>{const m=transitionClaim(claim,actor('m'),'approve',3);expect(m.state).toBe('final_review');expect(transitionClaim({...claim,...m},actor('f'),'approve',4).state).toBe('approved');});
 it('collapses both responsibilities into one decision',()=>{expect(transitionClaim({...claim,finalApproverId:'m'},actor('m'),'approve',3).completedStages).toEqual(['manager','final']);});
 it('allows a scoped ancestor only at manager stage',()=>{const senior={...actor('s'),reportingEmployeeIds:['e']};expect(transitionClaim(claim,senior,'approve',3).state).toBe('final_review');expect(()=>transitionClaim({...claim,state:'final_review'},senior,'approve',3)).toThrow('claim_reviewer_required');});
 it('blocks self and cross-tenant approval even for privileged actors',()=>{expect(()=>transitionClaim(claim,actor('e'),'approve',3)).toThrow('self_approval_forbidden');expect(()=>transitionClaim(claim,{...actor('m'),tenantId:'other'},'approve',3)).toThrow('claim_access_denied');});
 it('uses alternate when claimant is final approver',()=>{expect(transitionClaim({...claim,state:'final_review',finalApproverId:'e'},actor('a'),'approve',3).state).toBe('approved');});
 it('blocks stale decisions and withdrawal after final approval',()=>{expect(()=>transitionClaim(claim,actor('m'),'approve',2)).toThrow('claim_version_conflict');expect(()=>transitionClaim({...claim,state:'approved'},actor('e'),'withdraw',3)).toThrow('approved_claim_requires_correction');});
 it('requires explanation for returns and resets review on resubmission',()=>{expect(()=>transitionClaim(claim,actor('m'),'return',3)).toThrow('decision_reason_required');const returned=transitionClaim(claim,actor('m'),'return',3,'Attach receipt');expect(transitionClaim({...claim,...returned},actor('e'),'submit',4)).toMatchObject({state:'manager_review',revision:2,completedStages:[]});});
 it('does not allow an unrelated manager to decide',()=>expect(()=>transitionClaim(claim,actor('x'),'approve',3)).toThrow('claim_reviewer_required'));
});

describe('optional named additional reviewer',()=>{
 const routed={...claim,additionalApproverId:'s'};
 it('requires all three decisions in order',()=>{
  const m=transitionClaim(routed,actor('m'),'approve',3);expect(m).toMatchObject({state:'additional_review',completedStages:['manager']});
  expect(()=>transitionClaim({...routed,...m},actor('f'),'approve',4)).toThrow('claim_reviewer_required');
  const s=transitionClaim({...routed,...m},actor('s'),'approve',4);expect(s).toMatchObject({state:'final_review',completedStages:['additional']});
  expect(transitionClaim({...routed,...s},actor('f'),'approve',5).state).toBe('approved');
 });
 it('does not substitute an arbitrary ancestor for the named reviewer',()=>expect(()=>transitionClaim({...routed,state:'additional_review'},{...actor('other'),reportingEmployeeIds:['e']},'approve',3)).toThrow('claim_reviewer_required'));
 it('deduplicates consecutive manager/additional responsibilities',()=>expect(transitionClaim({...routed,additionalApproverId:'m'},actor('m'),'approve',3)).toMatchObject({state:'final_review',completedStages:['manager','additional']}));
 it('deduplicates consecutive additional/final responsibilities',()=>expect(transitionClaim({...routed,state:'additional_review',finalApproverId:'s'},actor('s'),'approve',3)).toMatchObject({state:'approved',completedStages:['additional','final']}));
 it('deduplicates all three responsibilities',()=>expect(transitionClaim({...routed,additionalApproverId:'m',finalApproverId:'m'},actor('m'),'approve',3).completedStages).toEqual(['manager','additional','final']));
 it('does not skip an intervening reviewer when the manager is also final approver',()=>expect(transitionClaim({...routed,finalApproverId:'m'},actor('m'),'approve',3)).toMatchObject({state:'additional_review',completedStages:['manager']}));
 it('permits withdrawal and return at additional review',()=>{
  expect(transitionClaim({...routed,state:'additional_review'},actor('e'),'withdraw',3).state).toBe('withdrawn');
  expect(transitionClaim({...routed,state:'additional_review'},actor('s'),'return',3,'Explain this mileage').state).toBe('returned');
 });
 it('denies self approval, missing permission, stale decisions and cross-tenant review',()=>{
  expect(()=>transitionClaim({...routed,state:'draft',additionalApproverId:'e'},actor('e'),'submit',3)).toThrow('independent_additional');
  expect(()=>transitionClaim({...routed,state:'additional_review'},actor('e'),'approve',3)).toThrow('self_approval');
  expect(()=>transitionClaim({...routed,state:'additional_review'},{...actor('s'),canReview:false},'approve',3)).toThrow('permission');
  expect(()=>transitionClaim({...routed,state:'additional_review'},actor('s'),'approve',2)).toThrow('version');
  expect(()=>transitionClaim({...routed,state:'additional_review'},{...actor('s'),tenantId:'other'},'approve',3)).toThrow('access_denied');
 });
});
