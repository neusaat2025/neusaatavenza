import { z } from 'zod';

export const COUNT_UNITS = ['unit','piece','pack','strip','blister','bottle','vial','ampoule','tube','sachet','pouch','packet','box','carton','case','jar','tin','can','bag','drum','kit','set','roll','tablet','capsule','bolus','suppository','pessary','patch','syringe','inhaler','cartridge'] as const;
export const CONTENT_UNITS = ['mcg','mg','g','kg','ul','ml','l','cm','m', ...COUNT_UNITS] as const;
export const PRODUCT_FORMS = ['tablet','capsule','bolus','syrup','tonic','solution','suspension','drops','injection','powder','granules','cream','ointment','gel','lotion','paste','spray','aerosol','emulsion','sachet formulation','suppository','pessary','patch','device','other'] as const;
const plurals: Record<string,string> = { box:'boxes', patch:'patches', bolus:'boluses', suppository:'suppositories', pessary:'pessaries' };
const aliases: Record<string,string> = { btl:'bottle', btls:'bottle', tab:'tablet', tabs:'tablet', cap:'capsule', caps:'capsule', amp:'ampoule', ampule:'ampoule', pcs:'piece', pc:'piece', pkt:'packet', ltr:'l', litre:'l', liter:'l', litres:'l', liters:'l', millilitre:'ml', milliliter:'ml', millilitres:'ml', milliliters:'ml', 'µl':'ul', 'μl':'ul', microlitre:'ul', 'µg':'mcg', 'μg':'mcg', microgram:'mcg', milligram:'mg', gram:'g', grams:'g', kilogram:'kg', kilograms:'kg', centimetre:'cm', metre:'m' };
export function unitPlural(code: string) { return plurals[code] ?? `${code}s`; }
export function catalogueUnit(code:string) {
  const measurements:Record<string,string>={mcg:'Microgram (µg)',mg:'Milligram (mg)',g:'Gram (g)',kg:'Kilogram (kg)',ul:'Microlitre (µl)',ml:'Millilitre (ml)',l:'Litre (L)',cm:'Centimetre (cm)',m:'Metre (m)'};
  return {code,singular:measurements[code] ?? code,plural:measurements[code] ?? unitPlural(code),aliases:Object.entries(aliases).filter(([,target])=>target===code).map(([alias])=>alias)};
}
export const UNIT_SELECT = { quantityUnit:true, quantityUnitSingular:true, quantityUnitPlural:true, contentQuantity:true, contentUnit:true, productForm:true, packagingNote:true, unitVersion:true } as const;
export function assertUnitVersion(input: { unitVersion?: number }, product: UnitMetadata) {
  if (input.unitVersion !== undefined && input.unitVersion !== (product.unitVersion ?? 0)) throw Object.assign(new Error('Product units changed. Refresh the product and review the quantity before retrying.'), { statusCode:409, code:'product_unit_version_conflict' });
}
export type CustomUnit = { kind: string; code: string; singular: string; plural: string };
export function canonicalUnit(value: string, content = false, custom: CustomUnit[] = []): string {
  const text = value.trim().toLowerCase().replace(/\s+/g, ' ');
  const canonical = aliases[text] ?? (text.endsWith('s') ? aliases[text.slice(0,-1)] : undefined) ?? COUNT_UNITS.find(unit => unitPlural(unit) === text) ?? text;
  const match = custom.find(unit => unit.kind === 'count' && [unit.code,unit.singular.toLowerCase(),unit.plural.toLowerCase()].includes(text));
  if (match) return match.code;
  if (!(content ? CONTENT_UNITS : COUNT_UNITS).includes(canonical as never)) throw Object.assign(new Error(`Unknown ${content ? 'content' : 'quantity'} unit: ${value}`), { statusCode:400 });
  return canonical;
}
export const unitInputFields = {
  quantityUnit: z.string().trim().min(1).max(60).optional(),
  contentQuantity: z.coerce.number().positive().max(9999999999).multipleOf(0.0001).nullable().optional(),
  contentUnit: z.string().trim().min(1).max(60).nullable().optional(),
  productForm: z.string().trim().max(60).nullable().optional(),
  packagingNote: z.string().trim().max(240).nullable().optional(),
  unitVersion: z.number().int().nonnegative().optional(),
};
export type UnitInput = z.infer<z.ZodObject<typeof unitInputFields>>;
export type UnitMetadata = { quantityUnit?: string | null; quantityUnitSingular?: string|null; quantityUnitPlural?: string|null; contentQuantity?: unknown; contentUnit?: string | null; productForm?: string | null; packagingNote?: string | null; unitVersion?: number };
export function unitMetadata(product: UnitMetadata) {
  return { quantityUnit: product.quantityUnit ?? null, quantityUnitSingular:product.quantityUnitSingular ?? product.quantityUnit ?? 'unit',quantityUnitPlural:product.quantityUnitPlural ?? unitPlural(product.quantityUnit ?? 'unit'), contentQuantity: product.contentQuantity == null ? null : Number(product.contentQuantity), contentUnit: product.contentUnit ?? null, productForm: product.productForm ?? null, packagingNote: product.packagingNote ?? null, unitVersion: product.unitVersion ?? 0, unitSetupNeeded: !product.quantityUnit };
}
export function normaliseUnitChange(input: UnitInput, existing?: UnitMetadata, custom: CustomUnit[] = []) {
  assertUnitVersion(input, existing ?? {});
  if (!Object.keys(unitInputFields).some(key => key !== 'unitVersion' && input[key as keyof UnitInput] !== undefined)) return {};
  if (input.unitVersion !== undefined && input.unitVersion !== (existing?.unitVersion ?? 0)) throw Object.assign(new Error('Product units changed. Refresh the product and try again.'), { statusCode:409, code:'product_unit_version_conflict' });
  const old = unitMetadata(existing ?? {});
  const quantityUnit = input.quantityUnit === undefined ? old.quantityUnit : canonicalUnit(input.quantityUnit, false, custom);
  const contentQuantity = input.contentQuantity === undefined ? old.contentQuantity : input.contentQuantity;
  const contentUnit = input.contentUnit === undefined ? old.contentUnit : input.contentUnit === null ? null : canonicalUnit(input.contentUnit, true, custom);
  if ((contentQuantity == null) !== (contentUnit == null)) throw Object.assign(new Error('Contents per unit and content unit must be supplied or cleared together.'), { statusCode:400 });
  if (contentQuantity != null && !quantityUnit) throw Object.assign(new Error('Select a quantity unit before entering pack contents.'), { statusCode:400 });
  const productForm = input.productForm === undefined ? old.productForm : input.productForm?.trim().toLowerCase() || null;
  if (productForm && !PRODUCT_FORMS.includes(productForm as never) && !custom.some(entry => entry.kind === 'form' && entry.code === productForm)) throw Object.assign(new Error('Select a recognised product form.'), { statusCode:400 });
  const packagingNote = input.packagingNote === undefined ? old.packagingNote : input.packagingNote?.trim() || null;
  const changed = quantityUnit !== old.quantityUnit || contentQuantity !== old.contentQuantity || contentUnit !== old.contentUnit || productForm !== old.productForm || packagingNote !== old.packagingNote;
  const entry = custom.find(unit=>unit.kind === 'count' && unit.code === quantityUnit);
  return { quantityUnit,quantityUnitSingular:entry?.singular ?? quantityUnit,quantityUnitPlural:quantityUnit ? entry?.plural ?? unitPlural(quantityUnit) : null, contentQuantity, contentUnit, productForm, packagingNote, unitVersion: old.unitVersion + (changed ? 1 : 0) };
}
export function quantityText(quantity: number, product?: UnitMetadata) {
  const unit = product?.quantityUnit ?? 'unit';
  return `${quantity} ${quantity === 1 ? product?.quantityUnitSingular ?? unit : product?.quantityUnitPlural ?? unitPlural(unit)}`;
}
/** Store this on the document; never substitute a later Product definition for missing history. */
export function unitSnapshot(product?: UnitMetadata) {
  return { ...unitMetadata(product ?? {}), snapshotVersion:1 };
}
export function packContents(product?: UnitMetadata) {
  if (product?.contentQuantity == null || !product.contentUnit) return '';
  const count = Number(product.contentQuantity);
  const label = ({l:'L',mcg:'µg',ul:'µl',mg:'mg',g:'g',kg:'kg',ml:'ml',cm:'cm',m:'m'} as Record<string,string>)[product.contentUnit]
    ?? (count !== 1 ? unitPlural(product.contentUnit) : product.contentUnit);
  return `${count} ${label} per ${product.quantityUnitSingular ?? product.quantityUnit ?? 'unit'}`;
}
export function quantityBreakdown(lines: Array<{ quantity: number; product?: UnitMetadata }>) {
  const totals = new Map<string,{quantity:number; product?:UnitMetadata}>();
  for (const line of lines) {
    const unit = line.product?.quantityUnit ?? 'unit';
    totals.set(unit,{quantity:(totals.get(unit)?.quantity ?? 0)+line.quantity,product:line.product});
  }
  return [...totals].map(([quantityUnit,{quantity,product}]) => ({ quantityUnit,quantity,label:quantityText(quantity,product) }));
}

/** Keep legacy evidence and differently configured presentations separate. */
export function productPresentationKey(productId: string, value: unknown) {
  const units = unitMetadata(value && typeof value === 'object' && !Array.isArray(value) ? value as UnitMetadata : {});
  return JSON.stringify([productId, units.quantityUnit, units.contentQuantity, units.contentUnit]);
}
