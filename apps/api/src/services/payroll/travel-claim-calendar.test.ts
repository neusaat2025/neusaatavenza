import {describe,it,expect} from 'vitest';
import {claimCalendar} from './travel-claim-calendar.js';
const span={start:'2026-09-30',end:'2026-10-02'};
describe('claim evidence calendar',()=>{
 it('does not invent zero travel for missing workdays',()=>{const days=claimCalendar(span,[],[{from:'2026-10-01',to:null}]);expect(days).toHaveLength(3);expect(days[0]?.status).toBe('outside_enrollment');expect(days[1]).toMatchObject({status:'no_workday_evidence',verifiedMetres:null});});
 it('shows recorded zero separately from missing and preserves review holds',()=>{const days=claimCalendar(span,[{id:'v',date:'2026-10-01',sessionId:'s',revision:1,verifiedMetres:0,reasons:['evidence_review_required'],attendanceStatus:'review',reviewStatus:'pending'}],[{from:span.start,to:null}]);expect(days[1]).toMatchObject({status:'review_required',verifiedMetres:0});expect(days[2]?.verifiedMetres).toBeNull();});
});
