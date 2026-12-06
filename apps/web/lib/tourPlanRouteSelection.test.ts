import {it,expect} from 'vitest';
import {mergeRouteSelection,type RouteSelection} from './tourPlanRouteSelection';
it('updates only touched Route clients while retaining other selections',()=>{
 const current:RouteSelection={doctor:new Set(['manual','keep']),chemist:new Set(),stockist:new Set(),farm:new Set()};
 const clients=[{id:'d',type:'doctor' as const,route:{id:'r'}},{id:'c',type:'chemist' as const,route:{id:'r'}},{id:'keep',type:'doctor' as const,route:{id:'other'}}];
 const result=mergeRouteSelection(current,clients,new Set(['doctor:d','chemist:c']),new Set(['r']));
 expect([...result.doctor]).toEqual(['manual','keep','d']);expect([...result.chemist]).toEqual(['c']);expect(current.doctor.has('d')).toBe(false);
 const exception=mergeRouteSelection(result,clients,new Set(['chemist:c']),new Set(['r']));expect([...exception.doctor]).toEqual(['manual','keep']);
});
