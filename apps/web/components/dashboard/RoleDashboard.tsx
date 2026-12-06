"use client";

import React, { useEffect, useState, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/apiClient';
import { useAuthStore } from '@/stores/authStore';
import { usePermStore } from '@/stores/permStore';
import { ReferenceDashboard } from './ReferenceDashboard';
import { preserveDashboardSections, preserveSalesSections } from './dashboard-presentation';
import type { SalesData } from './SalesDashboard';

type Option = { id: string; name: string; managerId?: string | null; active?: boolean };
type Window = { from: string; to: string };
export type Meta = { enabled: boolean; generatedAt: string; scope: string; timezone: string; basis: string; views: string[];
  sectionStates?: Record<string, string>; availableModules?: string[]; hierarchy?: { presentation: string; activeEmployees: number; branchCount: number };
  identity: { name: string; designation?: string; departmentName?: string; role: string };
  period: { current: Window; previous: Window }; unavailable: string[];
  options: { employees: Option[]; teams: Option[]; teamHeadquarters: Option[]; headquarters: Option[]; routes: Option[]; areas: Option[] } };
type Change = { current: number; previous: number; change: number; percent: number | null };
export type Overview = Meta & { queues: { key: string; label: string; count: number; oldestAt: string | null; path: string; kind: string }[];
  actions: { label: string; path: string }[]; today: { date: string; planned: number | null; completed: number | null; plannedCompleted: number | null; additional: number | null; onDuty: number | null; activeEmployees: number;
    stops?: { total: number; path: string; items: { targetType: string; targetId: string; name: string | null; sequence: number; appointmentTime?: string | null; status: string }[] } | null; workforceStates?: { workType: string | null; state: string; count: number }[];
    workforce: { id: string; name: string; workType: string | null; state: string; planned: number | null; completed: number | null; next: string | null }[]; total: number } };
export type Performance = Meta & { calls: Change | null; reach: number | null; series: { date: string; value: number }[] | null;
  plannedSeries?: { date: string; value: number }[] | null; salesSeries?: { date: string; primary: number | null; secondary: number | null }[] | null;
  callTarget: { target: number | null; actual: number | null; configured: number | null; percent: number | null; reason?: string };
  salesTarget: { target: number | null; actual: number | null; configured: number | null; percent: number | null; period: { label: string } | null };
  plannedCompletion: { planned: number; completed: number; additional: number; percent: number | null } | null;
  exceptions: Record<string, number | null> | null;
  secondaryOrders: Change | null; primaryComparison?: Change | null; primaryOrders: { value: number; count: number } | null;
  coverage: { assigned: number; covered: number; percent: number | null; calls: number; missingLocation: number; basis: string; byType: { type: string; assigned: number; covered: number; percent: number | null }[]; byCategory: { category: string; assigned: number; covered: number }[] } | null;
  dcr: { statuses: Record<string, number>; overdue: number; automatic: number } | null;
  coaching: { text: string; positive: boolean; path: string }[];
  extras: { sales?: SalesData; basis: string; rcpa?: number | null; sessions?: { status: string; source: string; _count: { _all: number }; _sum: { secondsViewed: number | null } }[] | null;
    stock?: { id: string; onHand: number; quantityLabel: string; territoryId: string; product: { name: string; quantityUnit?: string } }[] | null;
    detailing?: Record<string, number> | null; samples?: { name: string; reservedLabel: string; issuedLabel: string; approvedLabel: string }[];
    expiring?: { id: string; batchNo: string; expiryDate: string; quantityLabel: string; product: { name: string } }[] | null;
    pending?: { state: string; _count: { _all: number } }[] | null } | null };
export type Breakdown = Meta & { items: { id: string; name: string; designation?: string; active: boolean; headcount: number; hasReportees?: boolean; plannedCalls?: number | null; calls: number | null; reach: number | null; headquarter: string; coverage: { percent: number | null } | null; target: number | null; achieved: number | null; targetPeriod: string; awaitingDcrReview: number | null }[]; total: number; page: number; limit: number };
export type Filters = { view: string; period: string; from: string; to: string; teamId: string; employeeId: string; teamHeadquarterId: string; territoryId: string; routeId: string; areaId: string; clientType: string; category: string; section: string; workspace?: string; panel?: string; salesType?: string; salesGroup?: string; salesSort?: string; salesSearch?: string; salesPage?: string };
const labels: Record<string, string> = { self: 'My work', team: 'Team', organisation: 'Organisation', office: 'Admin Activity', field: 'Field work', training: 'Training', travel: 'Travel', meeting: 'Meeting', leave: 'Leave', holiday: 'Holiday', not_started: 'Not started', active: 'On duty', paused: 'Paused', completed: 'Completed', checked_out: 'Checked out' };
const card = 'rounded-2xl border border-[var(--pr-border)] bg-[var(--pr-surface)] p-5';
const input = 'rounded-lg border border-[var(--pr-border)] bg-[var(--pr-surface)] px-3 py-2 text-sm aria-pressed:bg-teal-600 aria-pressed:text-white aria-pressed:border-teal-600 focus-visible:ring-2 focus-visible:ring-teal-600';
const amount = (value: number | null | undefined, money = false) => value == null ? 'Unavailable' : `${money ? '₹' : ''}${value.toLocaleString('en-IN', { maximumFractionDigits: money ? 0 : 1 })}`;
export function Target({ title, target, actual, configured, detail, percent }: { title: string; target: number | null; actual: number | null; configured: number | null; detail?: string; percent: number | null }) {
  const pct = actual != null && target != null && target > 0 && configured != null ? percent : null;
  const ring = title.toLowerCase().includes('call') && pct != null;
  return <section className={`${card} fp-target`}><h3 className="font-semibold">{title}</h3><div className="fp-target-content">
    {ring&&<div className="fp-target-ring" role="img" aria-label={`${title} achievement: ${pct.toFixed(1)}%`} style={{background:`conic-gradient(#008b8f ${Math.min(100,Math.max(0,pct))}%,var(--pr-border) 0)`}}><div><strong>{pct.toFixed(1)}%</strong><span>Achieved</span></div></div>}
    <div><p className="my-2">{configured == null ? 'Target information unavailable' : target == null ? 'Target not configured' : `${amount(actual)} / ${amount(target)}${pct == null || ring ? '' : ` · ${pct.toFixed(1)}%`}`}</p>{pct != null && <progress className={ring?'sr-only':'w-full accent-teal-600'} value={Math.min(Math.max(pct,0), 100)} max={100} aria-label={title} />}<p className="text-xs text-[var(--pr-text-muted)]">{configured == null ? 'Configuration unavailable' : `${configured} employees with targets`}{detail ? ` · ${detail}` : ''}</p></div>
  </div></section>;
}
export function RoleDashboard({ fallback }: { fallback?: React.ReactNode }) {
  const queryClient = useQueryClient();
  useEffect(() => { const changed = () => { void queryClient.invalidateQueries({ queryKey: ['role-dashboard'] }); }; window.addEventListener('avenza:accepted-mutation', changed); return () => window.removeEventListener('avenza:accepted-mutation', changed); }, [queryClient]);
  const user = useAuthStore(s => s.user);
  const permissions = usePermStore(s=>s.permissions);
  const defaultView = user?.role === 'manager' ? 'team' : ['admin', 'super_admin'].includes(user?.role ?? '') ? 'organisation' : 'self';
  const defaults: Filters = { view: defaultView, period: 'month', from: '', to: '', teamId: '', employeeId: '', teamHeadquarterId: '', territoryId: '', routeId: '', areaId: '', clientType: '', category: '', section: 'operations', workspace: 'business' };
  const storageKey = `dashboard-v2:${user?.tenantId}:${user?.id}:${user?.accessScopeRevision ?? ''}`;
  const [filters, setFilters] = useState(defaults), [loaded, setLoaded] = useState(false);
  const [group, setGroup] = useState(''), [search, setSearch] = useState(''), [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  useEffect(() => { const timer = setTimeout(() => { setSearch(searchInput); setPage(1); }, 300); return () => clearTimeout(timer); }, [searchInput]);
  useEffect(() => { try { const saved = sessionStorage.getItem(storageKey); setFilters(saved ? { ...defaults, ...JSON.parse(saved) } : defaults); } catch { setFilters(defaults); } setLoaded(true); }, [storageKey]); // eslint-disable-line react-hooks/exhaustive-deps
  function update(patch: Partial<Filters>) { const next = { ...filters, ...patch }; setFilters(next); setPage(1); sessionStorage.setItem(storageKey, JSON.stringify(next)); }
  const baseKey = ['role-dashboard', user?.tenantId, user?.id, user?.accessScopeRevision, filters.view];
  const overview = useQuery({ queryKey: [...baseKey, 'overview'], queryFn: () => api<Overview>('/dashboard/v2/overview', { query: { view: filters.view } }), enabled: loaded, staleTime: 30000, refetchOnWindowFocus: true, refetchOnReconnect: true });
  const query = Object.fromEntries(Object.entries({...filters, section: 'operations'}).filter(([key, value]) => value !== '' && !['workspace','panel','salesType','salesGroup','salesSort','salesSearch','salesPage'].includes(key)));
  const effectiveGroup = group || (overview.data?.hierarchy?.presentation === 'team' ? 'employees' : 'branches');
  const saved = useRef(new Map<string, Performance>());
  const owner = JSON.stringify([...baseKey, query]);
  const [secondary, setSecondary] = useState('');
  useEffect(()=>{setSecondary('');setGroup('');setSearchInput('');},[storageKey,filters.view]);
  const validRange = filters.period !== 'custom' || !!filters.from && !!filters.to && filters.to >= filters.from && (Date.parse(filters.to) - Date.parse(filters.from)) / 86400000 < 366;
  const performance = useQuery({ queryKey: [...baseKey, 'performance', query], queryFn: async () => { const next = await api<Performance>('/dashboard/v2/performance', { query }); const value = preserveDashboardSections(next, saved.current.get(owner)); saved.current.set(owner, value); if(saved.current.size > 12) saved.current.delete(saved.current.keys().next().value!); return value; }, enabled: !!overview.data?.enabled && validRange, staleTime: 60000, refetchOnWindowFocus: true, refetchOnReconnect: true });
  const salesEnabled = (filters.view === 'organisation' ? filters.workspace !== 'operations' : filters.panel === 'sales') && (permissions.orders !== 'none' && !!permissions.orders || permissions.secondary_orders !== 'none' && !!permissions.secondary_orders);
  const salesQuery = {...query, section:'sales', salesType: filters.salesType ?? (permissions.secondary_orders && permissions.secondary_orders !== 'none' ? 'secondary' : 'primary'), group:filters.salesGroup??effectiveGroup, sort:filters.salesSort??'name', search:filters.salesSearch??'', page:filters.salesPage??'1'};
  const breakdown = useQuery({ queryKey: [...baseKey, 'breakdown', query, effectiveGroup, search, page], queryFn: () => api<Breakdown>('/dashboard/v2/breakdown', { query: { ...query, group: effectiveGroup, search, page } }), enabled: !!performance.data && filters.view !== 'self' && !salesEnabled, staleTime: 60000, refetchOnWindowFocus: true, refetchOnReconnect: true });
  const extraQuery = salesEnabled ? salesQuery : {...query, section:secondary};
  const savedSales = useRef(new Map<string,SalesData>());
  const extraOwner = JSON.stringify([...baseKey,extraQuery]);
  const extra = useQuery({queryKey:[...baseKey,'secondary',extraQuery],queryFn:async()=>{const value=await api<Performance>('/dashboard/v2/performance',{query:extraQuery});if(value.extras?.sales){value.extras.sales=preserveSalesSections(value.extras.sales,savedSales.current.get(extraOwner));savedSales.current.set(extraOwner,value.extras.sales);if(savedSales.current.size>12)savedSales.current.delete(savedSales.current.keys().next().value!);}return value;},enabled:!!overview.data?.enabled && (salesEnabled || !!secondary) && validRange,staleTime:300000});
  const denied = (error: unknown) => [401, 403, 423].includes((error as { status?: number } | null)?.status ?? 0);
  const o = denied(overview.error) ? undefined : overview.data, p = denied(performance.error) ? undefined : performance.data;
  if (!o) return <div className={card} role="status">{overview.isError ? 'Dashboard is temporarily unavailable. It will reload automatically when the connection recovers.' : 'Loading your dashboard…'}</div>;
  if (!o.enabled) return fallback ?? <div className={card}>Your dashboard configuration has changed. The standard dashboard will be used after your profile refreshes.</div>;
  const permitted = new Set(Object.entries(permissions).filter(([,level])=>level!=='none').map(([key])=>key));
  const availableModules=o.availableModules?o.availableModules.filter(key=>permitted.has(key)):[...permitted];
  return <ReferenceDashboard overview={{...o,availableModules}} performance={p} breakdown={denied(breakdown.error) ? undefined : breakdown.data} filters={filters}
    update={update} group={effectiveGroup} onGroup={value=>{setGroup(value);setPage(1);}} search={searchInput} onSearch={setSearchInput} page={page} onPage={setPage}
    onDrill={row=>{update(effectiveGroup==='branches' && row.hasReportees!==false ? {teamId:row.id,employeeId:''}:{employeeId:row.id});setGroup('employees');setSearchInput('');}}
    performanceFailed={performance.isError} breakdownFailed={breakdown.isError} refreshing={performance.isFetching} secondary={secondary} onSecondary={setSecondary} extras={denied(extra.error)?undefined:extra.data} extraFailed={extra.isError} />;
}
