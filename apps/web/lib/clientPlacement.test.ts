import {it,expect} from 'vitest';
import {clientPlacementPath} from './clientPlacement';
it('omits absent optional placement levels',()=>{
  expect(clientPlacementPath({name:'Dharmapuri'},null)).toBe('Dharmapuri');
  expect(clientPlacementPath(null,null)).toBe('');
  expect(clientPlacementPath({name:'HQ'},{route:{id:'r',name:'Route'},area:null})).toBe('HQ · Route');
});
