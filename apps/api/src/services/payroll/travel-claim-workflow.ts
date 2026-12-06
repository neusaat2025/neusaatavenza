/** Pure decision rules. Persistence must lock the claim and compare its version in the same transaction. */
export type ClaimState = 'draft'|'manager_review'|'additional_review'|'final_review'|'approved'|'returned'|'rejected'|'withdrawn';
export type ClaimAction = 'submit'|'approve'|'return'|'reject'|'withdraw';
export interface ClaimWorkflow {
  tenantId:string; employeeId:string; state:ClaimState; version:number; revision:number;
  managerId:string|null; additionalApproverId?:string|null; finalApproverId:string|null; alternateId:string|null;
}
export interface ClaimActor {tenantId:string;id:string;active:boolean;canReview:boolean;reportingEmployeeIds:readonly string[];}
export interface ClaimDecision {state:ClaimState;version:number;revision:number;completedStages:('manager'|'additional'|'final')[];}
function fail(reason:string):never {throw Object.assign(new Error(reason),{statusCode:409});}
export function finalReviewer(claim:ClaimWorkflow):string {
  const reviewer=claim.finalApproverId===claim.employeeId?claim.alternateId:claim.finalApproverId;
  if(!reviewer||reviewer===claim.employeeId)fail('final_approver_required');
  return reviewer;
}
export function transitionClaim(claim:ClaimWorkflow,actor:ClaimActor,action:ClaimAction,expectedVersion:number,comment=''):ClaimDecision {
  if(actor.tenantId!==claim.tenantId||!actor.active)fail('claim_access_denied');
  if(expectedVersion!==claim.version)fail('claim_version_conflict');
  const result=(state:ClaimState,completedStages:('manager'|'additional'|'final')[]=[],revision=claim.revision):ClaimDecision=>({state,completedStages,revision,version:claim.version+1});
  if(action==='submit') {
    if(actor.id!==claim.employeeId)fail('claim_owner_required');
    if(!['draft','returned','rejected','withdrawn'].includes(claim.state))fail('claim_not_editable');
    if(!claim.managerId||claim.managerId===claim.employeeId)fail('manager_required');
    if(claim.additionalApproverId===claim.employeeId)fail('independent_additional_approver_required');
    finalReviewer(claim);
    return result('manager_review',[],claim.revision+1);
  }
  if(action==='withdraw') {
    if(actor.id!==claim.employeeId)fail('claim_owner_required');
    if(!['manager_review','additional_review','final_review'].includes(claim.state))fail('approved_claim_requires_correction');
    return result('withdrawn');
  }
  if(actor.id===claim.employeeId)fail('self_approval_forbidden');
  if(!actor.canReview)fail('claim_review_permission_required');
  if(!['manager_review','additional_review','final_review'].includes(claim.state))fail('claim_not_awaiting_review');
  const final=finalReviewer(claim);
  const managerAuthority=actor.id===claim.managerId||actor.reportingEmployeeIds.includes(claim.employeeId);
  if(claim.state==='manager_review'?!managerAuthority:claim.state==='additional_review'?(!claim.additionalApproverId||actor.id!==claim.additionalApproverId):actor.id!==final)fail('claim_reviewer_required');
  if(action==='return'||action==='reject') {
    if(comment.trim().length<5)fail('decision_reason_required');
    return result(action==='return'?'returned':'rejected');
  }
  if(action!=='approve')fail('invalid_claim_action');
  if(claim.state==='final_review')return result('approved',['final']);
  if(claim.state==='additional_review')return actor.id===final?result('approved',['additional','final']):result('final_review',['additional']);
  if(claim.additionalApproverId&&actor.id!==claim.additionalApproverId)return result('additional_review',['manager']);
  const stages:('manager'|'additional'|'final')[]=['manager'];
  if(claim.additionalApproverId)stages.push('additional');
  return actor.id===final?result('approved',[...stages,'final']):result('final_review',stages);
}
