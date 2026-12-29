import {beforeEach,describe,expect,it,vi} from 'vitest';
import ExcelJS from 'exceljs';
const mock=vi.hoisted(()=>({db:{$transaction:vi.fn(),$queryRaw:vi.fn(),orgUnit:{findMany:vi.fn()},routeFare:{findMany:vi.fn(),updateMany:vi.fn(),createManyAndReturn:vi.fn()},auditLog:{createMany:vi.fn()}},permission:vi.fn()}));
vi.mock('../../db.js',()=>({prisma:mock.db}));
vi.mock('../../routes/rbac.js',()=>({permissionForUser:mock.permission}));
vi.mock('./route-fares.js',()=>({routeFareToday:async()=>'2026-12-29'}));
import {checkRouteFareImport,commitRouteFareImport,routeFareTemplate} from './route-fare-import.js';

const admin={tenantId:'t',sub:'admin',role:'admin' as const};
const from={effectiveFrom:'2027-01-01'};
const money=(v:string)=>({toFixed:()=>v});
const fare=(id:string,orgUnitId:string,amount:string,date:string)=>({id,orgUnitId,amount:money(amount),effectiveFrom:new Date(date)});
beforeEach(()=>{
 vi.resetAllMocks();mock.permission.mockResolvedValue('full');
 mock.db.$transaction.mockImplementation(async f=>f(mock.db));
 mock.db.orgUnit.findMany.mockResolvedValue([
  {id:'hq1',name:'Chennai',type:'hq',parentId:null},{id:'hq2',name:'Madurai',type:'hq',parentId:null},
  {id:'g',name:'Guindy',type:'zone',parentId:'hq1'},{id:'t',name:'Tambaram',type:'zone',parentId:'hq1'},{id:'m',name:'Melur',type:'zone',parentId:'hq2'},
  {id:'lost',name:'Orphan',type:'zone',parentId:'closed-hq'}]);
 mock.db.routeFare.findMany.mockResolvedValue([fare('f1','t','250.00','2026-01-01')]);
 mock.db.routeFare.createManyAndReturn.mockImplementation(async({data}:any)=>data.map((d:any,i:number)=>({id:`new${i}`,...d})));
});
/** Fills the real template the way a person would: rows are 2 Guindy, 3 Tambaram, 4 Melur. */
async function filled(edit:(sheet:ExcelJS.Worksheet)=>void,headquarterId?:string) {
 const book=new ExcelJS.Workbook();await book.xlsx.load(await routeFareTemplate(admin,headquarterId) as never);
 edit(book.getWorksheet('Route fares')!);
 return Buffer.from(await book.xlsx.writeBuffer());
}
const check=async(edit:(sheet:ExcelJS.Worksheet)=>void)=>checkRouteFareImport(admin,await filled(edit),from);

describe('route fare template',()=>{
 it('lists only active Routes, with the fare paid today',async()=>{
  await filled(sheet=>{
   expect([2,3,4].map(r=>sheet.getCell(r,2).value)).toEqual(['Guindy','Tambaram','Melur']);
   expect(sheet.rowCount).toBe(4);expect(sheet.getCell('C3').value).toBe(250);expect(sheet.getCell('C2').value).toBe('No fare');
   expect(sheet.getCell('D2').protection.locked).toBe(false);
  });
 });
 it('can hold a single Headquarter',async()=>{await filled(sheet=>expect(sheet.rowCount).toBe(2),'hq2');await expect(routeFareTemplate(admin,'other')).rejects.toThrow('Headquarter not found');});
});

