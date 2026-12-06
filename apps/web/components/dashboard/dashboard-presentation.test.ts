import {describe,it,expect} from 'vitest';
import {dashboardBuckets,preserveDashboardSections,dashboardState} from './dashboard-presentation';
describe('dashboard presentation contracts',()=>{
 it('retains exact totals and marks partial weekly/monthly buckets',()=>{
  for(const length of [7,31,32,120,121,365]){
   const rows=Array.from({length},(_,i)=>({date:new Date(Date.UTC(2026,0,3+i)).toISOString().slice(0,10),value:(i%3)+.25}));
   const buckets=dashboardBuckets(rows);
   expect(buckets.reduce((s,p)=>s+p.value,0)).toBe(rows.reduce((s,p)=>s+p.value,0));
   if(length>31)expect(buckets.some(p=>p.partial)).toBe(true);
   expect(new Set(buckets.map(p=>p.date)).size).toBe(buckets.length);
  }
 });
 it('keeps authorised saved content only for temporarily failed sections',()=>{
  const previous={generatedAt:'old',sectionStates:{calls:'available',coverage:'available'},calls:{current:4},series:[{date:'2026-10-01',value:4}],coverage:{covered:2}};
  const next={generatedAt:'new',sectionStates:{calls:'temporarily_unavailable',coverage:'not_permitted'},calls:null,series:null,coverage:null};
  const merged=preserveDashboardSections<Record<string,unknown>&{generatedAt:string;sectionStates:Record<string,string>}>(next,previous);
  expect(merged.calls).toEqual({current:4});expect(merged.coverage).toBeNull();
  expect(dashboardState(merged,'calls',merged.calls)).toBe('available');expect(dashboardState(merged,'coverage',merged.coverage)).toBe('not_permitted');
  expect(preserveDashboardSections(next).calls).toBeNull();
 });
});
