// Run with local Avenza/HRMS frontends on 3036/3037. Every API request is intercepted.
// No production API or credentials are used, including requests from shared layouts.
const {chromium,expect}=require('../../apps/web/node_modules/@playwright/test');
const fs=require('node:fs');const path=require('node:path');
const id='11111111-1111-4111-8111-111111111111';
const connection={id,name:'Synthetic pilot',api_key_id:id,timezone:'Asia/Kolkata',mode:'shadow',configuration_version:4,attendance_shift_id:id,mileage_component_id:id,mileage_treatment_confirmed:true,mileage_treatment_notes:'Approved policy',mileage_statutory_treatment:{incomeTax:false,pf:false,esi:false,professionalTax:false},travel_claim_preview_enabled:true};
const period={id:id+':2026-12',start:'2026-12-01',end:'2026-12-31',opensOn:'2027-01-01',closesOn:null,submissionsEnabled:true};
const report={connectionId:id,asOf:'2026-11-02T12:00:00Z',rows:[{employeeId:id,employee:'Synthetic Representative',date:'2026-11-01',mode:'shadow',actualMinutes:123,proposedCreditHours:8,currentStatus:null,outcome:'present'}],employeeSummaries:[],claims:[],totals:{forecastAmount:20,approvedPreviewAmount:80,unpriceableDays:1},notice:'Forecasts and claims are separate measures.'};
const user={id:'synthetic',tenantId:'synthetic',name:'Synthetic Admin',tenantName:'Test organization',email:'admin@example.test',role:'admin',permissions:[],effectiveAccess:'full',firstName:'Synthetic',lastName:'Admin',employeeId:'TEST',isSystemAdmin:true};
function answer(url,hrms){const p=url.pathname.replace(/^\/api(?:\/v1)?/,'');
 if(p.includes('/auth/permissions'))return [];
 if(p.includes('/auth/profile')||p.endsWith('/auth/me'))return user;
 if(p.includes('/auth/refresh'))return {user,accessToken:'synthetic'};
 if(p.endsWith('/rbac/effective'))return {permissions:{integrations:'full',expenses:'full',travel_claim_approvals:'full'},workspace:'standard',ai:{enabled:false}};
 if(p.endsWith('/reports'))return report;
 if(p.endsWith('/readiness'))return {connectionId:id,configurationVersion:4,attendanceState:'Shadow',travelState:'Shadow',activation:null,attendanceActivationAvailable:true,period,employees:1,issues:[],ready:true,lastSync:'2026-11-02T12:00:00Z',previewCoverage:{days:10,employees:1}};
 if(p.endsWith('/setup'))return {state:{enabled:true,version:1,policy:{enabled:true,allEmployees:false,departmentIds:[id],divisionIds:[],effectiveFrom:'2026-10-01',historicalFrom:'2026-10-01',rules:{enabled:true,openingOffsetDays:1,closingOffsetDays:null}}},departments:[{id,name:'Field sales'}],divisions:[{id,name:'Pharma'}],employees:[{id,employee_id:'TEST001',first_name:'Synthetic',last_name:'Representative',department_id:id,division_id:id}],proposedHistoricalFrom:'2026-10-01',today:'2026-11-02'};
 if(p.endsWith('/automation-configuration'))return {version:4,hash:'a'.repeat(64)};
 if(p.endsWith('/travel-claims'))return {enabled:true,financeMode:'shadow',periods:[period],items:[]};
 if(p.endsWith('/travel-claims/settings'))return {settings:{enabled:true,version:1,finalApproverId:null,alternateId:null},serverEnabled:true};
 if(p.endsWith('/travel-claims/settings/approvers'))return {users:[]};
 if(p.endsWith('/automation'))return {enabled:true,connections:[{id:'local',externalId:id,mode:'shadow',hrmsUrl:'http://127.0.0.1:3037/attendance-integration?tab=avenza&connection='+id,automationSyncedAt:'2026-11-02T12:00:00Z',automationError:null,automation:{enabled:true,paused:false,activation:null,readiness:{ready:true,issues:[]},configuration:{gradeRates:[],enrollments:[],claimFinance:{mode:'shadow',cutoverDate:null}}}}]};
 if(p.endsWith('/approvals-waiting'))return {days:0,reps:0,oldest:null};
 if(p.endsWith('/coverage'))return {from:'2026-11-01',to:'2026-11-02',days:[],totals:{}};
 if(p.endsWith('/health'))return {syncEnabled:true,integrationEnabled:true,connections:[]};
 if(p.endsWith('/configuration'))return {syncEnabled:true,items:[]};
 if(p.endsWith('/sync-log/stats'))return {success:1,partial:0,failed:0,lastSync:null};
 if(p.endsWith('/employees'))return [];
 if(p==='/admin/integrations/avenza')return {connections:[connection],keys:[],shifts:[],grades:[],components:[],payrollCycle:{enabled:false}};
 if(p==='/admin/integrations/avenza/'+id)return {connection,enrollments:[],rates:[],gradeHistory:[],categories:[],audit:[]};
 if(/workdays|attendance-cases|outbox|incidents|sync-log|payments/.test(p))return {items:[],total:0,mode:'shadow'};
 if(/notification|inbox/.test(p))return {items:[],notifications:[],unreadCount:0,total:0};
 return {};
}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const output=path.join(require('node:os').tmpdir(),'avenza-workspace-smoke');fs.mkdirSync(output,{recursive:true});
 try{for(const hrms of (process.env.SMOKE_APP==='avenza'?[false]:[true,false])){
  const port=hrms?3037:3036,origin=`http://127.0.0.1:${port}`;
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Browser error:',e.message)});
  page.on('console',m=>{if(m.type()==='error')console.error('Browser console:',m.text())});
  page.on('requestfailed',r=>console.error('Request failed:',r.url(),r.failure()?.errorText));
  const token='x.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+3600})).toString('base64')+'.x';
  await context.addCookies(hrms?[{name:'token',value:token,url:origin},{name:'user',value:encodeURIComponent(JSON.stringify(user)),url:origin}]:[{name:'pr_sess',value:'1',url:origin}]);
  if(!hrms)await page.addInitScript(u=>{
   localStorage.setItem('pr_auth',JSON.stringify({state:{user:u,accessToken:null},version:0}));
   // A local production build can contain the development HTTP API address.
   // Route that fixture traffic through HTTPS so the real production CSP stays enabled.
   // page.route below intercepts every request to this reserved, non-existent host.
   const fetch=window.fetch.bind(window);window.fetch=(input,init)=>{if(typeof input==='string'){const url=new URL(input,location.href);if(['localhost','127.0.0.1'].includes(url.hostname)&&url.port==='4000'){url.protocol='https:';url.hostname='synthetic.invalid';url.port='';return fetch(url.href,init);}}return fetch(input,init);};
  },user);
  await page.route('**/*',async route=>{const u=new URL(route.request().url());const local=u.origin===origin;if(local&&!u.pathname.startsWith('/api'))return route.continue();if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:{'access-control-allow-origin':origin,'access-control-allow-credentials':'true','access-control-allow-headers':'*'}});return route.fulfill({json:answer(u,hrms),headers:{'access-control-allow-origin':origin,'access-control-allow-credentials':'true'}});});
  const target=hrms?`/attendance-integration?tab=avenza&connection=${id}&section=overview`:'/settings/integrations/payroll?section=overview';
  await page.goto(origin+target,{waitUntil:'domcontentloaded',timeout:120000});
  const nav=page.getByRole('navigation',{name:hrms?'Avenza workspace':'HRMS workspace'});await expect(nav).toBeVisible({timeout:90000});
  await nav.getByRole('button',{name:'Settings',exact:true}).click();await expect(page).toHaveURL(/section=settings/);
  if(hrms){await page.getByRole('button',{name:'Configure automatic operations',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();await page.getByRole('button',{name:'Close editor'}).click();}
  await page.reload({waitUntil:'domcontentloaded'});await expect(nav).toBeVisible({timeout:60000});await expect(page).toHaveURL(/section=settings/);
  await nav.getByRole('button',{name:'Attendance',exact:true}).click();await expect(page.getByText(hrms?'Attendance comparison':'HRMS attendance comparison',{exact:true})).toBeVisible();
  await expect(page.getByRole('cell',{name:'Synthetic Representative',exact:true})).toBeVisible();
  if(!hrms){
   for(const format of ['CSV','Excel']){const pending=page.waitForEvent('download');await page.getByRole('button',{name:format,exact:true}).click();const download=await pending;const file=await download.path();if(format==='CSV'){const text=fs.readFileSync(file,'utf8');if(!text.includes('Synthetic Representative')||!text.includes('asOf'))throw new Error('CSV content or metadata missing');}else{const xlsx=require('../../apps/web/node_modules/xlsx');const workbook=xlsx.readFile(file);if(!workbook.SheetNames.includes('Report filters')||!workbook.SheetNames.includes('Daily detail'))throw new Error('Excel sheets missing');}}
  }
  await page.screenshot({path:path.join(output,(hrms?'hrms':'avenza')+'-desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});await nav.getByRole('button',{name:'Overview',exact:true}).click();await expect(page).toHaveURL(/section=overview/);await expect(page.getByText(hrms?'Connection overview':'Readiness and next steps',{exact:true})).toBeVisible();await page.screenshot({path:path.join(output,(hrms?'hrms':'avenza')+'-mobile.png'),fullPage:true});
  if(errors.length)throw new Error((hrms?'HRMS':'Avenza')+' browser errors: '+errors.join('; '));
  console.log((hrms?'HRMS':'Avenza')+' workspace: sections, URL persistence, report and narrow viewport passed');await context.close();
 }}finally{await browser.close();}
 console.log('Screenshots: '+output);
})().catch(e=>{console.error(e);process.exit(1)});
