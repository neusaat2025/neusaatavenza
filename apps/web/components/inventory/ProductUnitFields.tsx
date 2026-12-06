"use client";
import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchUnitCatalogue, createUnitCatalogueEntry } from '@/lib/api';
import { usePermStore } from '@/stores/permStore';
import type { UnitForm } from '@/lib/product-units';

export function ProductUnitFields({form,set}:{form:UnitForm;set:(key:keyof UnitForm,value:string)=>void}) {
  const id = useId();
  const query = useQuery({queryKey:['product-unit-catalogue'],queryFn:fetchUnitCatalogue,staleTime:300000});
  const cache = useQueryClient();
  const [custom,setCustom] = useState({kind:'count' as 'count'|'form',singular:'',plural:''});
  const [adding,setAdding] = useState(false);
  const [error,setError] = useState('');
  const [saving,setSaving] = useState(false);
  const full = usePermStore(s => s.can('products','full'));
  async function saveCustom() {
    setSaving(true); setError('');
    try {
      await createUnitCatalogueEntry(custom);
      await cache.invalidateQueries({queryKey:['product-unit-catalogue']});
      set(custom.kind === 'count' ? 'quantityUnit' : 'productForm',custom.singular.trim().toLowerCase().replace(/\s+/g,' '));
      setAdding(false); setCustom({kind:'count',singular:'',plural:''});
    } catch (e) {setError((e as Error).message);} finally {setSaving(false);}
  }
  return <fieldset className="col-span-2 rounded-xl border p-3 space-y-3">
    <legend className="text-sm font-semibold px-1">Product unit and presentation</legend>
    <p className="text-xs">All quantities and rates refer to one transaction unit. Contents describe the pack; no stock or price conversion is performed.</p>
    {query.isError && <p role="alert" className="text-sm text-red-600">Unable to load units. <button type="button" onClick={()=>query.refetch()}>Retry</button></p>}
    <div className="grid grid-cols-2 gap-3">
      <label className="text-xs">Quantity unit *<input className="pr-input" list={`${id}-count`} value={form.quantityUnit} onChange={e=>set('quantityUnit',e.target.value)} placeholder="Search units, e.g. bottle" /></label>
      <datalist id={`${id}-count`}>{query.data?.countUnits.map(u=><option key={u.code} value={u.code}>{[u.singular,...u.aliases ?? []].join(' · ')}</option>)}</datalist>
      <label className="text-xs">Product form<input className="pr-input" list={`${id}-forms`} value={form.productForm} onChange={e=>set('productForm',e.target.value)} placeholder="Optional, e.g. syrup" /></label>
      <datalist id={`${id}-forms`}>{query.data?.forms.map(u=><option key={u.code} value={u.code} />)}</datalist>
      <label className="text-xs">Contents per unit<input type="number" min="0.0001" step="0.0001" className="pr-input" value={form.contentQuantity} onChange={e=>set('contentQuantity',e.target.value)} placeholder="e.g. 100" /></label>
      <label className="text-xs">Content unit<input className="pr-input" list={`${id}-contents`} value={form.contentUnit} onChange={e=>set('contentUnit',e.target.value)} placeholder="e.g. ml" /></label>
      <datalist id={`${id}-contents`}>{query.data?.contentUnits.map(u=><option key={u.code} value={u.code}>{[u.singular,...u.aliases ?? []].join(' · ')}</option>)}</datalist>
      <label className="col-span-2 text-xs">Packaging note (optional)<input maxLength={240} className="pr-input" value={form.packagingNote} onChange={e=>set('packagingNote',e.target.value)} placeholder="e.g. 10 strips × 10 tablets" /></label>
    </div>
    {!form.quantityUnit && <p className="text-xs">Unit setup needed. Confirm the meaning of existing quantities; balances and prices will not be recalculated.</p>}
    <p className="text-xs">Once used, a different unit or pack content requires a separate product. Legacy sample-pack limits remain unchanged and need explicit review.</p>
    {full && <button type="button" className="text-sm underline" onClick={()=>setAdding(!adding)}>Add a custom count unit or form</button>}
    {adding && <div className="space-y-2">
      <select className="pr-input" value={custom.kind} onChange={e=>setCustom({...custom,kind:e.target.value as 'count'|'form'})}><option value="count">Count unit</option><option value="form">Product form</option></select>
      <input aria-label="Singular label" className="pr-input" value={custom.singular} onChange={e=>setCustom({...custom,singular:e.target.value})} placeholder="Singular label" />
      <input aria-label="Plural label" className="pr-input" value={custom.plural} onChange={e=>setCustom({...custom,plural:e.target.value})} placeholder="Plural label" />
      <button type="button" disabled={saving || !custom.singular.trim() || !custom.plural.trim()} onClick={saveCustom}>Save catalogue entry</button>
      {error && <p role="alert">{error}</p>}
    </div>}
  </fieldset>;
}
