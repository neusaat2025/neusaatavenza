import type { ReportColumn } from '../types.js';
import { unitMetadata,packContents,type UnitMetadata } from '../../services/product-units.js';
export const unitColumns:ReportColumn[] = [
  {key:'quantityUnit',header:'Unit',width:16},
  {key:'packContents',header:'Pack Contents',width:28},
];
/** Pass a document snapshot for history; a missing snapshot always means legacy Units. */
export function unitFields(value:unknown) {
  const units=unitMetadata(value && typeof value === 'object' && !Array.isArray(value) ? value as UnitMetadata : {});
  return {quantityUnit:units.quantityUnitSingular,packContents:packContents(units)};
}
/** Product names are not unique, and legacy and confirmed quantities must not coalesce. */
export { productPresentationKey } from '../../services/product-units.js';
