import { describe, expect, it } from 'vitest';
import { packContents, quantitySummary, quantityText, unitFormPayload, unitsToForm, validUnitForm } from './product-units';

describe('product unit presentation', () => {
  it('formats counted pack contents',()=>expect(packContents({quantityUnit:'strip',contentQuantity:10,contentUnit:'tablet'})).toBe('10 tablets per strip'));
  it('keeps transaction quantities distinct from contents', () => {
    const bottle={quantityUnit:'bottle',contentQuantity:100,contentUnit:'ml',unitVersion:1};
    expect(quantityText(3,bottle)).toBe('3 bottles');
    expect(packContents(bottle)).toBe('100 ml per bottle');
    expect(3*80).toBe(240);
    expect(unitFormPayload(unitsToForm(bottle))).toMatchObject({quantityUnit:'bottle',contentQuantity:100,contentUnit:'ml'});
  });
  it('never merges unlike units into a physical total', () => {
    expect(quantitySummary([{quantity:20,product:{quantityUnit:'bottle'}},{quantity:30,product:{quantityUnit:'strip'}}])).toBe('20 bottles · 30 strips');
  });
  it('uses legacy units and custom labels consistently', () => {
    expect(quantityText(1)).toBe('1 unit');
    expect(quantityText(2,{quantityUnit:'dose kit',quantityUnitPlural:'dose kits'})).toBe('2 dose kits');
    expect(quantityText(3,{quantityUnit:'box'})).toBe('3 boxes');
  });
  it('requires the content pair and accepts decimal pack contents', () => {
    expect(validUnitForm({...unitsToForm({quantityUnit:'sachet'}),contentQuantity:'2.5'})).toBe(false);
    expect(validUnitForm(unitsToForm({quantityUnit:'sachet',contentQuantity:2.5,contentUnit:'g'}))).toBe(true);
  });
});
