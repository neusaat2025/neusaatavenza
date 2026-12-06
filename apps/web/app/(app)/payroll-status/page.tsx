"use client";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";
import { PageHeader } from "@/components/ui/PageHeader";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { Button } from "@/components/ui/Button";
import { useQueryClient } from '@tanstack/react-query';
type State = {
    state: string;
    sourceDate: string;
    totalAmount: string | null;
    paidAmount: string;
    reason: string | null;
    entries: {
        id: string;
        amount: string;
        month: number;
        year: number;
        status: string;
        payrollId: string | null;
        paidAt: string | null;
    }[];
};
type Row = {
    id: string;
    sourceId: string;
    sourceType: string;
    revision: number;
    status: string;
    lastErrorCode: string | null;
    financialState: State | null;
};
const label = (v: string | null | undefined) => v?.replaceAll('_', ' ') ?? 'Awaiting HRMS';
export default function PayrollStatus() { return <ModuleGuard module="payroll_status"><Suspense fallback={<p role="status">Loading payments…</p>}><PayrollStatusContent /></Suspense></ModuleGuard>; }
function PayrollStatusContent() {
    const queryClient = useQueryClient();
    const [correctionOpen, setCorrectionOpen] = useState(false), [amount, setAmount] = useState(''), [reason, setReason] = useState(''), [saving, setSaving] = useState(false), [feedback, setFeedback] = useState('');
    const user = useAuthStore(s => s.user), search = useSearchParams(), [page, setPage] = useState(1), [selected, setSelected] = useState<string | null>(null);
    const request = selected ?? search.get('request');
    useEffect(()=>{setCorrectionOpen(false);setFeedback('');},[request,user?.id,user?.tenantId]);
        const list = useQuery({ queryKey: ['my-payroll', user?.tenantId, user?.id, page], enabled: !!user, queryFn: () => api<{
            items: Row[];
            total: number;
            hrmsLinked: boolean;
        }>('/payroll-integration/payments', { query: { page } }) });
    const detail = useQuery({ queryKey: ['my-payroll-detail', user?.tenantId, user?.id, request], enabled: !!user && !!request, queryFn: () => api<{
            item: Row;
            history: {
                id: string;
                receivedAt: string;
                payload: State;
            }[];
            correction: {
                expectedRevision: number;
                amount: number;
            } | null;
        }>(`/payroll-integration/payments/${encodeURIComponent(request!)}`) });
    async function submitCorrection() { if (!detail.data?.correction || saving)
        return; setSaving(true); setFeedback(''); try {
        await api(`/expenses/${encodeURIComponent(detail.data.item.sourceId)}/correction`, { method: 'POST', body: { expectedRevision: detail.data.correction.expectedRevision, amount: Number(amount), reason } });
        setCorrectionOpen(false);
        setFeedback('Correction submitted to your reporting manager. Existing payments remain in the history.');
        await detail.refetch();
        await queryClient.invalidateQueries({ queryKey: ['expenses'] });
    }
    catch (e) {
        setFeedback(e instanceof Error ? e.message : 'Could not submit correction');
    }
    finally {
        setSaving(false);
    } }
    return <div className="space-y-5"><PageHeader eyebrow="Field · Payroll" title="My mileage & expense payments" description="Track approval delivery, payroll inclusion and confirmed settlement separately. Payroll marked paid does not initiate a bank transfer."/>
 <div className="flex gap-4 items-center"><Link href="/expenses" className="underline">Expenses</Link><Link href="/travel-attendance" className="underline">Travel & Attendance</Link><Button variant="secondary" disabled={list.isFetching || detail.isFetching} onClick={() => { void list.refetch(); if (request)
        void detail.refetch(); }}>Refresh</Button></div>
 {feedback && <p role="status">{feedback}</p>}
 {detail.data?.correction && <section className="rounded-xl border border-(--pr-border) p-4 space-y-3"><Button variant="secondary" disabled={saving} onClick={() => { setAmount(String(detail.data!.correction!.amount)); setReason(''); setCorrectionOpen(v => !v); }}>Submit an amount correction</Button>{correctionOpen && <form className="space-y-3" onSubmit={e => { e.preventDefault(); void submitCorrection(); }}><p>A new approval is required. This does not cancel or change any previous approved payment. HRMS finance reviews the adjustment after approval.</p><label className="block">Corrected total amount (₹)<input className="block rounded border p-2 bg-(--pr-surface)" type="number" min="0.01" max="100000" step="0.01" required value={amount} onChange={e => setAmount(e.target.value)}/></label><label className="block">Reason<textarea className="block w-full rounded border p-2 bg-(--pr-surface)" required minLength={10} maxLength={1000} value={reason} onChange={e => setReason(e.target.value)}/></label><Button type="submit" disabled={saving}>{saving ? 'Submitting…' : 'Submit for approval'}</Button></form>}</section>}
 {list.isLoading && <p role="status">Loading payments…</p>}{list.isError && <p role="alert">{list.error.message}</p>}
 {list.data && <section className="rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4 space-y-3">
   <div className="overflow-x-auto"><table className="w-full text-sm text-left">
     <thead><tr>{['Source', 'Revision', 'Status', 'Approved total', 'Paid through payroll', 'Details'].map(h => <th key={h} className="p-2">{h}</th>)}</tr></thead>
     <tbody>{list.data.items.map(r => {
       const reason=r.financialState?r.financialState.reason:r.lastErrorCode;
       return <tr key={r.id} className="border-t border-(--pr-border)">
         <td className="p-2">{r.sourceType} · {r.sourceId}</td><td className="p-2">{r.revision}</td>
         <td className="p-2">{label(r.financialState?.state ?? r.status)}{reason&&<div>{label(reason)}</div>}</td>
         <td className="p-2">₹{r.financialState?.totalAmount ?? '—'}</td><td className="p-2">₹{r.financialState?.paidAmount ?? '—'}</td>
         <td className="p-2"><Button variant="secondary" disabled={saving} onClick={() => setSelected(r.id)}>History</Button></td>
       </tr>;
     })}</tbody>
   </table></div>
 {!list.data.items.length && <p>{list.data.hrmsLinked === false ? 'Your Avenza account is not linked to an HRMS employee yet. Ask an administrator to synchronize and enroll your employee record.' : 'No payroll contributions yet.'}</p>}
   <div className="flex gap-3 items-center"><Button variant="secondary" disabled={page === 1} onClick={() => setPage(v => v - 1)}>Previous</Button><span>Page {page} · {list.data.total} records</span><Button variant="secondary" disabled={page * 50 >= list.data.total} onClick={() => setPage(v => v + 1)}>Next</Button></div>
 </section>}
 {request && <section className="rounded-xl border border-(--pr-border) bg-(--pr-surface) p-4 space-y-3"><h2 className="font-semibold">Payment history</h2>{detail.isLoading && <p>Loading history…</p>}{detail.isError && <p role="alert">{detail.error.message}</p>}{detail.data && <><p>{detail.data.item.sourceId} · revision {detail.data.item.revision}</p>{!detail.data.history.length && <p>Awaiting a confirmed HRMS event.</p>}{detail.data.history.map(h => <article key={h.id} className="border-t border-(--pr-border) pt-3"><p>{new Date(h.receivedAt).toLocaleString()} · {label(h.payload.state)} · ₹{h.payload.totalAmount ?? '—'}</p>{h.payload.reason && <p>{label(h.payload.reason)}</p>}{h.payload.entries.map(e => <p key={e.id} className="text-sm text-(--pr-text-muted)">{e.month}/{e.year}: ₹{e.amount} · {label(e.status)}{e.payrollId ? ` · payroll ${e.payrollId}` : ''}</p>)}</article>)}</>}</section>}
 </div>;
}
