import {describe,it,expect,vi} from 'vitest';
vi.mock('../../db.js',()=>({prisma:{}}));
vi.mock('./travel-claim-decisions.js',()=>({claimVisibility:async()=>({tenantId:'t',employeeId:{in:['e']}})}));
vi.mock('./travel-claims.js',()=>({requireTravelClaimOrganization:vi.fn()}));
import {claimCsvCell,claimReportFilter,claimReportWhere} from './travel-claim-report.js';
describe('scoped claim exports',()=>{
 it('prevents spreadsheet formulas in exported names',()=>{expect(claimCsvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');expect(claimCsvCell('  @SUM(1)')).toBe('"\'  @SUM(1)"');});
 it('keeps commas and newlines inside a quoted cell',()=>expect(claimCsvCell('A, B\nC')).toBe('"A, B\nC"'));
 it('retains authorization scope when adding report filters',async()=>{const where=await claimReportWhere({tenantId:'t',sub:'m',role:'manager'},claimReportFilter.parse({search:'Rep',state:'approved',from:'2026-09-01'}));expect(where.AND).toContainEqual({tenantId:'t',employeeId:{in:['e']}});expect(where.AND).toContainEqual({state:'approved'});});
 it('rejects invalid travel period ranges',()=>expect(claimReportFilter.safeParse({from:'2026-11-01',to:'2026-10-01'}).success).toBe(false));
});
