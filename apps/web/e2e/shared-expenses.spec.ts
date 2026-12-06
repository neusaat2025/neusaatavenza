import {expect,test,type Page,type BrowserContext} from '@playwright/test';
async function setup(page:Page,context:BrowserContext,baseURL:string,owner=false){
 page.on('pageerror',error=>console.error('PAGE ERROR',error.message));
 const user={id:owner?'rep':'manager',tenantId:'t',name:'Test reviewer',role:owner?'mr':'manager',email:'test@example.test'};
 await context.addCookies([{name:'pr_sess',value:'synthetic',url:baseURL}]);
 await page.addInitScript(user=>localStorage.setItem('pr_auth',JSON.stringify({state:{user,accessToken:null},version:0})),user);
 let expense:any={id:'e1',repId:'rep',repName:'Employee One',category:'meals',date:'2026-11-01T00:00:00Z',amount:150,status:owner?'rejected':'pending',currentApproverId:owner?null:'manager',approvalRevision:2,approvalVersion:3,approvalStage:0,approvalRoute:{policyVersion:2,stages:[{stage:'manager',userId:'manager',name:'Reporting manager'},{stage:'additional',userId:'senior',name:'Senior reviewer'},{stage:'final',userId:'final',name:'Final approver'}]},approvalHistory:[],notes:'Customer meeting'};
 const writes:any[]=[];
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1','');let body:any={items:[],rows:[],total:0,unreadCount:0};
  if(path==='/auth/refresh')body={accessToken:'synthetic',user};
  else if(path==='/rbac/effective')body={workspace:'standard',permissions:{dashboard:'read',expenses:owner?'full':'none'}};
  else if(path==='/team')body=[];
  else if(path==='/travel-claims/availability')body={enabled:true};
  else if(path==='/expenses')body={items:[expense],total:1,page:1,totalPages:1};
  else if(path==='/expenses/e1/request-information'){const request=route.request().postDataJSON();writes.push(request);expense={...expense,status:'rejected',currentApproverId:null,approverComment:request.comment,approvalHistory:[{revision:2,action:'information_requested',stages:['manager'],at:new Date().toISOString(),comment:request.comment}]};body=expense;}
  else if(path==='/expenses/e1/approve'){writes.push(route.request().postDataJSON());expense={...expense,approvalStage:1,approvalVersion:4,currentApproverId:'senior',approvalHistory:[{action:'approved',revision:2,stages:['manager'],at:new Date().toISOString(),actorId:'manager'}]};body=expense;}
  else if(path==='/expenses/e1'){if(route.request().method()==='PATCH'){writes.push(route.request().postDataJSON());expense={...expense,status:'pending',approvalRevision:3,currentApproverId:'manager'};}body=expense;}
  await route.fulfill({json:body});
 });return writes;
}
test('general expense approval advances one stage and keeps the claim pending',async({page,context,baseURL},info)=>{
 test.setTimeout(120000);const writes=await setup(page,context,baseURL!);
 await page.goto('/expenses?expense=e1&scope=assigned');
 await expect(page.getByRole('dialog',{name:'Expense claim',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Approve',exact:true}).click();
 await expect.poll(()=>writes.length).toBe(1);expect(writes[0]).toMatchObject({expectedRevision:2,expectedApprovalVersion:3});
 await expect(page.getByText('additional: Senior reviewer: Awaiting review')).toBeVisible();
 await expect(page.getByRole('button',{name:'Approve',exact:true})).toHaveCount(0);
 await page.screenshot({path:info.outputPath('shared-expense-desktop.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await page.screenshot({path:info.outputPath('shared-expense-mobile.png'),fullPage:true});
});
test('owner resubmits the existing rejected claim as a new revision',async({page,context,baseURL})=>{
 const writes=await setup(page,context,baseURL!,true);await page.goto('/expenses?expense=e1');
 await page.getByRole('button',{name:'Revise and resubmit'}).click();
 await page.getByLabel('Amount').last().fill('175');await page.getByRole('button',{name:'Save changes',exact:true}).click();
 await expect.poll(()=>writes.length).toBe(1);expect(writes[0]).toMatchObject({resubmit:true,expectedRevision:2,amount:175,category:'meals'});
});

test('reviewer requests information without approving and records the reason',async({page,context,baseURL})=>{
 const writes=await setup(page,context,baseURL!);await page.goto('/expenses?expense=e1&scope=assigned');
 const action=page.getByRole('button',{name:'Request more information',exact:true});await expect(action).toBeDisabled();
 await page.getByRole('textbox',{name:'Comment (optional)'}).fill('Attach the legible meal receipt');await action.click();
 await expect.poll(()=>writes.length).toBe(1);expect(writes[0]).toMatchObject({expectedRevision:2,expectedApprovalVersion:3,comment:'Attach the legible meal receipt'});
 await expect(page.getByText(/More information requested: Attach the legible/)).toBeVisible();await expect(page.getByRole('button',{name:'Approve',exact:true})).toHaveCount(0);
});
