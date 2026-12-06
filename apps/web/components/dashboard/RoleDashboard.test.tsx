import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Target } from './RoleDashboard';
import { PairedChart } from './ReferenceDashboard';

describe('dashboard target states', () => {
  it('shows one accessible call-target ring and no fabricated unavailable achievement', () => {
    const available = renderToStaticMarkup(<Target title="Call target" target={50} actual={42} configured={1} percent={84} />);
    expect(available).toContain('Call target achievement: 84.0%');
    expect(available).toContain('42 / 50');
    const missing = renderToStaticMarkup(<Target title="Call target" target={50} actual={null} configured={1} percent={null} />);
    expect(missing).not.toContain('conic-gradient');
    expect(missing).toContain('Unavailable / 50');
  });
  it('keeps currency and punctuation readable in exact chart details', () => {
    const html=renderToStaticMarkup(<PairedChart title="Orders" first={[{date:'2026-10-01',value:80.25}]} second={[{date:'2026-10-01',value:45.5}]} firstLabel="Primary" secondLabel="Secondary" money />);
    expect(html).toContain('₹80.25');expect(html).toContain('₹45.5');
    expect(html).not.toContain('Â');expect(html).not.toContain('â€');
  });
  const render = (target: number | null, actual: number | null, configured: number | null, percent: number | null = null) => renderToStaticMarkup(<Target title="Calls" target={target} actual={actual} configured={configured} percent={percent} />);
  it('distinguishes missing configuration from a failed or forbidden read', () => {
    expect(render(null, null, 0)).toContain('Target not configured');
    expect(render(null, null, null)).toContain('Target information unavailable');
    expect(render(null, null, null)).not.toContain('0 employees');
  });
  it('does not invent achievement for unavailable activity', () => {
    const html = render(20, null, 1);
    expect(html).toContain('Unavailable / 20');
    expect(html).not.toContain('<progress');
  });
  it('retains achievement above 100% while bounding the progress bar', () => {
    const html = render(20, 25, 1, 125);
    expect(html).toContain('125.0%');
    expect(html).toContain('value="100"');
  });
});
