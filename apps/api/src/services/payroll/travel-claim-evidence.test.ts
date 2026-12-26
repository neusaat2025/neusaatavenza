import {beforeEach,describe,it,expect,vi} from 'vitest';
vi.mock('../../db.js',()=>({prisma:{}}));
import {buildClaimEvidence,previewRouteDays} from './travel-claim-quote.js';
import {sourceHash} from './source-contract.js';

const period={id:'p',connectionId:'11111111-1111-4111-8111-111111111111',year:2026,month:12,start:'2026-12-03',end:'2026-12-05',timezone:'Asia/Kolkata',configurationHash:'a'.repeat(64),opensOn:'2026-12-06',closesOn:null};
const employeeId='22222222-2222-4222-8222-222222222222';
const visits=(...ids:string[])=>({visitEvidence:{qualified:ids.map((clientId,i)=>({visitId:`${clientId}-${i}`,capturedAt:'2026-12-03T05:00:00.000Z',clientType:'doctor',clientId,clearedBy:null})),excluded:[]}});
const row=(date:string,metres:number,calculation:unknown,over={})=>({id:`w-${date}`,sessionId:`s-${date}`,revision:1,workDate:new Date(date),verifiedMetres:metres,reasons:[],attendanceStatus:'eligible',attendanceReview:null,calculation,...over});
const dec=(v:string)=>({toFixed:()=>v});
function database() {
 const unit=(id:string,type:string,parentId:string|null,name=id)=>({id,type,parentId,name});
 const state={
  workdays:[row('2026-12-03',38200,visits('d1','d2')),row('2026-12-04',12000,visits('d3')),row('2026-12-05',0,visits('d1'))] as any[],
  fares:[{id:'ft',orgUnitId:'tambaram',amount:dec('250.00'),effectiveFrom:new Date('2026-01-01')},{id:'fc',orgUnitId:'chengal',amount:dec('400.00'),effectiveFrom:new Date('2026-01-01')}] as any[],
  doctors:[{id:'d1',name:'Dr One',orgUnitId:'area'},{id:'d2',name:'Dr Two',orgUnitId:'chengal'},{id:'d3',name:'Dr Three',orgUnitId:null}] as any[],
  snapshot:null as any,
 };
 const none=async()=>[];
 const db={
  user:{findFirst:async()=>({hrmsEmployeeId:employeeId})},verifiedWorkday:{findMany:async()=>state.workdays},
  hrmsPayrollEnrollment:{findMany:async()=>[{effectiveFrom:new Date('2026-01-01'),effectiveTo:null}]},travelClaimEvent:{findFirst:async()=>null},
  travelClaimRevision:{findUnique:vi.fn(async()=>state.snapshot&&{snapshot:state.snapshot})},
  tourPlan:{findMany:none},approvedTourPlanRevision:{findMany:none},visit:{findMany:none},
  doctor:{findMany:async()=>state.doctors},chemist:{findMany:none},stockist:{findMany:none},farm:{findMany:none},
  orgUnit:{findMany:async()=>[unit('hq','hq',null),unit('tambaram','zone','hq','Tambaram'),unit('area','area','tambaram'),unit('chengal','zone','hq','Chengalpattu')]},
  routeFare:{findMany:vi.fn(async()=>state.fares)},expense:{findMany:none},
 };
 return {db:db as any,state};
}
const claim=(draft:unknown,over={})=>({id:'c',tenantId:'t',employeeId:'e',connectionId:'local',periodSnapshot:period,draft,...over});
const blank={note:'',adjustments:[],expenses:[]};
let mock:ReturnType<typeof database>;
beforeEach(()=>{mock=database();});

describe('kilometre claims are untouched by route fares',()=>{
 it('keeps the exact request and evidence hash produced before route fares existed',async()=>{
  const evidence=await buildClaimEvidence(mock.db,claim(blank));
  expect(evidence.request.lines.map(l=>l.id)).toEqual(['day:2026-12-03','day:2026-12-04']);
  expect(evidence.evidenceHash).toBe('b881d5efc0e0f0b6d78f74d80f7390cc35876624005432b69013b0163543021f');
  expect(evidence).not.toHaveProperty('routeDays');expect(evidence.draft).not.toHaveProperty('method');
  expect(mock.db.routeFare.findMany).not.toHaveBeenCalled();
 });
});

describe('route fare claims',()=>{
 const route={...blank,method:'route'};
 it('pays the highest fare per day, an Area through its Route, and kilometres where no fare applies',async()=>{
  const {request,routeDays,...evidence}=await buildClaimEvidence(mock.db,claim(route));
  expect(request.lines.map(l=>[l.id,l.kind,'amount' in l?l.amount:null])).toEqual([['route:2026-12-03','route_fare','400.00'],['route:2026-12-05','route_fare','250.00'],['day:2026-12-04','mileage',null]]);
  expect(request.lines[1]).toMatchObject({routeId:'tambaram',routeName:'Tambaram',fareId:'ft',calls:1});
  expect(routeDays?.map(d=>[d.paidBy,d.reason])).toEqual([['route',null],['km','client_without_route'],['route',null]]);
  expect(evidence.evidenceHash).toBe(sourceHash({period,draft:evidence.draft,days:evidence.days,request}));
 });
 it('refuses additional kilometres on a fare day but accepts them on a kilometre day',async()=>{
  const extra=(date:string)=>({...route,adjustments:[{id:'33333333-3333-4333-8333-333333333333',date,metres:1000,reason:'Diversion around the bridge',attachmentId:null}]});
  await expect(buildClaimEvidence(mock.db,claim(extra('2026-12-03')))).rejects.toThrow('2026-12-03');
  expect((await buildClaimEvidence(mock.db,claim(extra('2026-12-04')))).request.lines).toHaveLength(4);
 });
 it('still refuses to quote unresolved evidence, while the preview shows it',async()=>{
  mock.state.workdays[0].attendanceStatus='review';
  await expect(buildClaimEvidence(mock.db,claim(route))).rejects.toThrow('Resolve travel evidence');
  expect((await previewRouteDays(mock.db,claim(route)))[0]).toMatchObject({status:'review_required',paidBy:null});
 });
 it('keeps submitted evidence stable through later fare and placement edits',async()=>{
  const submitted=await buildClaimEvidence(mock.db,claim(route));
  mock.state.snapshot=JSON.parse(JSON.stringify(submitted));
  mock.state.fares[1].amount=dec('900.00');mock.state.doctors[0].orgUnitId=null;mock.state.doctors[2].orgUnitId='tambaram';
  const review={state:'manager_review',revision:1};
  expect((await buildClaimEvidence(mock.db,claim(route,review))).evidenceHash).toBe(submitted.evidenceHash);
  // Returned to the employee, it is priced from current settings again.
  expect((await buildClaimEvidence(mock.db,claim(route,{state:'returned',revision:1}))).evidenceHash).not.toBe(submitted.evidenceHash);
  mock.state.workdays[0]=row('2026-12-03',38200,visits('d1'),{id:'w-new',revision:2});
  expect((await buildClaimEvidence(mock.db,claim(route,review))).evidenceHash).not.toBe(submitted.evidenceHash);
 });
});
