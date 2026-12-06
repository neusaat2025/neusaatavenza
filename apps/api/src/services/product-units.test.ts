import { describe,it,expect } from 'vitest';
import { z } from 'zod';
import { canonicalUnit,normaliseUnitChange,quantityText,unitInputFields,unitSnapshot,quantityBreakdown,assertUnitVersion,packContents,productPresentationKey } from './product-units.js';

describe('product transaction units',()=>{
  it('keeps legacy and different physical presentations separate in reports',()=>{
    const bottle = { quantityUnit: 'bottle', contentQuantity: 100, contentUnit: 'ml' };
    expect(productPresentationKey('p1', null)).toBe(productPresentationKey('p1', unitSnapshot()));
    expect(productPresentationKey('p1', bottle)).not.toBe(productPresentationKey('p1', null));
    expect(productPresentationKey('p1', bottle)).not.toBe(productPresentationKey('p2', bottle));
    expect(productPresentationKey('p1', bottle)).not.toBe(productPresentationKey('p1', {...bottle, contentQuantity: 30}));
  });
  it('formats counted contents and measurement symbols without conversion',()=>{
    expect(packContents({quantityUnit:'strip',contentQuantity:10,contentUnit:'tablet'})).toBe('10 tablets per strip');
    expect(packContents({quantityUnit:'vial',contentQuantity:500,contentUnit:'mcg'})).toBe('500 µg per vial');
  });
  it.each([['BTL','bottle'],['strips','strip'],['boxes','box'],['tablets','tablet']])('canonicalises %s', (input,expected)=>expect(canonicalUnit(input)).toBe(expected));
  it('accepts measurement aliases only for pack contents',()=>{
    expect(canonicalUnit('LTR',true)).toBe('l');
    expect(canonicalUnit('millilitre',true)).toBe('ml');
    expect(()=>canonicalUnit('litre')).toThrow();
    expect(()=>canonicalUnit('kg')).toThrow();
    expect(()=>canonicalUnit('bottel')).toThrow();
  });
  it('allows decimal contents, without changing integer quantities or prices',()=>{
    const input=z.object(unitInputFields).parse({quantityUnit:'sachet',contentQuantity:'25.5',contentUnit:'g'});
    const product=normaliseUnitChange(input);
    expect(product).toMatchObject({quantityUnit:'sachet',contentQuantity:25.5,unitVersion:1});
    expect(quantityText(3,product)).toBe('3 sachets');
    expect(3*80).toBe(240);
    expect(z.number().int().safeParse(3.5).success).toBe(false);
  });
  it('requires a complete valid content pair',()=>{
    expect(()=>normaliseUnitChange({quantityUnit:'bottle',contentQuantity:100})).toThrow(/together/);
    expect(()=>normaliseUnitChange({contentQuantity:100,contentUnit:'ml'})).toThrow(/quantity unit/);
    expect(z.object(unitInputFields).safeParse({contentQuantity:0}).success).toBe(false);
    expect(z.object(unitInputFields).safeParse({contentQuantity:-1}).success).toBe(false);
  });
  it('does not infer or rewrite legacy meanings',()=>{
    expect(normaliseUnitChange({})).toEqual({});
    expect(unitSnapshot()).toMatchObject({quantityUnit:null,unitVersion:0,unitSetupNeeded:true});
    expect(quantityText(4)).toBe('4 units');
  });
  it('rejects stale configuration, but accepts older clients',()=>{
    expect(()=>assertUnitVersion({unitVersion:1},{unitVersion:2})).toThrow(/Refresh/);
    expect(()=>assertUnitVersion({}, {unitVersion:2})).not.toThrow();
    expect(()=>normaliseUnitChange({unitVersion:1},{unitVersion:2})).toThrow();
  });
  it('preserves custom labels in snapshots',()=>{
    const p=normaliseUnitChange({quantityUnit:'pair'},undefined,[{kind:'count',code:'pair',singular:'pair',plural:'pairs'}]);
    expect(quantityText(2,unitSnapshot(p))).toBe('2 pairs');
    expect(p).not.toHaveProperty('packSize');
    expect(p).not.toHaveProperty('samplePackSize');
  });
  it('keeps mixed unit totals separate',()=>expect(quantityBreakdown([
    {quantity:20,product:{quantityUnit:'bottle'}},{quantity:30,product:{quantityUnit:'strip'}}
  ])).toEqual([{quantity:20,quantityUnit:'bottle',label:'20 bottles'},{quantity:30,quantityUnit:'strip',label:'30 strips'}]));
});
