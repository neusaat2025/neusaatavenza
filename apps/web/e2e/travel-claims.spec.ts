import {expect,test,type Page,type BrowserContext} from '@playwright/test';

const period={id:'period-2026-10',start:'2026-09-26',end:'2026-10-25',opensOn:'2026-09-26',closesOn:null,submissionEnabled:true};
const days=[{date:'2026-09-26',status:'no_evidence',verifiedMetres:null,workdays:[]},{date:'2026-09-27',status:'recorded',verifiedMetres:0,workdays:[]}];
async function mockClaims(page:Page,context:BrowserContext,baseURL:string,reviewer=false,additional=false) {
 const user={id:additional?'senior':reviewer?'manager':'employee',tenantId:'tenant',tenantName:'Example Company',name:'Test User',email:'test@example.test',role:reviewer?'manager':'mr',permissions:[]};
 await context.addCookies([{name:'pr_sess',value:'synthetic',url:baseURL}]);
 await page.addInitScript(user=>localStorage.setItem('pr_auth',JSON.stringify({state:{user,accessToken:null},version:0})),user);
 let claim:any={id:'claim1',employeeId:'employee',employee:{name:'Employee One'},periodSnapshot:period,state:additional?'additional_review':reviewer?'manager_review':'draft',version:1,revision:reviewer?1:0,draft:{note:'',adjustments:[],expenses:[]},managerId:'manager',additionalApproverId:additional?'senior':null,finalApproverId:additional?'final':'manager',alternateId:null,days,events:[],revisions:[]};
 const writes:any[]=[];
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1','');
  const method=route.request().method();let body:unknown={rows:[],items:[],unreadCount:0};
  if(path==='/auth/refresh')body={accessToken:'synthetic',user};
  else if(path==='/rbac/effective'){
   if(reviewer)await new Promise(resolve=>setTimeout(resolve,300));
   body={permissions:{dashboard:'read',expenses:'full',...(reviewer?{travel_claim_approvals:additional?'none':'full'}:{})},workspace:'standard'};
  }
  else if(path==='/travel-claims/availability')body={enabled:true};
  else if(path==='/travel-claims/periods')body={periods:[period]};
  else if(path==='/travel-claims'||path==='/travel-claims/team')body={claims:[claim],total:1};
  else if(path==='/travel-claims/claim1/quote')body={version:claim.version,days,quote:{mode:'shadow',quoteHash:'quoted-hash',totalAmount:'50.00',submissionEnabled:true,blockers:[],lines:[{id:'line',date:period.start,amount:'50.00',ratePerKm:'5.00',componentName:'Travel reimbursement'}]}};
  else if(path==='/travel-claims/claim1/decision'){
   const payload=route.request().postDataJSON();writes.push(payload);claim={...claim,state:payload.action==='approve'?(additional?'final_review':'approved'):'manager_review',version:claim.version+1,revision:1};body=claim;
  } else if(path==='/travel-claims/claim1'&&method==='PUT'){
   const payload=route.request().postDataJSON();writes.push(payload);claim={...claim,draft:payload.draft,version:claim.version+1};body=claim;
  } else if(path==='/travel-claims/claim1/review')body=claim;
  else if(path==='/travel-claims/claim1'){
   if(reviewer)return route.fulfill({status:404,json:{message:'Owner-only endpoint'}});
   body={claim,days};
  }
  await route.fulfill({json:body});
 });
 return writes;
}
test('employee can review a custom payroll period, save additions, and submit the quoted version',async({page,context,baseURL},testInfo)=>{
 test.setTimeout(180000);
 const writes=await mockClaims(page,context,baseURL!);
 await page.goto('/expenses/travel?claim=claim1');
 await expect(page.getByRole('heading',{name:'Travel claims',exact:true})).toBeVisible();
 await expect(page.getByText('No workday evidence',{exact:true})).toBeVisible();
 await expect(page.getByText('0.00 km',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Add kilometres',exact:true}).click();
 await page.getByLabel('Additional km',{exact:true}).fill('10');
 await page.getByLabel('Reason (at least 10 characters)').fill('Customer visit missing from recorded travel');
 await expect(page.getByRole('button',{name:'Review current travel and HRMS rates'})).toBeDisabled();
 await page.getByRole('button',{name:'Save draft',exact:true}).click();
 await expect.poll(()=>writes.length).toBe(1);
 expect(writes[0]).toMatchObject({expectedVersion:1,draft:{adjustments:[{metres:10000,date:'2026-09-26'}]}});
 await page.getByRole('button',{name:'Review current travel and HRMS rates'}).click();
 await expect(page.getByText('Shadow quotation:',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Submit for approval',exact:true}).click();
 await expect.poll(()=>writes.length).toBe(2);
 expect(writes[1]).toMatchObject({action:'submit',expectedVersion:2,quoteHash:'quoted-hash'});
 await expect(page.getByRole('button',{name:'Withdraw for revision'})).toBeVisible();
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.screenshot({path:testInfo.outputPath('travel-claim-desktop.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.evaluate(()=>window.scrollTo(0,0));
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await page.screenshot({path:testInfo.outputPath('travel-claim-mobile.png'),fullPage:true});
});
test('manager reviews the quotation and sends a single approval action',async({page,context,baseURL})=>{
 test.setTimeout(180000);
 const writes=await mockClaims(page,context,baseURL!,true);
 await page.goto('/expenses/travel?claim=claim1');
 await expect(page.getByRole('button',{name:'Approve current stage'})).toBeDisabled();
 await page.getByRole('button',{name:'Review current travel and HRMS rates'}).click();
 await page.getByRole('button',{name:'Approve current stage'}).click();
 await expect.poll(()=>writes.length).toBe(1);
 expect(writes[0]).toMatchObject({action:'approve',expectedVersion:1,quoteHash:'quoted-hash'});
 await expect(page.getByRole('button',{name:'Approve current stage'})).toHaveCount(0);
});

test('named additional reviewer approves without admin access and waits for final approval',async({page,context,baseURL})=>{
 const writes=await mockClaims(page,context,baseURL!,true,true);
 await page.goto('/expenses/travel?claim=claim1');
 await expect(page.getByRole('button',{name:'Approve current stage'})).toBeDisabled();
 await page.getByRole('button',{name:'Review current travel and HRMS rates'}).click();
 await page.getByRole('button',{name:'Approve current stage'}).click();
 await expect.poll(()=>writes.length).toBe(1);
 await expect(page.getByRole('button',{name:'Approve current stage'})).toHaveCount(0);
 await expect(page.getByText('final review', {exact:false}).first()).toBeVisible();
});

test('settings save a named optional reviewer and alternate',async({page,context,baseURL},testInfo)=>{
 await mockClaims(page,context,baseURL!,true);
 let saved:any;
 await page.route('**/api/v1/travel-claims/settings**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/approvers'))return route.fulfill({json:{users:[{id:'senior',name:'Senior Manager',role:'manager',travelPermission:'none',expensePermission:'none'},{id:'backup',name:'Alternate Manager',role:'manager',travelPermission:'none',expensePermission:'none'},{id:'final',name:'Final Reviewer'}]}});
  if(route.request().method()==='PUT')saved=route.request().postDataJSON();
  return route.fulfill({json:{serverEnabled:true,settings:saved?{...saved,version:2}:{enabled:true,version:1,finalApproverId:'final',alternateId:null,additionalApproverId:null,additionalAlternateId:null}}});
 });
 await page.goto('/expenses/travel/settings');
 await expect(page.getByRole('option',{name:'Senior Manager (manager)',exact:true})).toHaveCount(4);
 await page.getByRole('combobox',{name:'Additional reviewer (optional)',exact:true}).selectOption('senior');
 await page.getByRole('combobox',{name:'Alternate additional reviewer',exact:true}).selectOption('backup');
 await page.getByLabel('Reason for this change').fill('Introduce senior manager review');
 await page.getByRole('button',{name:'Save approval settings'}).click();
 await expect.poll(()=>saved?.additionalApproverId).toBe('senior');
 expect(saved.additionalAlternateId).toBe('backup');
 await expect(page.getByRole('status')).toContainText('Approval settings saved');
 await page.screenshot({path:testInfo.outputPath('additional-review-settings.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
