import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
const salesFixture=JSON.parse(readFileSync('../../tests/fixtures/dashboard-sales.json','utf8'));
test.use({bypassCSP:true});
test.setTimeout(120000);
for(const scenario of ['employee','manager','senior','md','admin','sparse','offline','restricted','failure','restricted-team','legacy-sales','employee-sales','manager-sales','senior-sales','primary-sales','sales-failure']){
 test(`reference dashboard ${scenario}`,async({page,baseURL},info)=>{
  const personal=['employee','sparse','offline','restricted','failure','employee-sales','primary-sales','sales-failure'].includes(scenario),org=['md','admin','legacy-sales'].includes(scenario);
  const user={id:'fixture-user',name:'Radhakrishnan',email:'fixture@example.test',role:org?'admin':personal?'mr':'manager',tenantId:'fixture-tenant',tenantName:'FIXTURE',permissions:[],designation:scenario==='md'?'Managing Director':org?'System Administrator':personal?'Medical Representative':'Regional Business Manager',departmentName:'Sales & Marketing',roleDashboardEnabled:true,accessScopeRevision:'fixture-1'};
  const views=org?['organisation','self']:personal?['self']:['team','self'];
  const options={employees:[{id:'rep',name:'Meena'}],teams:[{id:'branch',name:'Chennai team'}],teamHeadquarters:[{id:'hq',name:'Chennai'}],headquarters:[{id:'hq',name:'Chennai'}],routes:[],areas:[]};
  const states={calls:scenario==='restricted-team'?'not_permitted':'available',reach:scenario==='restricted-team'?'not_permitted':'available',coverage:['restricted','restricted-team'].includes(scenario)?'not_permitted':scenario==='failure'?'temporarily_unavailable':'available',dcr:'available',callTarget:'available',salesTarget:'available',sales:'available',primaryOrders:'available',secondaryOrders:'available',engagement:'available'};
  const modules=['my_day','attendance','visits','doctors','chemists','stockists','farms','dcr','tour_plan','targets','sales_targets','orders','secondary_orders','territories','samples','inventory','detailing','rcpa',...(['restricted','restricted-team'].includes(scenario)?[]:['coverage'])].filter(m=>scenario!=='restricted-team'||!['visits','orders','secondary_orders','targets','sales_targets'].includes(m));
  const period={current:{from:'2026-10-01',to:'2026-10-31'},previous:{from:'2026-09-01',to:'2026-09-30'}};
  const calls=Array.from({length:31},(_,i)=>({date:`2026-10-${String(i+1).padStart(2,'0')}`,value:scenario==='sparse'?0:(i%4)+1}));
  let count=0;
  if(process.env.DASHBOARD_TEST_DEBUG){page.on('console',m=>{if(m.type()==='error')console.log('fixture-console',m.text().slice(0,400));});page.on('pageerror',e=>console.log('fixture-page-error',e.message));page.on('requestfailed',r=>console.log('fixture-request-failed',new URL(r.url()).pathname,r.failure()?.errorText));page.on('response',r=>{if(/rbac|auth\/refresh/.test(r.url()))console.log('fixture-response',new URL(r.url()).pathname,r.status());});}

  await page.context().addCookies([{name:'pr_sess',value:'1',url:baseURL!}]);
  await page.addInitScript(({user,workspace})=>{localStorage.setItem('pr_auth',JSON.stringify({state:{user,accessToken:null},version:0}));if(workspace)sessionStorage.setItem(`dashboard-v2:${user.tenantId}:${user.id}:${user.accessScopeRevision}`,JSON.stringify({view:'organisation',workspace}));}, {user,workspace:scenario==='admin'?'operations':''});
  if(['employee-sales','manager-sales','senior-sales','primary-sales','sales-failure'].includes(scenario)) await page.addInitScript(({user,primary,personal})=>sessionStorage.setItem(`dashboard-v2:${user.tenantId}:${user.id}:${user.accessScopeRevision}`,JSON.stringify({view:personal?'self':'team',panel:'sales',salesType:primary?'primary':'secondary'})),{user,primary:scenario==='primary-sales',personal});
  await page.route('**/api/v1/**',async route=>{
   const url=new URL(route.request().url()),path=url.pathname;
   let json:unknown={};
   if(path.endsWith('/auth/refresh'))json={accessToken:'fixture-only'};
   else if(path.endsWith('/users/me'))json={user};
   else if(path.endsWith('/rbac/effective'))json={permissions:Object.fromEntries(['dashboard',...modules].map(m=>[m,'full']))};
   else if(path.endsWith('/notifications/count'))json={count:0};
   else if(path.includes('/dashboard/v2/')){
    count++;
    const meta={enabled:true,generatedAt:scenario==='offline'?'2026-10-29T08:00:00Z':new Date().toISOString(),identity:user,scope:org?'organisation':personal?'self':'team',views,timezone:'Asia/Kolkata',basis:'Current authorised reporting hierarchy',period,options,unavailable:scenario==='failure'?['coverage']:[],sectionStates:states,availableModules:modules,hierarchy:{presentation:org?'organisation':['senior','senior-sales'].includes(scenario)?'branches':personal?'individual':'team',activeEmployees:13,branchCount:4}};
    if(path.endsWith('/overview'))json={...meta,today:{date:'2026-10-31',completed:18,planned:8,plannedCompleted:6,additional:2,onDuty:4,activeEmployees:13,total:13,workforce:['Kannan','Divya','Sathish','Mahesh','Priya'].map((name,i)=>({id:`p${i}`,name,state:'active',workType:i===3?'travel':'field',completed:i+2,planned:8})),stops:personal?{total:8,path:'/my-day',items:['Dr. Kumar','City Care Clinic','Dr. Meena','Medi Health'].map((name,i)=>({name,targetType:'doctor',targetId:`d${i}`,sequence:i+1,status:i<3?'completed':'planned'}))}:null},actions:[{label:'My Day',path:'/my-day'},{label:'Log visit',path:'/visits/new'},...(!personal?[{label:'Live Tracking',path:'/live'}]:[])],queues:[{key:'dcr',kind:personal?'action':'review',count:2,label:personal?'Reports to complete':'DCR approvals',oldestAt:'2026-10-30T08:00:00Z',path:'/dcr'},{key:'tour',kind:'waiting',count:1,label:'Tour Plan awaiting approval',oldestAt:'2026-10-30T08:00:00Z',path:'/tour-plan'}]};
    else if(path.endsWith('/performance'))json={...meta,calls:{current:78,previous:60,change:18,percent:30},reach:62,series:calls,plannedSeries:calls.map(p=>({...p,value:4})),salesSeries:calls.map(p=>({date:p.date,primary:p.value*12000,secondary:p.value*8000})),primaryOrders:{value:1120000,count:42},secondaryOrders:{current:620000,previous:500000,change:120000,percent:24},callTarget:{configured:personal?1:12,target:100,actual:78,percent:78},salesTarget:{configured:personal?1:12,target:800000,actual:620000,percent:77.5,period:{label:'October 2026'}},coverage:['restricted','failure'].includes(scenario)?null:{assigned:100,covered:62,percent:62,byType:[{type:'doctor',assigned:60,covered:38},{type:'chemist',assigned:18,covered:12},{type:'stockist',assigned:12,covered:8},{type:'farm',assigned:10,covered:4}],byCategory:[],missingLocation:0,basis:'Assigned client universe'},dcr:{statuses:{draft:1,submitted:2,approved:18,rejected:0},overdue:0,automatic:0},coaching:[{text:'38 assigned clients have not been visited this month.',positive:false,path:'/coverage'},{text:'Calls increased by 18 against the comparable period.',positive:true,path:'/visits'}],exceptions:org?{headquartersAwaitingSetup:2,clientsAwaitingLocation:3,missingCallTargets:4,missingSalesTargets:2}:null,extras:{detailings:{presented:12},rcpa:5,stock:[],samples:[],expiring:[]}};
    else json={...meta,items:['Chennai','Madurai','Coimbatore','Trichy','Salem','Vellore'].map((name,i)=>({id:`branch${i}`,name,active:true,hasReportees:true,headcount:4,calls:24-i*2,plannedCalls:30,reach:18,coverage:{percent:72},target:100000,achieved:72000,targetPeriod:'October 2026',awaitingDcrReview:1})),total:6,page:1,limit:50};
   }
   if(scenario==='sparse'&&path.endsWith('/overview')) {const value=json as {today:Record<string,unknown>};json={...value,queues:[],today:{...value.today,completed:0,planned:0,plannedCompleted:0,additional:0,onDuty:0,total:0,workforce:[],stops:{total:0,path:'/my-day',items:[]}}};}
   if(scenario==='sparse'&&path.endsWith('/performance')) json={...(json as object),calls:{current:0,previous:0,change:0,percent:null},reach:0,coverage:null,sectionStates:{...states,coverage:'not_configured',callTarget:'not_configured',salesTarget:'not_configured'},callTarget:{configured:0,target:null,actual:null,percent:null},salesTarget:{configured:0,target:null,actual:null,percent:null,period:null}};
   if(url.searchParams.get('section')==='sales' && path.endsWith('/performance') && scenario!=='legacy-sales') json={...(json as object),extras:{sales:scenario==='sales-failure'?{...salesFixture.sales,secondary:null,target:{...salesFixture.sales.target,state:'temporarily_unavailable'},sectionStates:{...salesFixture.sales.sectionStates,secondary:'temporarily_unavailable'}}:salesFixture.sales}};
   if(scenario==='legacy-sales'&&path.endsWith('/performance')) delete (json as {salesSeries?:unknown}).salesSeries;
   await route.fulfill({json,headers:{'access-control-allow-origin':baseURL!,'access-control-allow-credentials':'true','access-control-allow-headers':'authorization,content-type,x-request-id','access-control-allow-methods':'GET,POST,OPTIONS'}});
  });
  for(const width of [390,900,1600]){
   await page.setViewportSize({width,height:1000});
   await page.goto('/dashboard');
   await expect(page.getByRole('heading',{name:/Good .*Radhakrishnan/})).toBeVisible({timeout:30000});
   await expect(page.getByRole('heading',{name:scenario==='admin'?'Reporting-branch performance':org?'Organisation sales performance':['employee-sales','primary-sales','sales-failure'].includes(scenario)?'My sales performance':['manager-sales','senior-sales'].includes(scenario)?'Team sales performance':personal?'Calls over time':scenario==='restricted-team'?'Reporting scope':scenario==='senior'?'Reporting-branch performance':'Team call performance',exact:true}).first()).toBeVisible();
   await page.evaluate(()=>{const label=document.createElement('div');label.textContent='FIXTURE PREVIEW';label.style.cssText='position:fixed;top:0;left:50%;z-index:99999;font-size:10px;background:#fef3c7;padding:3px 8px;pointer-events:none';document.body.append(label);});
   if(scenario==='restricted-team'){await expect(page.getByText('Calls increased by 18 against the comparable period.',{exact:true})).toHaveCount(0);await expect(page.getByText('Calls today',{exact:true})).toHaveCount(0);await expect(page.getByRole('heading',{name:'Calls over time',exact:true})).toHaveCount(0);await page.getByRole('button',{name:'Explore team',exact:true}).click();await expect(page.getByRole('columnheader',{name:'Calls / planned',exact:true})).toHaveCount(0);await expect(page.getByRole('columnheader',{name:'Secondary target',exact:true})).toHaveCount(0);}
   if(scenario==='legacy-sales') await expect(page.getByText('Detailed sales are temporarily unavailable. Saved figures remain visible when available.')).toBeVisible();
   if(scenario==='employee-sales'){await expect(page.getByText('₹1,05,026.25',{exact:true}).first()).toBeVisible();const before=count;for(let i=0;i<20;i++)await page.evaluate(i=>window.scrollTo(0,i%2?0:document.body.scrollHeight),i);expect(count).toBe(before);await page.getByLabel('Sales type',{exact:true}).selectOption('primary');await expect(page.getByText('Average order value',{exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Configured target progress',exact:true})).toHaveCount(0);await page.getByLabel('Sales type',{exact:true}).selectOption('secondary');}
   await page.screenshot({path:info.outputPath(`${scenario}-${width}.png`),fullPage:true});
   if(scenario==='employee'&&width===900){
    await expect(page.getByRole('region',{name:'Primary orders overview'})).toContainText('₹11,20,000');
    await expect(page.getByRole('region',{name:'Secondary sales overview'})).toContainText('₹6,20,000');
    const before=count;
    await page.getByRole('button',{name:'View primary orders',exact:true}).click();
    await expect(page.getByLabel('Sales type',{exact:true})).toHaveValue('primary');
    await page.getByRole('button',{name:'Overview',exact:true}).click();
    await page.getByRole('button',{name:'View secondary sales',exact:true}).click();
    await expect(page.getByLabel('Sales type',{exact:true})).toHaveValue('secondary');
    await page.getByRole('button',{name:'Overview',exact:true}).click();
    expect(count).toBeLessThanOrEqual(before+2);
   }
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
   if(scenario==='restricted')await expect(page.getByRole('heading',{name:'Client coverage',exact:true})).toHaveCount(0);
  }
  expect(count).toBeLessThanOrEqual(['employee','employee-sales'].includes(scenario)?12:personal?9:12);
 });
}
