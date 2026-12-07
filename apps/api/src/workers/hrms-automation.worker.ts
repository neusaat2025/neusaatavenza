import { prisma } from '../db.js';
import { synchronizeHrmsAutomation } from '../services/payroll/automation.js';
// Only companies the platform switched the external HRMS add-on on for.
import { externalHrmsAllowed } from '../services/hrms-bridge.js';

export function startHrmsAutomationWorker() {
  let pending:Promise<void>|null=null,closed=false;
  const run=()=>{
    if(pending||closed)return;
    pending=(async()=>{
      const integrations=await prisma.hrmsIntegration.findMany({where:{isEnabled:true},select:{tenantId:true}});
      for(const {tenantId} of integrations){if(closed)break;try{if(!(await externalHrmsAllowed(tenantId)))continue;await synchronizeHrmsAutomation(tenantId);}catch{console.warn('[hrms-automation] synchronization deferred',tenantId);}}
    })().catch(()=>console.warn('[hrms-automation] scan unavailable')).finally(()=>{pending=null;});
  };
  const timer=setInterval(run,300000);timer.unref();run();
  return {name:'hrms-automation',close:async()=>{closed=true;clearInterval(timer);await pending;}};
}
