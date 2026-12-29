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
  else if(path==='/travel-claims/route-fares')body={today:'2026-10-01',clientsWithoutRoute:null,headquarters:[],routes:[]};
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

const routeDay=(date:string,over:object={})=>({date,status:'recorded',verifiedMetres:38200,workType:'field',paidBy:'route',reason:null,fare:{fareId:'f',routeId:'c',routeName:'Chengalpattu',amount:'400.00',calls:2},
 routes:[{routeId:'c',name:'Chengalpattu',calls:2,amount:'400.00',fareId:'f'},{routeId:'t',name:'Tambaram',calls:4,amount:'250.00',fareId:'g'}],calls:{total:6,planned:5,additional:1},clientsWithoutRoute:[],excludedCalls:[],plannedRoutesWithoutCalls:[],otherTravelExpenses:[],evidenceHash:'h',...over});

test('employee switches a claim to route fares and sees each day before saving',async({page,context,baseURL},testInfo)=>{
 const writes=await mockClaims(page,context,baseURL!);
 await page.route('**/api/v1/travel-claims/availability',route=>route.fulfill({json:{enabled:true,routeFareEnabled:true}}));
 await page.route('**/api/v1/travel-claims/claim1/route-days',route=>route.fulfill({json:{version:1,routeDays:[
  routeDay('2026-09-26',{otherTravelExpenses:[{category:'travel_fares',amount:'90.00'}],plannedRoutesWithoutCalls:['Guindy']}),
  routeDay('2026-09-27',{paidBy:'km',reason:'client_without_route',fare:null,routes:[],calls:{total:1,planned:null,additional:null},clientsWithoutRoute:['Dr Nine']})]}}));
 await page.goto('/expenses/travel?claim=claim1');
 await expect(page.getByRole('radio',{name:/Travelled kilometres/})).toBeChecked();
 await page.getByRole('radio',{name:/Route fare/}).check();
 const paid=page.getByRole('row',{name:/2026-09-26/});
 await expect(paid).toContainText('Tambaram');await expect(paid).toContainText('5 planned, 1 additional');await expect(paid).toContainText('Route fare');
 await expect(paid).toContainText('Check for a double claim');await expect(paid).toContainText('Planned but no verified call: Guindy');
 const fallback=page.getByRole('row',{name:/2026-09-27/});
 await expect(fallback).toContainText('Clients have no Route');await expect(fallback).toContainText('Dr Nine');
 await page.getByRole('button',{name:'Save draft',exact:true}).click();
 await expect.poll(()=>writes.length).toBe(1);
 expect(writes[0].draft.method).toBe('route');
 await page.screenshot({path:testInfo.outputPath('route-days.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

test('the method choice stays hidden until the organization enables route fares',async({page,context,baseURL})=>{
 await mockClaims(page,context,baseURL!);
 await page.goto('/expenses/travel?claim=claim1');
 await expect(page.getByLabel('Claim notes')).toBeVisible();
 await expect(page.getByRole('radio',{name:/Route fare/})).toHaveCount(0);
});

test('an administrator sets a dated fare for one Route',async({page,context,baseURL},testInfo)=>{
 await mockClaims(page,context,baseURL!,true);
 let saved:any;
 await page.route('**/api/v1/travel-claims/settings**',route=>route.fulfill({json:route.request().url().includes('approvers')?{users:[]}:{serverEnabled:true,settings:{enabled:true,generalExpensesEnabled:false,routeFareEnabled:true,version:1,finalApproverId:null,alternateId:null,additionalApproverId:null,additionalAlternateId:null}}}));
 await page.route('**/api/v1/travel-claims/route-fares**',route=>{
  if(route.request().method()==='POST'){saved=route.request().postDataJSON();return route.fulfill({json:{fare:{}}});}
  const chosen=route.request().url().includes('headquarterId');
  return route.fulfill({json:{today:'2026-12-26',clientsWithoutRoute:chosen?3:null,headquarters:[{id:'hq',name:'Chennai',routes:2,routesWithoutFare:1}],
   routes:chosen?[{id:'t',name:'Tambaram',current:{amount:'250.00',effectiveFrom:'2026-01-01'},upcoming:[{amount:'300.00',effectiveFrom:'2027-01-01'}],history:[]},{id:'g',name:'Guindy',current:null,upcoming:[],history:[]}]:[]}});
 });
 await page.goto('/expenses/travel/settings');
 await expect(page.getByLabel('Let employees choose route fares instead of kilometres')).toBeChecked();
 await page.getByLabel('Headquarter').selectOption('hq');
 await expect(page.getByText('3 clients in this Headquarter have no Route.',{exact:false})).toBeVisible();
 await expect(page.getByText('No fare: days are paid by kilometres')).toBeVisible();
 await page.getByRole('button',{name:'Set fare for Guindy'}).click();
 await page.getByLabel('Amount per day (INR)').fill('180.5');
 await expect(page.getByRole('button',{name:'Save fare'})).toBeDisabled();
 await page.getByLabel('Reason for this fare').fill('Agreed fare for the new route');
 await page.getByRole('button',{name:'Save fare'}).click();
 await expect.poll(()=>saved).toEqual({routeId:'g',amount:'180.50',effectiveFrom:'2026-12-26',reason:'Agreed fare for the new route'});
 await page.screenshot({path:testInfo.outputPath('route-fares.png'),fullPage:true});
});

test('an administrator reaches expense settings while travel claims are still off',async({page,context,baseURL},testInfo)=>{
 await mockClaims(page,context,baseURL!);
 const admin={id:'admin',tenantId:'tenant',tenantName:'Example Company',name:'Admin User',email:'admin@example.test',role:'admin',permissions:[]};
 await page.addInitScript(user=>localStorage.setItem('pr_auth',JSON.stringify({state:{user,accessToken:null},version:0})),admin);
 await page.route('**/api/v1/auth/refresh',route=>route.fulfill({json:{accessToken:'synthetic',user:admin}}));
 await page.route('**/api/v1/rbac/effective',route=>route.fulfill({json:{permissions:{dashboard:'read',expenses:'full',integrations:'full'},workspace:'standard'}}));
 await page.route('**/api/v1/travel-claims/availability',route=>route.fulfill({json:{enabled:false,routeFareEnabled:false}}));
 await page.route('**/api/v1/travel-claims/settings**',route=>route.fulfill({json:route.request().url().includes('approvers')?{users:[]}:{serverEnabled:true,settings:{enabled:false,generalExpensesEnabled:false,routeFareEnabled:false,version:0,finalApproverId:null,alternateId:null,additionalApproverId:null,additionalAlternateId:null}}}));
 await page.goto('/expenses');
 await expect(page.getByRole('link',{name:'Travel by payroll period'})).toHaveCount(0);
 await expect(page.locator('main').getByRole('link',{name:'Expense settings'})).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('expenses-admin.png')});
 await page.locator('main').getByRole('link',{name:'Expense settings'}).click();
 await expect(page).toHaveURL(/\/settings\/expenses$/);
 await expect(page.getByRole('heading',{name:'Expense approval settings'})).toBeVisible();
 await page.keyboard.press('Control+k');
 await page.getByPlaceholder(/search/i).last().fill('Expense approval settings');
 await expect(page.getByText('No pages match')).toHaveCount(0);
 await expect(page.getByRole('dialog').getByText('Expense settings')).toBeVisible();
});

test('an administrator checks an Excel file of fares, then saves only its valid rows',async({page,context,baseURL},testInfo)=>{
 await mockClaims(page,context,baseURL!,true);
 const sent:string[]=[];
 await page.route('**/api/v1/travel-claims/settings**',route=>route.fulfill({json:route.request().url().includes('approvers')?{users:[]}:{serverEnabled:true,settings:{enabled:true,generalExpensesEnabled:false,routeFareEnabled:true,version:1,finalApproverId:null,alternateId:null,additionalApproverId:null,additionalAlternateId:null}}}));
 await page.route('**/api/v1/travel-claims/route-fares**',route=>route.fulfill({json:{today:'2026-12-29',clientsWithoutRoute:null,headquarters:[{id:'hq',name:'Chennai',routes:2,routesWithoutFare:1}],routes:[]}}));
 await page.route('**/api/v1/travel-claims/route-fares/template',route=>route.fulfill({body:'xlsx',contentType:'application/octet-stream'}));
 await page.route('**/api/v1/travel-claims/route-fares/import/check',route=>route.fulfill({json:{previewHash:'a'.repeat(64),unchanged:3,
  changes:[{row:2,routeId:'g',headquarter:'Chennai',route:'Guindy',before:null,amount:'180.00',effectiveFrom:'2027-01-01'}],
  problems:[{row:9,route:'Brand New',message:'This is not an active Route in your organization. New Routes are not created here; add them in the Org Chart'}]}}));
 await page.route('**/api/v1/travel-claims/route-fares/import',route=>{sent.push(route.request().postData()??'');
  return sent.length===1?route.fulfill({status:409,json:{statusCode:409,error:'Conflict',message:'Check the file again'}}):route.fulfill({json:{saved:1,unchanged:3,skipped:1}});});
 await page.goto('/expenses/travel/settings');
 await page.getByText('Update many fares with Excel').click();
 const download=page.waitForEvent('download');
 await page.getByRole('button',{name:'Download template for all Headquarters'}).click();
 expect((await download).suggestedFilename()).toBe('route-fares.xlsx');
 await expect(page.getByRole('button',{name:'Check file'})).toBeDisabled();
 await page.getByLabel('Completed template (.xlsx)').setInputFiles({name:'route-fares.xlsx',mimeType:'application/octet-stream',buffer:Buffer.from('xlsx')});
 await page.getByRole('button',{name:'Check file'}).click();
 const result=page.getByRole('group',{name:'Upload check'});
 await expect(result).toContainText('1 fare to save, 3 already the same, 1 row with a problem.');
 await expect(result).toContainText('Row 9, Brand New');
 await expect(page.getByRole('button',{name:'Save 1 fare'})).toBeDisabled();
 await result.getByLabel('Reason for these fares').fill('Annual fare revision');
 await page.screenshot({path:testInfo.outputPath('route-fare-upload.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await page.getByRole('button',{name:'Save 1 fare'}).click();
 await expect(page.getByText('Check the file again',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Save 1 fare'}).click();
 await expect(page.getByText('1 fare saved. 1 row was left out.')).toBeVisible();
 expect(sent[1]).toContain('Annual fare revision');expect(sent[1]).toContain('a'.repeat(64));
});
