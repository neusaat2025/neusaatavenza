import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OverviewSalesSummary } from './ReferenceDashboard';

const performance: React.ComponentProps<typeof OverviewSalesSummary>['p'] = {
  primaryOrders: { value: 123456.75, count: 4 },
  primaryComparison: { current: 123456.75, previous: 100000, change: 23456.75, percent: 23.46 },
  secondaryOrders: { current: 76543.25, previous: 0, change: 76543.25, percent: null },
  salesTarget: { percent: 76.54, target: 100000, actual: 76543.25, configured: 1, period: null },
  sectionStates: { sales: 'available', primaryOrders: 'available', secondaryOrders: 'available', salesTarget: 'available' },
};
const render = (p = performance, primary = true, secondary = true) => renderToStaticMarkup(
  <OverviewSalesSummary p={p} primary={primary} secondary={secondary} targetAllowed onOpen={() => {}} />,
);

describe('Overview sales summaries', () => {
  it('shows separate exact values and distinct sales destinations', () => {
    const html = render();
    expect(html).toContain('Primary orders');
    expect(html).toContain('Secondary sales');
    expect(html).toContain('₹1,23,456.75');
    expect(html).toContain('₹76,543.25');
    expect(html).toContain('23.46% vs comparable period');
    expect(html).toContain('No previous baseline');
    expect(html.match(/76.54% of configured target/g)).toHaveLength(1);
    expect(html).toContain('aria-label="View primary orders"');
    expect(html).toContain('aria-label="View secondary sales"');
    expect(html).not.toContain('₹2,00,000');
  });
  it('hides modules denied by current permissions or section states', () => {
    expect(render(performance, false)).not.toContain('Primary orders');
    expect(render({ ...performance, sectionStates: { ...performance.sectionStates, secondaryOrders: 'not_permitted' } })).not.toContain('Secondary sales');
  });
  it('does not turn unavailable reads or old comparisons into zero or zero baselines', () => {
    const html = render({ ...performance, primaryOrders: null, primaryComparison: undefined, secondaryOrders: null, sectionStates: { primaryOrders: 'temporarily_unavailable', secondaryOrders: 'temporarily_unavailable' } });
    expect(html).toContain('Temporarily unavailable');
    expect(html).not.toContain('₹0');
    expect(html).not.toContain('No previous baseline');
    expect(render({ ...performance, primaryComparison: undefined })).toContain('Comparison unavailable');
  });
});
