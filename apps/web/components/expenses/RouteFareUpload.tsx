"use client";
import {useState} from 'react';
import {useMutation,useQueryClient} from '@tanstack/react-query';
import {ApiError,apiBlob,apiForm,explainApiError} from '@/lib/apiClient';
import {Button} from '@/components/ui/Button';
type Check={previewHash:string;unchanged:number;changes:{row:number;routeId:string;headquarter:string;route:string;before:string|null;amount:string;effectiveFrom:string}[];problems:{row:number;route:string;message:string}[]};
const inr=(amount:string|null)=>amount===null||Number(amount)===0?'No fare':new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(Number(amount));
const date=(value:string)=>new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(value));
const count=(n:number,one:string,many:string)=>`${n} ${n===1?one:many}`;
const field='mt-1 w-full rounded-lg border bg-transparent p-2';
const said=(error:Error)=>(error instanceof ApiError&&explainApiError(error.details))||error.message;

export function RouteFareUpload({today,headquarter}:{today:string;headquarter:{id:string;name:string}|null}) {
  const qc=useQueryClient();
  const [file,setFile]=useState<{name:string;data:Blob}|null>(null),[from,setFrom]=useState(today),[reason,setReason]=useState(''),[done,setDone]=useState('');
  const send=<T,>(path:string,extra:Record<string,string>={})=>{
    const form=new FormData();
    for(const [key,value] of Object.entries({effectiveFrom:from,...extra}))form.append(key,value);
    form.append('file',file!.data,file!.name);
    return apiForm<T>(path,form);
  };
  const download=useMutation({mutationFn:async()=>{
    const url=URL.createObjectURL(await apiBlob(`/travel-claims/route-fares/template${headquarter?`?headquarterId=${encodeURIComponent(headquarter.id)}`:''}`));
    const link=document.createElement('a');link.href=url;link.download='route-fares.xlsx';document.body.appendChild(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }});
  const check=useMutation({mutationFn:()=>send<Check>('/travel-claims/route-fares/import/check')});
  const save=useMutation({mutationFn:()=>send<{saved:number;skipped:number}>('/travel-claims/route-fares/import',{reason,previewHash:check.data!.previewHash}),
    onSuccess:async result=>{setDone(`${count(result.saved,'fare','fares')} saved.${result.skipped?` ${count(result.skipped,'row was','rows were')} left out.`:''}`);setFile(null);setReason('');check.reset();await qc.invalidateQueries({queryKey:['travel-claims','route-fares']});}});
  // A different file or date makes the last check meaningless.
  const restart=()=>{check.reset();save.reset();setDone('');};
  const result=check.data,busy=check.isPending||save.isPending,error=download.error||check.error||save.error;
  return <details className="rounded-lg border p-4"><summary className="cursor-pointer font-semibold">Update many fares with Excel</summary>
    <div className="mt-3 space-y-4 text-sm">
      <p>Download the template, fill in <strong>New fare</strong> for the Routes you want to change, and upload it. Routes left empty stay as they are. New Routes can't be added this way.</p>
      <Button type="button" variant="secondary" disabled={download.isPending} onClick={()=>download.mutate()}>{headquarter?`Download template for ${headquarter.name}`:'Download template for all Headquarters'}</Button>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Completed template (.xlsx)<input className={field} type="file" accept=".xlsx" disabled={busy} onClick={e=>{e.currentTarget.value='';}} onChange={async e=>{const chosen=e.target.files?.[0];restart();setFile(null);
          // Copied now, so saving the file in Excel again can't break the upload.
          if(chosen)setFile({name:chosen.name,data:new Blob([await chosen.arrayBuffer()])});}}/></label>
        <label>Start date for rows without one<input className={field} type="date" required disabled={busy} value={from} onChange={e=>{setFrom(e.target.value);restart();}}/></label>
      </div>
      {file&&<p>Selected: {file.name}</p>}
      {error&&<p role="alert">{said(error)}</p>}
      {!result&&<Button type="button" disabled={!file||!from||busy} onClick={()=>check.mutate()}>{check.isPending?'Checking…':'Check file'}</Button>}
      {result&&<div className="space-y-4" aria-label="Upload check" role="group">
        <p className="font-semibold">{count(result.changes.length,'fare','fares')} to save, {result.unchanged} already the same, {count(result.problems.length,'row','rows')} with a problem.</p>
        {!!result.changes.length&&<div className="max-h-80 overflow-auto"><table className="w-full text-left"><thead><tr>{['Headquarter','Route','Fare now','New fare','Start date'].map(h=><th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{result.changes.map(c=><tr key={c.row} className="border-t"><td className="p-2">{c.headquarter}</td><td className="p-2">{c.route}</td><td className="p-2">{inr(c.before)}</td><td className="p-2 font-semibold">{Number(c.amount)?inr(c.amount):'Fare ends'}</td><td className="p-2">{date(c.effectiveFrom)}</td></tr>)}</tbody></table></div>}
        {!!result.problems.length&&<div className="rounded-lg border border-amber-400 p-3"><p className="font-semibold">These rows will not be saved</p><ul className="max-h-60 overflow-auto">{result.problems.map(p=><li key={p.row}>Row {p.row}, {p.route}: {p.message}.</li>)}</ul></div>}
        {result.changes.length?<><label className="block">Reason for these fares<textarea className={field} minLength={10} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
          <p>Claims already submitted keep the fare they were submitted with.</p>
          <div className="flex flex-wrap gap-2"><Button type="button" disabled={reason.trim().length<10||busy} onClick={()=>save.mutate()}>{save.isPending?'Saving…':`Save ${count(result.changes.length,'fare','fares')}`}</Button><Button type="button" variant="secondary" disabled={busy} onClick={restart}>Check again</Button></div></>
          :<p>Nothing to save. Correct the file and choose it again.</p>}
      </div>}
      {done&&<p role="status">{done}</p>}
    </div>
  </details>;
}
