import { expect, test } from '@playwright/test';

test.use({bypassCSP:true});
test.setTimeout(90000);
const identity = { id: 'manager', name: 'Suresh', email: 'test@example.test', role: 'manager', tenantId: 'test-tenant', tenantName: 'Test', permissions: [], designation: 'Regional Manager', departmentName: 'Sales', roleDashboardEnabled: true, accessScopeRevision: 'test-1' };
const options = { employees: [{ id: 'rep', name: 'Rep One' }], teams: [], teamHeadquarters: [{ id: 'hq', name: 'Dharmapuri' }], headquarters: [{ id: 'hq', name: 'Dharmapuri' }], routes: [], areas: [] };
const period = { current: { from: '2026-10-01', to: '2026-10-30' }, previous: { from: '2026-09-01', to: '2026-09-30' } };
test('manager defaults to Team, personal work is distinct, and period changes preserve today', async ({ page, baseURL }, info) => {
  const requests: string[] = [];
  await page.context().addCookies([{ name: 'pr_sess', value: '1', url: baseURL! }]);
  await page.addInitScript(user => localStorage.setItem('pr_auth', JSON.stringify({ state: { user, accessToken: null }, version: 0 })), identity);
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    let json: unknown = {};
    if (path.endsWith('/auth/refresh')) json = { accessToken: 'test-only-token' };
    else if (path.endsWith('/users/me')) json = { user: identity };
    else if (path.endsWith('/rbac/effective')) json = { permissions: { dashboard: 'read', coverage:'read', targets:'read', sales_targets:'read', secondary_orders:'read', tour_plan: 'full', doctors: 'full', client_approvals: 'full', dcr: 'full', visits: 'full' } };
    else if (path.endsWith('/notifications/count')) json = { count: 0 };
    else if (path.includes('/dashboard/v2/')) {
      requests.push(url.pathname + url.search);
      const view = url.searchParams.get('view') ?? 'team';
      const meta = { enabled: true, generatedAt: '2026-10-30T08:00:00Z', identity, scope: view, views: ['team','self'], timezone: 'Asia/Kolkata', basis: 'Current authorised reporting hierarchy', period, options, unavailable: [] };
      if (path.endsWith('/overview')) json = { ...meta, today: { date: '2026-10-30', completed: view === 'self' ? 1 : 8, planned: 5, plannedCompleted: 4, additional: 4, onDuty: 2, activeEmployees: 2, total: 2, workforce: [] }, actions: [{ label: 'My Day', path: '/my-day' }], queues: [{ key: 'doctorReview', kind: 'review', count: 2, label: 'Doctors approvals', oldestAt: '2026-10-29T08:00:00Z', path: '/client-approvals?view=assigned' }] };
      else if (path.endsWith('/performance')) json = { ...meta, calls: { current: view === 'self' ? 1 : 20, previous: 0, change: view === 'self' ? 1 : 20, percent: null }, reach: 12, series: [{ date: '2026-10-29', value: 8 }, { date: '2026-10-30', value: 12 }], callTarget: { target: 40, actual: 20, configured: 2, percent: 50 }, salesTarget: { target: null, actual: null, configured: 0, percent: null, period: null }, coverage: { assigned: 15, covered: 12, percent: 80, calls: 20, missingLocation: 0, basis: 'Current assigned universe', byType: [{ type: 'doctor', assigned: 15, covered: 12, percent: 80 }], byCategory: [] }, dcr: { statuses: { approved: 2, submitted: 1, draft: 1 }, overdue: 0, automatic: 1 }, plannedCompletion: { planned: 22, completed: 18, additional: 2, percent: 82 }, exceptions: null, extras: null, coaching: [] };
      else json = { ...meta, items: [{ id: 'rep', name: 'Rep One', active: true, headcount: 1, calls: 20, reach: 12, headquarter: 'Dharmapuri', coverage: { percent: 80 }, target: null, achieved: null, targetPeriod: 'Oct 2026', awaitingDcrReview: 1 }], total: 1, page: 1, limit: 50 };
    }
    await route.fulfill({ json,headers:{'access-control-allow-origin':baseURL!,'access-control-allow-credentials':'true','access-control-allow-headers':'authorization,content-type,x-request-id','access-control-allow-methods':'GET,POST,OPTIONS'} });
  });
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: /Suresh/ })).toBeVisible();
  await expect(page.getByText('Regional Manager · Sales', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Team', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('+20 · No previous baseline', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Doctors approvals/ })).toHaveAttribute('href', '/client-approvals?view=assigned');
  await expect(page.getByText('Target not configured', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('dashboard-desktop.png'), fullPage: true });
  expect(requests.filter(url => url.includes('/overview')).length).toBe(1);
  expect(requests.filter(url => url.includes('/performance')).length).toBe(1);
  await page.getByRole('button', { name: 'My work', exact: true }).click();
  await expect(page.getByText('+1 · No previous baseline', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Period', exact: true }).selectOption('last_month');
  await expect.poll(() => requests.some(url => url.includes('period=last_month'))).toBe(true);
  await expect(page.getByRole('link', { name: /Doctors approvals/ })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('dashboard-narrow.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
