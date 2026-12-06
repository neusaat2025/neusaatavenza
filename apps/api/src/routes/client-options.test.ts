import Fastify from 'fastify';
import {it,expect,vi} from 'vitest';
const db = vi.hoisted(()=>({doctor:{findMany:vi.fn()}}));
vi.mock('../db.js',()=>({prisma:db}));
vi.mock('../lib/access-control.js',()=>({operationalTerritoryIds:vi.fn().mockResolvedValue(null)}));
import {clientOptionRoutes} from './client-options.js';
it('includes actual doctor qualification and category for operational consumers',async()=>{
  db.doctor.findMany.mockResolvedValue([{id:'d',name:'Doctor',qualification:'BVSc',specialty:'Veterinary',tier:'B',hospital:null,territoryId:'hq',territoryRef:{id:'hq',name:'HQ'},orgUnit:null}]);
  const app=Fastify();
  app.decorate('authenticate',async(req:any)=>{req.user={tenantId:'t',sub:'u',role:'admin'};});
  await app.register(clientOptionRoutes,{prefix:'/clients'});
  const response=await app.inject('/clients/options?type=doctor');
  expect(response.statusCode).toBe(200);
  expect(response.json().items[0]).toMatchObject({qualification:'BVSc',tier:'B',specialty:'Veterinary'});
  expect(db.doctor.findMany.mock.calls[0]![0].select).toMatchObject({qualification:true,tier:true,hospital:true});
  await app.close();
});
