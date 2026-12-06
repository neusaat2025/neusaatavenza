export interface ProductUnits {
  quantityUnit?: string | null;
  quantityUnitSingular?:string|null;
  quantityUnitPlural?:string|null;
  contentQuantity?: number | null;
  contentUnit?: string | null;
  productForm?: string | null;
  packagingNote?: string | null;
  unitVersion?: number;
  unitSetupNeeded?: boolean;
}
export type UnitOption = { code:string; singular:string; plural?:string; aliases?:string[] };
export type UnitCatalogue = { countUnits:UnitOption[]; contentUnits:UnitOption[]; forms:UnitOption[] };
export function unitLabel(product?:ProductUnits, plural = false) {
  const code = product?.quantityUnit || 'unit';
  const irregular:Record<string,string> = {box:'boxes',patch:'patches',bolus:'boluses',suppository:'suppositories',pessary:'pessaries'};
  return plural ? product?.quantityUnitPlural ?? irregular[code] ?? `${code}s` : product?.quantityUnitSingular ?? code;
}
export const quantityText = (quantity:number, product?:ProductUnits) => `${quantity.toLocaleString('en-IN')} ${unitLabel(product,quantity !== 1)}`;
export function quantitySummary(rows:Array<{quantity:number;product?:ProductUnits}>) {
  const totals = new Map<string,{quantity:number;product?:ProductUnits}>();
  for (const row of rows) {
    const code=row.product?.quantityUnit ?? 'unit';
    const prior=totals.get(code);
    totals.set(code,{quantity:(prior?.quantity ?? 0)+row.quantity,product:row.product});
  }
  return [...totals.values()].map(row=>quantityText(row.quantity,row.product)).join(' · ') || '0 units';
}
export function packContents(product?:ProductUnits) {
  if (product?.contentQuantity == null || !product.contentUnit) return '';
  const measurements:Record<string,string>={l:'L',mcg:'µg',ul:'µl',mg:'mg',g:'g',kg:'kg',ml:'ml',cm:'cm',m:'m'};
  const content = measurements[product.contentUnit] ?? unitLabel({quantityUnit:product.contentUnit},product.contentQuantity !== 1);
  return `${product.contentQuantity} ${content} per ${unitLabel(product)}`;
}
export type UnitForm = { quantityUnit:string; contentQuantity:string; contentUnit:string; productForm:string; packagingNote:string };
export const emptyUnitForm:UnitForm = {quantityUnit:'',contentQuantity:'',contentUnit:'',productForm:'',packagingNote:''};
export const unitsToForm = (product:ProductUnits):UnitForm => ({quantityUnit:product.quantityUnit ?? '',contentQuantity:product.contentQuantity == null ? '' : String(product.contentQuantity),contentUnit:product.contentUnit ?? '',productForm:product.productForm ?? '',packagingNote:product.packagingNote ?? ''});
export const unitFormPayload = (form:UnitForm) => ({...(form.quantityUnit ? {quantityUnit:form.quantityUnit} : {}),contentQuantity:form.contentQuantity ? Number(form.contentQuantity) : null,contentUnit:form.contentUnit || null,productForm:form.productForm || null,packagingNote:form.packagingNote || null});
export const validUnitForm = (form:UnitForm) => Boolean(form.quantityUnit) && ((!form.contentQuantity && !form.contentUnit) || (Number(form.contentQuantity)>0 && Boolean(form.contentUnit)));
