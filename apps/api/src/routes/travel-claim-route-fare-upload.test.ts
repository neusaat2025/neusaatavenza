import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import Fastify,{type FastifyInstance} from 'fastify';
import multipart from '@fastify/multipart';
const mock=vi.hoisted(()=>({check:vi.fn(),commit:vi.fn(),template:vi.fn(),guard:vi.fn()}));
vi.mock('../db.js',()=>({prisma:{}}));
vi.mock('../services/payroll/route-fare-import.js',()=>({ROUTE_FARE_FILE_LIMIT:1000,checkRouteFareImport:mock.check,commitRouteFareImport:mock.commit,routeFareTemplate:mock.template}));
import {travelClaimRoutes} from './travel-claims.js';

let app:FastifyInstance;
beforeAll(async()=>{
 app=Fastify();await app.register(multipart);
 app.decorate('authenticate',(async()=>{}) as never);
 app.decorate('requirePermission',((module:string,access:string)=>async(req:any)=>{mock.guard(module,access);req.user={tenantId:'t',sub:'admin',role:'admin'};}) as never);
 await app.register(travelClaimRoutes,{prefix:'/travel-claims'});
});
afterAll(()=>app.close());
beforeEach(()=>vi.resetAllMocks());
const upload=(path:string,name='fares.xlsx',size=4)=>{
 const form='--x\r\ncontent-disposition: form-data; name="effectiveFrom"\r\n\r\n2027-01-01\r\n'
  +`--x\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: application/octet-stream\r\n\r\n${'a'.repeat(size)}\r\n--x--\r\n`;
 return app.inject({method:'POST',url:`/travel-claims/route-fares/${path}`,headers:{'content-type':'multipart/form-data; boundary=x'},payload:form});
};
describe('route fare upload endpoints',()=>{
 it('passes the whole file and its fields on, behind full Integrations access',async()=>{
  mock.check.mockResolvedValue({changes:[]});mock.commit.mockResolvedValue({saved:1});
  expect((await upload('import/check')).json()).toEqual({changes:[]});
  expect((await upload('import')).json()).toEqual({saved:1});
  const [actor,file,fields]=mock.check.mock.calls[0]!;
  expect(actor.tenantId).toBe('t');expect(file.toString()).toBe('aaaa');expect(fields).toEqual({effectiveFrom:'2027-01-01'});
  expect(mock.guard.mock.calls).toEqual([['integrations','full'],['integrations','full']]);
 });
 it('refuses other file types, oversized files and requests without a file',async()=>{
  expect((await upload('import/check','fares.csv')).statusCode).toBe(400);
  expect((await upload('import/check','fares.xlsx',2000)).json().message).toContain('no larger than');
  expect((await app.inject({method:'POST',url:'/travel-claims/route-fares/import',payload:{}})).statusCode).toBe(400);
  expect(mock.check).not.toHaveBeenCalled();expect(mock.commit).not.toHaveBeenCalled();
 });
 it('downloads an Excel file for one Headquarter',async()=>{
  mock.template.mockResolvedValue(Buffer.from('x'));
  const res=await app.inject('/travel-claims/route-fares/template?headquarterId=hq');
  expect(res.headers['content-type']).toContain('spreadsheetml');expect(mock.template.mock.calls[0]![1]).toBe('hq');
 });
});
