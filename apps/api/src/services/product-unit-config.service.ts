import type { Prisma, Product } from '@prisma/client';
import { assertUnitVersion, normaliseUnitChange, type UnitInput } from './product-units.js';

type Db = Pick<Prisma.TransactionClient,'productUnitEntry'|'product'|'orderItem'|'secondaryOrderItem'|'sample'|'samplePlan'|'productBatch'|'doctorInventoryTxn'|'doctorInventoryBalance'|'stockistInventory'|'chemistInventory'|'productSalesTarget'|'stockRequest'|'sampleAllocation'|'territorySampleStock'|'sampleStockTxn'|'inventoryBatchMovement'>;
export async function productUnitChange(db: Db, tenantId: string, input: UnitInput, existing?: Product | null) {
  assertUnitVersion(input,existing ?? {});
  if (!existing && input.quantityUnit && input.contentQuantity === undefined && input.contentUnit != null) throw Object.assign(new Error('Contents per unit is required with a content unit.'), {statusCode:400});
  if (!['quantityUnit','contentQuantity','contentUnit','productForm','packagingNote'].some(key => input[key as keyof UnitInput] !== undefined)) return {};
  const custom = await db.productUnitEntry.findMany({ where: { tenantId } });
  const change = normaliseUnitChange(input, existing ?? undefined, custom);
  if (existing?.quantityUnit && 'quantityUnit' in change && (
    change.quantityUnit !== existing.quantityUnit || change.contentUnit !== existing.contentUnit ||
    change.contentQuantity !== (existing.contentQuantity == null ? null : Number(existing.contentQuantity))
  )) {
    if (existing.unitUsedAt || existing.stock !== 0) throw Object.assign(new Error('This product has stock, history or plans. Create a separate product for a different unit or pack size.'), {statusCode:409,code:'product_unit_locked'});
    const id = existing.id;
    const counts = await Promise.all([
      db.orderItem.count({where:{productId:id}}), db.secondaryOrderItem.count({where:{productId:id}}),
      db.sample.count({where:{productId:id}}), db.samplePlan.count({where:{productId:id}}),
      db.productBatch.count({where:{productId:id}}), db.doctorInventoryTxn.count({where:{productId:id}}),
      db.stockistInventory.count({where:{productId:id}}), db.chemistInventory.count({where:{productId:id}}),
      db.productSalesTarget.count({where:{productId:id}}),
      db.doctorInventoryBalance.count({where:{productId:id}}),
      db.sampleAllocation.count({where:{productId:id}}),
      db.territorySampleStock.count({where:{productId:id}}),
      db.sampleStockTxn.count({where:{productId:id}}),
      db.inventoryBatchMovement.count({where:{productId:id}}),
      db.stockRequest.count({where:{tenantId,lines:{array_contains:[{productId:id}]}}}),
    ]);
    if (existing.stock !== 0 || counts.some(Boolean)) throw Object.assign(new Error('This product has stock, history or plans. Create a separate product for a different unit or pack size.'), {statusCode:409,code:'product_unit_locked'});
  }
  return change;
}
