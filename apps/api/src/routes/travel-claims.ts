import type {FastifyPluginAsync,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {prisma} from '../db.js';
import {requireTravelClaims,employeeClaimPeriods,createTravelClaim,saveTravelClaim,employeeTravelClaim} from '../services/payroll/travel-claims.js';
import {claimVisibility,readTravelClaim,quoteEmployeeClaim,decideTravelClaim,startTravelClaimCorrection,reassignTravelClaim} from '../services/payroll/travel-claim-decisions.js';
import {requireTravelClaimOrganization,travelClaimAvailability} from '../services/payroll/travel-claims.js';
import {getTravelClaimSettings,saveTravelClaimSettings,listTravelClaimApprovers} from '../services/payroll/travel-claim-settings.js';
import {listRouteFares,saveRouteFare} from '../services/payroll/route-fares.js';
import {ROUTE_FARE_FILE_LIMIT,checkRouteFareImport,commitRouteFareImport,routeFareTemplate} from '../services/payroll/route-fare-import.js';
import {previewRouteDays} from '../services/payroll/travel-claim-quote.js';
import {builtinRouteDays} from '../services/payroll/travel-claim-builtin.js';
import {permissionForUser,accessAtLeast} from './rbac.js';
import {claimReportFilter,claimReportWhere,exportTravelClaims} from '../services/payroll/travel-claim-report.js';
/** One .xlsx plus its text fields. Read whole, so a check and a save see the same bytes. */
async function routeFareUpload(req:FastifyRequest) {
 const bad=(message:string)=>Object.assign(new Error(message),{statusCode:400});
 if(!req.isMultipart())throw bad('Choose the Route fares Excel file to upload');
 const fields:Record<string,string>={};let file:Buffer|undefined;
 try {
  for await(const part of req.parts({limits:{files:1,fields:3,parts:4,fileSize:ROUTE_FARE_FILE_LIMIT,fieldSize:4000}})) {
   if(part.type==='file'){
    if(part.fieldname!=='file'||!/\.xlsx$/i.test(part.filename))throw bad('Only the .xlsx template downloaded from Route fares is accepted');
    file=await part.toBuffer();
   }else fields[part.fieldname]=String(part.value);
  }
 } catch(error) {
  if(String((error as {code?:string}).code).startsWith('FST_'))throw bad('Upload one .xlsx file, no larger than 5 MB');
  throw error;
 }
 if(!file)throw bad('Choose the Route fares Excel file to upload');
 return {file,fields};
}
export const travelClaimRoutes:FastifyPluginAsync=async app=>{
 app.get('/availability',{preHandler:app.authenticate},req=>travelClaimAvailability(req.user.tenantId));
 app.get('/settings',{preHandler:app.requirePermission('integrations','full')},req=>getTravelClaimSettings(req.user));
 app.get('/settings/approvers',{preHandler:app.requirePermission('integrations','full')},req=>listTravelClaimApprovers(req.user,z.object({search:z.string().max(100).default('')}).parse(req.query).search));
 app.put('/settings',{preHandler:app.requirePermission('integrations','full')},req=>saveTravelClaimSettings(req.user,req.body));
 app.get('/route-fares',{preHandler:app.requirePermission('integrations','full')},req=>listRouteFares(req.user,z.object({headquarterId:z.string().min(1).max(100).optional()}).parse(req.query).headquarterId));
 app.post('/route-fares',{preHandler:app.requirePermission('integrations','full')},req=>saveRouteFare(req.user,req.body));
 app.get('/route-fares/template',{preHandler:app.requirePermission('integrations','full')},async(req,reply)=>{
  const file=await routeFareTemplate(req.user,z.object({headquarterId:z.string().min(1).max(100).optional()}).parse(req.query).headquarterId);
  return reply.header('cache-control','no-store').header('content-disposition','attachment; filename="route-fares.xlsx"').type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(file);
 });
 app.post('/route-fares/import/check',{preHandler:app.requirePermission('integrations','full')},async req=>{
  const {file,fields}=await routeFareUpload(req);
  return checkRouteFareImport(req.user,file,fields);
 });
 app.post('/route-fares/import',{preHandler:app.requirePermission('integrations','full')},async req=>{
  const {file,fields}=await routeFareUpload(req);
  return commitRouteFareImport(req.user,file,fields);
 });
 app.get('/periods',{preHandler:app.requirePermission('expenses','read')},req=>employeeClaimPeriods(req.user));
 app.get('/team',{preHandler:app.authenticate},async req=>{
  await requireTravelClaimOrganization(req.user);
  const query=claimReportFilter.parse(req.query);
  const where=await claimReportWhere(req.user,query);
  const [claims,total]=await Promise.all([prisma.travelClaim.findMany({where,include:{employee:{select:{id:true,name:true}}},orderBy:[{updatedAt:'desc'},{id:'asc'}],take:50,skip:(query.page-1)*50}),prisma.travelClaim.count({where})]);
  return {claims,total,page:query.page};
 });
 app.get('/report.csv',{preHandler:app.authenticate},async(req,reply)=>{
  const csv=await exportTravelClaims(req.user,claimReportFilter.parse(req.query));
  return reply.header('content-type','text/csv; charset=utf-8').header('content-disposition','attachment; filename="travel-claims.csv"').send(csv);
 });
 app.get('/',{preHandler:app.requirePermission('expenses','read')},async req=>{
  await requireTravelClaims(req.user);
  return {claims:await prisma.travelClaim.findMany({where:{tenantId:req.user.tenantId,employeeId:req.user.sub},orderBy:{updatedAt:'desc'},take:100})};
 });
 app.post('/',{preHandler:app.requirePermission('expenses','write')},async req=>{
  const input=z.object({periodId:z.string().min(1).max(160)}).strict().parse(req.body);
  return createTravelClaim(req.user,input.periodId);
 });
 app.get('/:id',{preHandler:app.requirePermission('expenses','read')},req=>employeeTravelClaim(req.user,z.object({id:z.string().min(1)}).parse(req.params).id));
 app.get('/:id/review',{preHandler:app.authenticate},req=>readTravelClaim(req.user,z.object({id:z.string().min(1)}).parse(req.params).id));
 app.get('/:id/route-days',{preHandler:app.authenticate},async req=>{
  const claim=await readTravelClaim(req.user,z.object({id:z.string().min(1)}).parse(req.params).id);
  return {version:claim.version,routeDays:claim.connectionId===null?await builtinRouteDays(prisma,claim):await previewRouteDays(prisma,{...claim,connectionId:claim.connectionId})};
 });
 app.post('/:id/quote',{preHandler:app.authenticate},async req=>{
  return quoteEmployeeClaim(req.user,z.object({id:z.string().min(1)}).parse(req.params).id);
 });
 app.post('/:id/decision',{preHandler:app.authenticate},async req=>{
  const input=z.object({expectedVersion:z.number().int().positive(),mutationId:z.string().uuid(),action:z.enum(['submit','approve','return','reject','withdraw']),comment:z.string().trim().max(2000).optional(),quoteHash:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict().parse(req.body);
  const review=['approve','return','reject'].includes(input.action);
  if(!review&&!accessAtLeast(await permissionForUser(req.user,'expenses'),'write'))throw Object.assign(new Error('Claim action permission required'),{statusCode:403});
  return decideTravelClaim(req.user,z.object({id:z.string().min(1)}).parse(req.params).id,input);
 });
 app.post('/:id/correction',{preHandler:app.requirePermission('expenses','write')},req=>{
  const input=z.object({expectedVersion:z.number().int().positive(),mutationId:z.string().uuid(),reason:z.string().trim().min(10).max(2000)}).strict().parse(req.body);
  return startTravelClaimCorrection(req.user,z.object({id:z.string().min(1)}).parse(req.params).id,input);
 });
 app.post('/:id/reassign',{preHandler:app.requirePermission('integrations','full')},req=>{
  const input=z.object({expectedVersion:z.number().int().positive(),mutationId:z.string().uuid(),reviewerId:z.string().min(1).max(100),reason:z.string().trim().min(10).max(2000)}).strict().parse(req.body);
  return reassignTravelClaim(req.user,z.object({id:z.string().min(1)}).parse(req.params).id,input);
 });
 app.put('/:id',{preHandler:app.requirePermission('expenses','write')},req=>{
  const input=z.object({expectedVersion:z.number().int().positive(),mutationId:z.string().uuid(),draft:z.unknown()}).strict().parse(req.body);
  return saveTravelClaim(req.user,z.object({id:z.string().min(1)}).parse(req.params).id,{...input,draft:input.draft});
 });
};
