/** Translate database-side concurrency guards without exposing SQL or payloads. */
export function productUnitDatabaseConflict(error: unknown) {
  if (!error || typeof error !== 'object') return null;
  const err = error as { code?: string; message?: string; meta?: unknown };
  if (!['P2004','P2010','P2034','P2003'].includes(err.code ?? '')) return null;
  const detail = `${err.message ?? ''} ${JSON.stringify(err.meta ?? {})}`;
  if (detail.includes('product_unit_locked')) return {
    statusCode:409,code:'product_unit_locked',message:'This product has stock, history or plans. Create a separate product for a different unit or pack size.',
  };
  if (detail.includes('product_unit_version_conflict')) return {
    statusCode:409,code:'product_unit_version_conflict',message:'Product units changed. Refresh the product and review the quantity before retrying.',
  };
  if (detail.includes('product_unit_scope')) return {
    statusCode:400,code:'product_not_found',message:'A selected product is not available in this company.',
  };
  if (err.code === 'P2034') return {
    statusCode:409,code:'concurrent_update',message:'Another update completed at the same time. Refresh and retry; no partial changes were saved.',
  };
  return null;
}
