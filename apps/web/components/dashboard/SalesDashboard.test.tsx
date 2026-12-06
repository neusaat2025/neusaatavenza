import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe,it,expect } from 'vitest';
import { SalesDashboard, type SalesData } from './SalesDashboard';
import { preserveSalesSections } from './dashboard-presentation';
const fixture=JSON.parse(readFileSync('../../tests/fixtures/dashboard-sales.json','utf8'));
function render(options:Record<string,unknown>={}) {return renderToStaticMarkup(<SalesDashboard data={fixture.sales} period={fixture.period} team primary secondary targetAllowed type="secondary" onChange={()=>{}} failed={false} loading={false} selection={{group:'employees',sort:'name',search:''}} {...options}/>);}
describe('sales dashboard',()=>{
 it('finishes loading with an unavailable comparison when detailed sales are absent',()=>{
  const html=render({data:undefined});
  expect(html).toContain('Comparison temporarily unavailable.');
  expect(html).not.toContain('Loading comparison');
 });
 it('renders exact dates and values in cumulative chart tooltips',()=>{
  const html=render();
  for(const point of fixture.sales.target.cumulativeSeries){
   const amount=point.value.toLocaleString('en-IN',{maximumFractionDigits:2});
   expect(html).toContain(`<title>${point.date}: ₹${amount}</title>`);
  }
 });
 it('explains extra previous-period days rather than dropping their value',()=>{const sales={...fixture.sales,secondary:{...fixture.sales.secondary,series:{...fixture.sales.secondary.series,previousRemainder:[{date:'2026-01-31',value:120}]}}};const html=render({data:sales});expect(html).toContain('Additional previous-period days');expect(html).toContain('2026-01-31');expect(html).toContain('₹120');});
 it('keeps exact money, comparison dates and configured target basis',()=>{const html=render();expect(html).toContain('₹1,05,026.25');expect(html).toContain('2026-09-14');expect(html).toContain('₹60,000');expect(html).toContain('Untargeted sales in selected range');expect(html).toContain('₹45,026.25');});
 it('primary orders have their own average and no secondary target or mix',()=>{const html=render({type:'primary'});expect(html).toContain('Average order value');expect(html).toContain('₹80,250');expect(html).not.toContain('Configured target progress');expect(html).not.toContain('Sales by recorded client type');});
 it('hides forbidden target data even when an older cache contains it',()=>{const html=render({targetAllowed:false,primary:false});expect(html).not.toContain('Target achieved');expect(html).not.toContain('Configured target progress');expect(html).not.toContain('One eligible employee has no sales target');expect(html).not.toContain('Target-period actual');});
 it('does not turn temporary failures into zero sales',()=>{const html=render({data:{...fixture.sales,secondary:null,customerMix:null,target:{state:'temporarily_unavailable'}},failed:true});expect(html).toContain('Target information is temporarily unavailable.');expect(html).toContain('Detailed sales are temporarily unavailable.');});
 it('retains temporary sections but never resurrects forbidden sections',()=>{const next={...fixture.sales,primary:null,secondary:null,sectionStates:{primary:'not_permitted',secondary:'temporarily_unavailable'}} as SalesData;const value=preserveSalesSections(next,fixture.sales);expect(value.primary).toBeNull();expect(value.secondary?.current).toBe(105026.25);});
});
