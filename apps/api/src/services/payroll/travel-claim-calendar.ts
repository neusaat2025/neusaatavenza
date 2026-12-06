export type ClaimWorkday={id:string;date:string;sessionId:string;revision:number;verifiedMetres:number;reasons:string[];attendanceStatus:string;reviewStatus:string|null};
export function claimCalendar(period:{start:string;end:string},workdays:ClaimWorkday[],enrollments:{from:string;to:string|null}[]) {
 const dates=[];
 for(let time=Date.parse(period.start);time<=Date.parse(period.end);time+=86400000){
  const date=new Date(time).toISOString().slice(0,10);
  const days=workdays.filter(d=>d.date===date);
  const enrolled=enrollments.some(e=>e.from<=date&&(!e.to||e.to>=date));
  const status=!enrolled?'outside_enrollment':!days.length?'no_workday_evidence':days.some(d=>d.reviewStatus==='rejected'||d.reviewStatus==='returned'||((d.reasons.length>0||d.attendanceStatus!=='eligible')&&d.reviewStatus!=='approved'))?'review_required':'recorded';
  dates.push({date,status,verifiedMetres:days.length?days.reduce((n,d)=>n+d.verifiedMetres,0):null,workdays:days});
 }
 return dates;
}
