"use client";
import {useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {api} from '@/lib/apiClient';
import {Button} from '@/components/ui/Button';
import {RouteFareUpload} from './RouteFareUpload';
type Dated={amount:string;effectiveFrom:string};
type Route={id:string;name:string;current:Dated|null;upcoming:Dated[];history:(Dated&{id:string;reason:string;createdAt:string;createdBy:string;voidedAt:string|null})[]};
type Fares={today:string;clientsWithoutRoute:number|null;headquarters:{id:string;name:string;routes:number;routesWithoutFare:number}[];routes:Route[]};
const inr=(amount:string)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(Number(amount));
const field='mt-1 w-full rounded-lg border bg-transparent p-2';

export function RouteFaresPanel() {
  const qc=useQueryClient();
  const [hq,setHq]=useState(''),[routeId,setRouteId]=useState(''),[amount,setAmount]=useState(''),[from,setFrom]=useState(''),[reason,setReason]=useState(''),[saved,setSaved]=useState('');
  const query=useQuery({queryKey:['travel-claims','route-fares',hq],queryFn:()=>api<Fares>('/travel-claims/route-fares',{query:{headquarterId:hq||undefined}}),retry:false});
  const data=query.data,route=data?.routes.find(r=>r.id===routeId);
  const save=useMutation({mutationFn:()=>api('/travel-claims/route-fares',{method:'POST',body:{routeId,amount:Number(amount).toFixed(2),effectiveFrom:from,reason}}),
    onSuccess:async()=>{setSaved(`Fare saved for ${route?.name??'the Route'}.`);setRouteId('');setAmount('');setReason('');await qc.invalidateQueries({queryKey:['travel-claims','route-fares']});}});
  const valid=!!routeId&&/^\d{1,7}(\.\d{1,2})?$/.test(amount)&&!!from&&reason.trim().length>=10;
  return <section aria-label="Route fares" className="space-y-4 rounded-xl border p-5">
    <h2 className="text-lg font-semibold">Route fares</h2>
    <p className="text-sm">One fixed amount covers the whole day's travel on a Route, both ways, for every designation. When several Routes are visited in a day, only the highest fare is paid.</p>
    {(query.error||save.error)&&<p role="alert">{query.error?.message||save.error?.message}</p>}
    <label className="block text-sm">Headquarter<select className={field} value={hq} onChange={e=>{setHq(e.target.value);setRouteId('');setSaved('');}}><option value="">Select a Headquarter</option>{data?.headquarters.map(h=><option key={h.id} value={h.id}>{h.name} ({h.routes} {h.routes===1?'route':'routes'}{h.routesWithoutFare?`, ${h.routesWithoutFare} without a fare`:''})</option>)}</select></label>
    {data&&<RouteFareUpload key={hq} today={data.today} headquarter={data.headquarters.find(h=>h.id===hq)??null}/>}
    {hq&&query.isPending&&<p>Loading routes…</p>}
    {hq&&data&&<>
      {!!data.clientsWithoutRoute&&<p className="rounded-lg border border-amber-400 p-3 text-sm">{data.clientsWithoutRoute} {data.clientsWithoutRoute===1?'client in this Headquarter has':'clients in this Headquarter have'} no Route. Days with only these clients are paid by kilometres.</p>}
      {!data.routes.length&&<p className="text-sm">This Headquarter has no Routes yet. Add them in the Org Chart.</p>}
      <ul className="divide-y">{data.routes.map(r=><li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm"><div className="min-w-0"><strong>{r.name}</strong><p>{r.current?`${inr(r.current.amount)} since ${r.current.effectiveFrom}`:'No fare: days are paid by kilometres'}</p>{r.upcoming.map(u=><p key={u.effectiveFrom}>{Number(u.amount)>0?inr(u.amount):'Fare ends'} from {u.effectiveFrom}</p>)}
        {!!r.history.length&&<details><summary className="cursor-pointer underline">History</summary>{r.history.map(h=><p key={h.id} className={`mt-1 ${h.voidedAt?'line-through':''}`}>{inr(h.amount)} from {h.effectiveFrom} · {h.createdBy} · {h.reason}</p>)}</details>}</div>
        <Button type="button" variant="secondary" aria-label={`Set fare for ${r.name}`} onClick={()=>{setRouteId(r.id);setAmount(r.current?.amount??'');setFrom(data.today);setSaved('');save.reset();}}>Set fare</Button></li>)}</ul>
    </>}
    {route&&<form className="space-y-3 rounded-lg border p-4" onSubmit={e=>{e.preventDefault();save.mutate();}}>
      <h3 className="font-semibold">Fare for {route.name}</h3>
      <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">Amount per day (INR)<input className={field} type="number" min="0" max="9999999" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)}/></label><label className="text-sm">Start date<input className={field} type="date" required value={from} onChange={e=>setFrom(e.target.value)}/></label></div>
      <p className="text-sm">Enter 0 to end the fare from the start date. Claims already submitted keep the fare they were submitted with.</p>
      <label className="block text-sm">Reason for this fare<textarea className={field} required minLength={10} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <div className="flex gap-2"><Button type="submit" disabled={!valid||save.isPending}>Save fare</Button><Button type="button" variant="secondary" onClick={()=>setRouteId('')}>Cancel</Button></div>
    </form>}
    {saved&&<p role="status">{saved}</p>}
  </section>;
}
