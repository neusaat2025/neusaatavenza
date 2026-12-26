import {describe,it,expect,vi} from 'vitest';
vi.mock('../../db.js',()=>({prisma:{}}));
vi.mock('./travel-claim-decisions.js',()=>({claimVisibility:async()=>({tenantId:'t',employeeId:{in:['e']}})}));
vi.mock('./travel-claims.js',()=>({requireTravelClaimOrganization:vi.fn()}));
import {claimCsvCell,claimReportFilter,claimReportWhere,travelMethodTotals} from './travel-claim-report.js';
describe('scoped claim exports',()=>{
 it('prevents spreadsheet formulas in exported names',()=>{expect(claimCsvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');expect(claimCsvCell('  @SUM(1)')).toBe('"\'  @SUM(1)"');});
 it('keeps commas and newlines inside a quoted cell',()=>expect(claimCsvCell('A, B\nC')).toBe('"A, B\nC"'));
 it('retains authorization scope when adding report filters',async()=>{const where=await claimReportWhere({tenantId:'t',sub:'m',role:'manager'},claimReportFilter.parse({search:'Rep',state:'approved',from:'2026-09-01'}));expect(where.AND).toContainEqual({tenantId:'t',employeeId:{in:['e']}});expect(where.AND).toContainEqual({state:'approved'});});
 it('rejects invalid travel period ranges',()=>expect(claimReportFilter.safeParse({from:'2026-11-01',to:'2026-10-01'}).success).toBe(false));
});

describe('travel method columns',()=>{
 it('splits the submitted amount and leaves unsubmitted claims blank',()=>{
  const lines=[{id:'a',kind:'route_fare'},{id:'b',kind:'mileage'},{id:'c',kind:'additional_mileage'},{id:'d',kind:'expense'}];
  const quote={lines:[{id:'a',amount:'400.00'},{id:'b',amount:'50.10'},{id:'c',amount:'0.20'},{id:'d',amount:'99.00'}]};
  expect(travelMethodTotals({draft:{method:'route'},request:{lines},quote})).toEqual(['Route fare','400.00','50.30']);
  expect(travelMethodTotals({draft:{},request:{lines:[]},quote:{lines:[]}})).toEqual(['Travelled km','0.00','0.00']);
  expect(travelMethodTotals(undefined)).toEqual(['','','']);
 });
});
