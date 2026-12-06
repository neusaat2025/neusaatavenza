import { describe,expect,it } from 'vitest';
import { productUnitDatabaseConflict } from './product-unit-errors.js';
describe('unit database conflict response',()=>{
  it.each(['product_unit_locked','product_unit_version_conflict','product_unit_scope'])('maps %s without leaking SQL',code=>{
    const error={code:'P2004',meta:{database_error:`${code}: private SQL contents`}};
    expect(productUnitDatabaseConflict(error)?.statusCode).toBe(code === 'product_unit_scope' ? 400 : 409);
    expect(JSON.stringify(productUnitDatabaseConflict(error))).not.toContain('private SQL');
  });
  it('returns a retryable conflict for an aborted concurrent transaction',()=>expect(productUnitDatabaseConflict({code:'P2034'})?.statusCode).toBe(409));
  it('leaves unrelated database failures with the existing handler',()=>expect(productUnitDatabaseConflict({code:'P2004',message:'other constraint'})).toBeNull());
});
