import {describe,it,expect} from 'vitest';
import {dashboardEmployeeActive,dashboardWorkforce} from './dashboard-workforce.js';
const person=(id:string,managerId:string|null=null)=>({id,managerId,accountStatus:'ACTIVE',hrmsEmployeeId:null as string|null,hrmsStatus:null as string|null});
describe('dashboard workforce status',()=>{
 it('requires HRMS active status for mapped users and local active status for everyone',()=>{
  expect(dashboardEmployeeActive(person('local'))).toBe(true);
  for(const status of ['inactive','terminated','resigned',null])expect(dashboardEmployeeActive({...person('mapped'),hrmsEmployeeId:'hr',hrmsStatus:status})).toBe(false);
  expect(dashboardEmployeeActive({...person('mapped'),hrmsEmployeeId:'hr',hrmsStatus:'active'})).toBe(true);
  expect(dashboardEmployeeActive({...person('locked'),accountStatus:'LOCKED'})).toBe(false);
 });
 it('retains active descendants through inactive reporting links without duplicate roots',()=>{
  const rows=dashboardWorkforce([person('head'),{...person('former','head'),accountStatus:'INACTIVE'},person('rep','former')]);
  expect(rows.map(p=>[p.id,p.managerId])).toEqual([['head',null],['rep','head']]);
 });
 it('retains an active descendant of an inactive root',()=>{
  expect(dashboardWorkforce([{...person('former'),accountStatus:'INACTIVE'},person('rep','former')])).toEqual([person('rep')]);
 });
});
