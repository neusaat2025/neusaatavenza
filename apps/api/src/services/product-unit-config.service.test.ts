import { describe,it,expect,vi } from 'vitest';
import { productUnitChange } from './product-unit-config.service.js';

function db() {
  const model = () => ({count:vi.fn().mockResolvedValue(0)});
  return {productUnitEntry:{findMany:vi.fn().mockResolvedValue([])},product:{},
    orderItem:model(),secondaryOrderItem:model(),sample:model(),samplePlan:model(),productBatch:model(),
    doctorInventoryTxn:model(),doctorInventoryBalance:model(),stockistInventory:model(),chemistInventory:model(),productSalesTarget:model(),stockRequest:model(),sampleAllocation:model(),territorySampleStock:model(),sampleStockTxn:model(),inventoryBatchMovement:model()};
}
describe('product unit configuration safety',()=>{
  const original={id:'p',tenantId:'t',stock:0,quantityUnit:'bottle',contentQuantity:100,contentUnit:'ml',unitVersion:1};
  it('allows explicit legacy confirmation without adjusting balances or legacy sample limits',async()=>{
    const result=await productUnitChange(db() as never,'t',{quantityUnit:'bottle',contentQuantity:100,contentUnit:'ml'}, {id:'p',stock:100,quantityUnit:null,samplePackSize:10} as never);
    expect(result).toMatchObject({quantityUnit:'bottle',unitVersion:1});
    expect(result).not.toHaveProperty('stock'); expect(result).not.toHaveProperty('samplePackSize');
  });
  it.each(['orderItem','secondaryOrderItem','sample','samplePlan','productBatch','doctorInventoryTxn','doctorInventoryBalance','stockistInventory','chemistInventory','productSalesTarget','stockRequest','sampleAllocation','territorySampleStock','sampleStockTxn','inventoryBatchMovement'] as const)('locks presentation after %s use',async model=>{
    const mock=db();mock[model].count.mockResolvedValue(1);
    await expect(productUnitChange(mock as never,'t',{contentQuantity:30},original as never)).rejects.toMatchObject({code:'product_unit_locked'});
  });
  it('permits a correction before any stock/history exists',async()=>{
    expect(await productUnitChange(db() as never,'t',{contentQuantity:30},original as never)).toMatchObject({contentQuantity:30,unitVersion:2});
  });
  it('retains old payload compatibility without querying the catalogue',async()=>{
    const mock=db(); expect(await productUnitChange(mock as never,'t',{},original as never)).toEqual({});
    expect(mock.productUnitEntry.findMany).not.toHaveBeenCalled();
  });
});
