"use client";
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { api } from '@/lib/apiClient';
import { Button } from '@/components/ui/Button';

export function AttendancePolicySettings() {
  const params = useSearchParams();
  const data = useQuery({ queryKey: ['attendance-policy'], queryFn: () => api<{ connections: {
    id: string; externalId: string; attendancePolicyFrom: string | null; configuration: { capabilities?: string[] };
  }[] }>('/payroll-integration/attendance-policy') });
  const [from, setFrom] = useState(''), [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const connection = data.data?.connections.find(c => c.id === params.get('connection')) ?? data.data?.connections[0];
  const capable = connection?.configuration?.capabilities?.includes('approved-work-attendance-v1');
  async function adopt() {
    if (!connection) return;
    setBusy(true); setMessage('');
    try { await api('/payroll-integration/attendance-policy', { method: 'POST', body: { connectionId: connection.id, effectiveFrom: from, reason } });
      await data.refetch(); setMessage('Automatic attendance enabled. The worker will reconcile eligible days.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save attendance policy.'); }
    finally { setBusy(false); }
  }
  return <section className="space-y-3 rounded-xl border border-(--pr-border) p-4">
    <h2 className="text-lg font-semibold">Automatic attendance from approved work</h2>
    <p>Field work needs an approved daily DCR, one completed call and 1 km verified travel. Other work types use activity confirmation. Technical alerts do not require a separate attendance approval.</p>
    <p className="text-sm">This changes attendance only. Existing expense approval and reimbursement rules continue.</p>
    {data.isError && <p role="alert">Attendance policy could not be loaded. Check that the API migration has been applied.</p>}
    {connection?.attendancePolicyFrom ? <p>Enabled from {connection.attendancePolicyFrom.slice(0, 10)}. Previously received legacy days are preserved.</p> : <>
      {!capable && <p role="status">Deploy HRMS attendance support and use Sync now before enabling.</p>}
      <label className="block">Apply to work dates from<input className="pr-input block" type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <p className="text-sm">Choose the pilot start date. Pending days from this date are re-evaluated and obsolete review requests are retired. This date cannot be changed here after adoption.</p>
      <label className="block">Reason<input className="pr-input block" value={reason} onChange={e => setReason(e.target.value)} minLength={5} maxLength={500} /></label>
      <Button disabled={!capable || !from || reason.trim().length < 5 || busy} onClick={() => void adopt()}>Enable automatic attendance</Button>
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}
