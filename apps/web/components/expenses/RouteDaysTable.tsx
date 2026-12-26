"use client";
export type RouteDay={date:string;status:string;verifiedMetres:number|null;workType:string|null;paidBy:'route'|'km'|null;reason:'no_verified_calls'|'client_without_route'|'route_without_fare'|null;
  fare:{routeId:string;routeName:string;amount:string;calls:number}|null;routes:{routeId:string;name:string;calls:number;amount:string|null}[];calls:{total:number;planned:number|null;additional:number|null};
  clientsWithoutRoute:string[];excludedCalls:{client:string;reason:string}[];plannedRoutesWithoutCalls:string[];otherTravelExpenses:{category:string;amount:string}[]};
const inr=(amount:string)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(Number(amount));
const words=(text:string)=>text.replaceAll('_',' ');
const km=(metres:number|null)=>metres===null?'—':`${(metres/1000).toFixed(2)} km`;
const kmReason={no_verified_calls:'No verified calls',client_without_route:'Clients have no Route',route_without_fare:'No fare set for this Route'};
const statusText=(day:RouteDay)=>day.workType==='leave'||day.workType==='holiday'?words(day.workType):day.status==='review_required'?'Waiting for attendance review':day.status==='outside_enrollment'?'Outside enrollment':'No workday evidence';

/** Read-only: the server decides each day's Route from the verified calls. */
export function RouteDaysTable({days,lines}:{days:RouteDay[];lines?:{id:string;date:string;amount:string}[]}) {
  return <div className="space-y-2 rounded-xl border p-4">
    <h3 className="font-semibold">Travel by day</h3>
    <p className="text-sm">Routes come from the verified calls of each day. When several Routes were visited, only the highest fare is paid. A day without a fare is paid by kilometres.</p>
    <div className="overflow-auto"><table className="w-full min-w-[38rem] text-left text-sm"><thead><tr><th scope="col" className="py-2 pr-2">Date</th><th scope="col" className="pr-2">Calls</th><th scope="col" className="pr-2">Routes visited</th><th scope="col" className="pr-2">Recorded km</th><th scope="col" className="pr-2">Paid by</th><th scope="col" className="text-right">Amount</th></tr></thead>
    <tbody>{days.map(d=>{
      const kmLine=lines?.find(l=>l.id===`day:${d.date}`);
      const notes=[
        ...(d.clientsWithoutRoute.length?[`No Route on record: ${d.clientsWithoutRoute.join(', ')}`]:[]),
        ...d.excludedCalls.map(c=>`Call not counted: ${c.client} (${words(c.reason)})`),
        ...(d.plannedRoutesWithoutCalls.length?[`Planned but no verified call: ${d.plannedRoutesWithoutCalls.join(', ')}`]:[]),
        ...(d.otherTravelExpenses.length&&d.paidBy==='route'?[`Check for a double claim: ${d.otherTravelExpenses.map(e=>`${words(e.category)} ${inr(e.amount)}`).join(', ')} on the same date`]:[]),
      ];
      return <tr key={d.date} className="border-t align-top"><td className="whitespace-nowrap py-2 pr-2">{d.date}</td>
        <td className="py-2 pr-2">{d.calls.total||'—'}{!!d.calls.total&&d.calls.planned!==null&&<span className="block text-xs">{d.calls.planned} planned, {d.calls.additional} additional</span>}</td>
        <td className="py-2 pr-2">{d.routes.length?d.routes.map(r=><span key={r.routeId} className={`block ${d.fare?.routeId===r.routeId?'font-semibold':''}`}>{r.name} · {r.amount&&Number(r.amount)>0?inr(r.amount):'no fare'}</span>):'—'}{notes.map(n=><span key={n} className="mt-1 block text-xs">{n}</span>)}</td>
        <td className="whitespace-nowrap py-2 pr-2">{km(d.verifiedMetres)}</td>
        <td className="py-2 pr-2">{d.paidBy==='route'?'Route fare':d.paidBy==='km'?<>Kilometres{d.reason&&<span className="block text-xs">{kmReason[d.reason]}</span>}</>:<span className="capitalize">{statusText(d)}</span>}</td>
        <td className="whitespace-nowrap py-2 text-right">{d.fare?inr(d.fare.amount):d.paidBy==='km'?kmLine?inr(kmLine.amount):d.verifiedMetres?'km × rate':inr('0'):'—'}</td></tr>;
    })}</tbody></table></div>
  </div>;
}