describe('checking an upload',()=>{
 it('ignores untouched rows and uses the chosen date when a row has none',async()=>{
  const result=await check(s=>{s.getCell('D2').value=180.5;s.getCell('D4').value='90';s.getCell('E4').value=new Date('2027-02-01');});
  expect(result.problems).toEqual([]);expect(result.unchanged).toBe(0);
  expect(result.changes).toMatchObject([{routeId:'g',before:null,amount:'180.50',effectiveFrom:'2027-01-01'},{routeId:'m',amount:'90.00',effectiveFrom:'2027-02-01'}]);
 });
 it('never accepts a new Route, a Route of another organization or a mismatched name',async()=>{
  const result=await check(s=>{
   s.addRow(['Chennai','Brand New',null,100,null,null]);s.addRow(['Else','Foreign',null,100,null,'foreign-id']);
   s.getCell('D2').value=100;s.getCell('B2').value='Renamed';s.getCell('D3').value=300;
  });
  expect(result.changes.map(c=>c.routeId)).toEqual(['t']);
  expect(result.problems.map(p=>p.row)).toEqual([2,5,6]);
  expect(result.problems[1]!.message).toContain('New Routes are not created here');
 });
 it('explains bad fares and dates row by row',async()=>{
  const result=await check(s=>{s.getCell('D2').value=-5;s.getCell('D3').value={formula:'1+1',result:2} as never;s.getCell('D4').value=10;s.getCell('E4').value='31/02/2027';});
  expect(result.changes).toEqual([]);expect(result.problems.map(p=>p.row)).toEqual([2,3,4]);
  expect((await check(s=>{s.getCell('D2').value=10.123;s.getCell('E3').value=new Date('2027-01-01');})).problems).toHaveLength(2);
 });
 it('reads text dates day first',async()=>expect((await check(s=>{s.getCell('D2').value=10;s.getCell('E2').value='05/02/2027';})).changes[0]!.effectiveFrom).toBe('2027-02-05'));
 it('counts a fare that already applies as unchanged, and 0 as ending a fare',async()=>{
  expect(await check(s=>{s.getCell('D3').value=250;s.getCell('D2').value=0;})).toMatchObject({changes:[],unchanged:2});
  expect((await check(s=>{s.getCell('D3').value=0;})).changes).toMatchObject([{before:'250.00',amount:'0.00'}]);
 });
 it('refuses both copies of a repeated Route',async()=>{
  const result=await check(s=>{s.getCell('D2').value=10;s.addRow(['Chennai','Guindy',null,20,null,'g']);});
  expect(result.changes).toEqual([]);expect(result.problems).toHaveLength(2);
 });
 it('refuses other files',async()=>{
  await expect(checkRouteFareImport(admin,Buffer.from('not excel'),from)).rejects.toThrow('template downloaded from Route fares');
  const book=new ExcelJS.Workbook();book.addWorksheet('Sheet1').addRow(['Route']);
  await expect(checkRouteFareImport(admin,Buffer.from(await book.xlsx.writeBuffer()),from)).rejects.toMatchObject({statusCode:422});
 });
 it('is for administrators with full Integrations access only',async()=>{
  const file=await filled(()=>{});
  await expect(checkRouteFareImport({...admin,role:'manager'},file,from)).rejects.toMatchObject({statusCode:403});
  mock.permission.mockResolvedValue('read');
  await expect(routeFareTemplate(admin)).rejects.toMatchObject({statusCode:403});
  await expect(commitRouteFareImport(admin,file,from)).rejects.toMatchObject({statusCode:403});
 });
});

describe('saving a checked file',()=>{
 const reason='Annual fare revision';
 it('saves valid rows, voids a same-date fare and audits each Route',async()=>{
  mock.db.routeFare.findMany.mockResolvedValue([fare('f1','t','250.00','2027-01-01')]);
  const file=await filled(s=>{s.getCell('D2').value=100;s.getCell('D3').value=300;s.getCell('D4').value='abc';});
  const {previewHash}=await checkRouteFareImport(admin,file,from);
  expect(mock.db.routeFare.createManyAndReturn).not.toHaveBeenCalled();
  expect(await commitRouteFareImport(admin,file,{...from,reason,previewHash})).toEqual({saved:2,unchanged:0,skipped:1});
  expect(mock.db.routeFare.updateMany.mock.calls[0]![0].where).toEqual({tenantId:'t',id:{in:['f1']}});
  const audits=mock.db.auditLog.createMany.mock.calls[0]![0].data;
  expect(audits).toHaveLength(2);expect(audits[1].diff).toMatchObject({replaced:{id:'f1',amount:'250.00'},fareId:'new1',amount:'300.00',reason});
 });
 it('asks for a new check when a fare changed in between',async()=>{
  const file=await filled(s=>{s.getCell('D3').value=300;});
  const {previewHash}=await checkRouteFareImport(admin,file,from);
  mock.db.routeFare.findMany.mockResolvedValue([fare('f2','t','275.00','2026-06-01')]);
  await expect(commitRouteFareImport(admin,file,{...from,reason,previewHash})).rejects.toMatchObject({statusCode:409});
  expect(mock.db.routeFare.createManyAndReturn).not.toHaveBeenCalled();
 });
 it('needs a reason',async()=>await expect(commitRouteFareImport(admin,await filled(()=>{}),{...from,reason:'short',previewHash:'a'.repeat(64)})).rejects.toMatchObject({statusCode:400}));
});
