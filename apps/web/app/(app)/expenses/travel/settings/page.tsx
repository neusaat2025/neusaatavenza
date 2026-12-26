"use client";
import Link from 'next/link';
import {useEffect,useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {api} from '@/lib/apiClient';
import {PageHeader} from '@/components/ui/PageHeader';
import {Button} from '@/components/ui/Button';
import {RouteFaresPanel} from '@/components/expenses/RouteFaresPanel';
import {fetchAllowanceRates,upsertAllowanceRate} from '@/lib/api';
type Settings={enabled:boolean;generalExpensesEnabled:boolean;routeFareEnabled?:boolean;version:number;additionalApproverId:string|null;additionalAlternateId:string|null;finalApproverId:string|null;alternateId:string|null};
export default function TravelClaimSettingsPage(){
 const qc=useQueryClient();
 const query=useQuery({queryKey:['travel-claims','settings'],queryFn:()=>api<{settings:Settings;serverEnabled:boolean}>('/travel-claims/settings'),retry:false});
 const [settings,setSettings]=useState<Settings|null>(null),[reason,setReason]=useState(''),[search,setSearch]=useState(''),[saved,setSaved]=useState(false);
 const users=useQuery({queryKey:['travel-claims','approvers',search],queryFn:()=>api<{users:{id:string;name:string;role?:string;expensePermission?:string;travelPermission?:string}[]}>('/travel-claims/settings/approvers',{query:{search}}),enabled:!!query.data,retry:false});
 useEffect(()=>{if(query.data)setSettings(query.data.settings);},[query.data]);
 const save=useMutation({mutationFn:()=>api('/travel-claims/settings',{method:'PUT',body:{...settings,reason}}),onSuccess:async()=>{setReason('');setSaved(true);await qc.invalidateQueries({queryKey:['travel-claims']});}});
 return <div className="max-w-3xl space-y-6"><PageHeader eyebrow="Expenses · Settings" title="Expense approval settings" description="Choose the approval steps between employee submission and delivery to HRMS." actions={<Link href="/expenses/travel" className="underline">Travel claims</Link>}/>
 {query.isPending&&<p>Loading settings…</p>}{(query.error||save.error)&&<p role="alert">{query.error?.message||save.error?.message}</p>}{saved&&<p role="status">Approval settings saved. Existing submitted routes keep their recorded approvers.</p>}
 {settings&&<form onSubmit={e=>{e.preventDefault();setSaved(false);save.mutate();}} className="space-y-5 rounded-xl border p-5">
 <label className="flex items-center gap-3"><input type="checkbox" checked={settings.enabled} disabled={!query.data?.serverEnabled||save.isPending} onChange={e=>setSettings({...settings,enabled:e.target.checked})}/>Enable travel claims for this organization</label>
 <label className="flex items-center gap-3"><input type="checkbox" checked={settings.generalExpensesEnabled??false} disabled={save.isPending} onChange={e=>setSettings({...settings,generalExpensesEnabled:e.target.checked})}/>Apply this sequence to general expenses</label>
 <label className="flex items-center gap-3"><input type="checkbox" checked={settings.routeFareEnabled??false} disabled={!query.data?.serverEnabled||save.isPending} onChange={e=>setSettings({...settings,routeFareEnabled:e.target.checked})}/>Let employees choose route fares instead of kilometres</label>
 <p className="text-sm">Selecting an active manager authorizes them to review claims assigned to them in this sequence. Existing pending expenses keep their current route.</p>
 {!query.data?.serverEnabled&&<p className="text-sm">Travel claims are not enabled on this server. You can prepare the approver assignments.</p>}
 <label className="block text-sm">Find a manager or approver<input value={search} onChange={e=>setSearch(e.target.value)} className="mt-1 w-full rounded-lg border bg-transparent p-2" placeholder="Search by name"/></label>
 <p className="text-sm">Managers do not need admin access or Full module permissions. Alternates handle the assigned reviewer's own claims; no one can approve their own claim.</p>
 <p className="text-sm">Assigned review access includes viewing the claim and receipt, approving, rejecting, or requesting more information at the assigned stage. It does not grant access to unrelated claims or settings.</p>
 <div className="rounded-lg bg-blue-50 p-3 text-sm text-slate-900">Employee submission &rarr; Reporting manager {settings.additionalApproverId&&<>&rarr; Additional reviewer </>}&rarr; Final approver &rarr; HRMS</div>
 {(['additionalApproverId','additionalAlternateId','finalApproverId','alternateId'] as const).map(key=><label key={key} className="block text-sm">{{additionalApproverId:'Additional reviewer (optional)',additionalAlternateId:'Alternate additional reviewer',finalApproverId:'Final approver',alternateId:'Alternate final approver'}[key]}<select className="mt-1 w-full rounded-lg border bg-transparent p-2" value={settings[key]??''} disabled={key==='additionalAlternateId'&&!settings.additionalApproverId} onChange={e=>setSettings({...settings,[key]:e.target.value||null,...(key==='additionalApproverId'&&!e.target.value?{additionalAlternateId:null}:{})})}><option value="">{key==='additionalApproverId'?'No additional review':'Select a person'}</option>{settings[key]&&!users.data?.users.some(u=>u.id===settings[key])&&<option value={settings[key]!}>Current assignment ({settings[key]})</option>}{users.data?.users.map(u=><option key={u.id} value={u.id}>{u.name} ({u.role??'reviewer'}){!['manager','admin','super_admin'].includes(u.role??'')&&settings.generalExpensesEnabled&&u.expensePermission!=='full'?' - needs Full Expenses permission':''}{!['manager','admin','super_admin'].includes(u.role??'')&&settings.enabled&&u.travelPermission!=='full'?' - needs Full Travel Claim Approvals permission':''}</option>)}</select></label>)}
 <Button type="button" variant="secondary" onClick={()=>void users.refetch()}>Refresh reviewers</Button>
 {users.error&&<p role="alert">{users.error.message}</p>}
 <label className="block text-sm">Reason for this change<textarea required minLength={10} maxLength={1000} className="mt-1 w-full rounded-lg border bg-transparent p-2" value={reason} onChange={e=>setReason(e.target.value)}/></label>
 <p className="text-sm">One decision completes consecutive stages assigned to the same person. If another reviewer is between their stages, final approval is still required afterward. HRMS receives the claim only after all required stages. Changes apply to new submissions; existing submitted routes remain unchanged.</p>
 <Button type="submit" disabled={reason.trim().length<10||save.isPending}>Save approval settings</Button>
 </form>}{settings&&<RouteFaresPanel/>}<AllowanceRates/></div>;
}

/**
 * Km and daily allowance by designation, for allowance claims typed in on the
 * phone. Companies on the built-in payroll set rates by grade in People, Travel
 * & Expense Pay, from verified field days, instead.
 */
function AllowanceRates(){
 const qc=useQueryClient();
 const rates=useQuery({queryKey:['allowance-rates'],queryFn:fetchAllowanceRates});
 const [form,setForm]=useState({designation:'',perKmRate:'',dailyAllowance:''});
 const save=useMutation({mutationFn:()=>upsertAllowanceRate({designation:form.designation.trim(),perKmRate:Number(form.perKmRate),dailyAllowance:Number(form.dailyAllowance)||0}),
  onSuccess:async()=>{setForm({designation:'',perKmRate:'',dailyAllowance:''});await qc.invalidateQueries({queryKey:['allowance-rates']});}});
 return <section className="space-y-3 rounded-xl border p-5" aria-label="Allowance rates">
  <h2 className="text-base font-semibold">Allowance rates by designation</h2>
  <p className="text-sm">Used for allowance claims: km times the rate, plus the daily allowance. Name each rate exactly as the designation on the person&apos;s profile (for example &quot;Medical Representative&quot;). Without a match, their sign-in role is tried (mr, manager). On the built-in payroll, set rates by grade in People &rarr; Claims &amp; Incentive Pay instead.</p>
  {rates.error&&<p role="alert" className="text-sm">{(rates.error as Error).message}</p>}
  {rates.data&&(rates.data.items.length===0?<p className="text-sm">No rates yet.</p>:<table className="w-full text-left text-sm"><thead><tr><th>Designation</th><th>Per km</th><th>Daily allowance</th><th>Status</th></tr></thead><tbody>{rates.data.items.map(r=><tr key={r.id}><td className="py-1">{r.designation}</td><td>₹{r.perKmRate}</td><td>₹{r.dailyAllowance}</td><td>{r.isActive?'Active':'Inactive'}</td></tr>)}</tbody></table>)}
  <form className="grid gap-2 sm:grid-cols-4" onSubmit={e=>{e.preventDefault();save.mutate();}}>
   <input required maxLength={60} aria-label="Designation" placeholder="Designation" className="rounded-lg border bg-transparent p-2 text-sm" value={form.designation} onChange={e=>setForm({...form,designation:e.target.value})}/>
   <input required type="number" min={0} step="any" aria-label="Rate per km" placeholder="Rate per km (₹)" className="rounded-lg border bg-transparent p-2 text-sm" value={form.perKmRate} onChange={e=>setForm({...form,perKmRate:e.target.value})}/>
   <input type="number" min={0} step="any" aria-label="Daily allowance" placeholder="Daily allowance (₹)" className="rounded-lg border bg-transparent p-2 text-sm" value={form.dailyAllowance} onChange={e=>setForm({...form,dailyAllowance:e.target.value})}/>
   <Button type="submit" disabled={save.isPending}>Save rate</Button>
  </form>
  {save.error&&<p role="alert" className="text-sm">{(save.error as Error).message}</p>}
  <p className="text-xs">Saving a designation that already has a rate replaces it. Only admins with full Expenses access can change rates.</p>
 </section>;
}
