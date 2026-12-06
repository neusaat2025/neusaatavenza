import {it,expect} from 'vitest';
import {dailyDiagnosticReports,connectionReport,compareDiagnosticVersions} from './mobile-diagnostic-report.js';
it('adds activity, preserves latest gauges and separates dates/installations',()=>{
 const base={userId:'u',installation:'a',date:'2026-10-29',version:'1',observedHours:0.25,http:3,flags:'partial observations',interrupted:true,battery:'[]',features:'{}'};
 const rows=dailyDiagnosticReports([{...base,queue:4,metrics:JSON.stringify({httpCount:3,pendingCount:4})},{...base,queue:0,metrics:JSON.stringify({httpCount:3,pendingCount:0})},{...base,installation:'b',metrics:'{}'},{...base,date:'2026-10-30',metrics:'{}'}]);
 expect(rows).toHaveLength(3);expect(rows[0]).toMatchObject({bucketCount:2,observedHours:0.5,http:6,queue:0});expect(JSON.parse(rows[0]!.metrics)).toEqual({httpCount:6,pendingCount:0});
});
it('does not fabricate an inactive day when there are no observations',()=>{expect(dailyDiagnosticReports([])).toEqual([]);});
it('sums connection histograms, takes delivery maxima and keeps legacy unavailable',()=>{
 const base={userId:'u',installation:'a',date:'2026-10-29',version:'1',device:'Samsung',battery:'[]'};
 const rows=dailyDiagnosticReports([
  {...base,metrics:JSON.stringify({connectionMeasured:2,httpSuccess:1,receiveTimeout:1,transportFailure:1,businessDeliveryMaxMs:9000,businessDeliveryCount:1,businessDeliveryMs:9000,executionCount:2,httpExecutionMs:1000,executionLt1000:2}),networks:JSON.stringify({wifi:{httpSuccess:1,receiveTimeout:1}})},
  {...base,metrics:JSON.stringify({connectionMeasured:1,httpSuccess:1,businessDeliveryMaxMs:1000,businessDeliveryCount:1,businessDeliveryMs:1000}),networks:JSON.stringify({wifi:{httpSuccess:1}})},
 ]);
 expect(rows[0]).toMatchObject({connectionMeasurements:3,transportFailures:1,timeouts:1});
 expect(JSON.parse(rows[0]!.metrics).businessDeliveryMaxMs).toBe(9000);
 expect(JSON.parse(rows[0]!.networks)).toEqual({wifi:{httpSuccess:2,receiveTimeout:1}});
 expect(JSON.parse(rows[0]!.businessDelivery)).toMatchObject({count:2,meanMs:5000,maxMs:9000});
 expect(connectionReport({httpCount:4})).toMatchObject({connectionMeasurements:null,timeouts:null,executionTiming:null,preparationTiming:null,businessDelivery:null});
 const versions=compareDiagnosticVersions(rows);
 expect(versions[0]).toMatchObject({device:'Samsung',connectionMeasurements:3,transportFailures:1});
});

it('measures pilot acceptance only when the new counters are available',()=>{
 expect(connectionReport({connectionMeasured:5,httpAuth:2})).toMatchObject({evidenceWithin20MinutesPercent:null,businessUploadWithin1MinutePercent:null});
 expect(connectionReport({evidenceDelivery20mMeasured:100,evidenceDeliveryWithin20m:96,businessUploadStarts:5,businessUploadStartWithin1m:5,routineUploadAttempts:4})).toMatchObject({evidenceWithin20MinutesPercent:96,businessUploadWithin1MinutePercent:100,routineUploadAttempts:4});
});
