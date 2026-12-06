/// A quantity is always a whole transaction unit. Pack contents never convert it.
class ProductUnits {
  static String summary(Iterable<({int quantity,ProductUnits units})> rows) {
    final sums=<String,({int quantity,ProductUnits units})>{};
    for (final row in rows) {
      final key=row.units.quantityUnit ?? 'unit';
      sums[key]=(quantity:(sums[key]?.quantity ?? 0)+row.quantity,units:row.units);
    }
    return sums.values.map((row)=>row.units.quantity(row.quantity)).join(' · ');
  }
  const ProductUnits({this.quantityUnit, this.contentQuantity, this.contentUnit,
    this.productForm, this.packagingNote, this.quantityUnitSingular, this.quantityUnitPlural, this.version = 0});
  final String? quantityUnitSingular;
  final String? quantityUnitPlural;
  final String? quantityUnit;
  final double? contentQuantity;
  final String? contentUnit;
  final String? productForm;
  final String? packagingNote;
  final int version;
  bool get setupNeeded => quantityUnit == null || quantityUnit!.isEmpty;
  String get singular => quantityUnitSingular ?? (setupNeeded ? 'unit' : quantityUnit!);
  String get plural => quantityUnitPlural ?? const {'box':'boxes','patch':'patches','bolus':'boluses',
    'suppository':'suppositories','pessary':'pessaries'}[singular] ?? '${singular}s';
  String quantity(num count) => '$count ${count == 1 ? singular : plural}';
  String get contents => contentQuantity == null || contentUnit == null ? ''
    : '${contentQuantity! % 1 == 0 ? contentQuantity!.toInt() : contentQuantity} $_contentLabel per $singular';
  String get _contentLabel => const {'l':'L','mcg':'µg','ul':'µl','mg':'mg','g':'g','kg':'kg','ml':'ml','cm':'cm','m':'m'}[contentUnit]
    ?? (contentQuantity == 1 ? contentUnit! : ProductUnits(quantityUnit:contentUnit).plural);
  factory ProductUnits.fromJson(Map<String,dynamic> json) => ProductUnits(
    quantityUnit:json['quantityUnit']?.toString(),
    quantityUnitSingular:json['quantityUnitSingular']?.toString(),quantityUnitPlural:json['quantityUnitPlural']?.toString(),
    contentQuantity:double.tryParse('${json['contentQuantity']}'),
    contentUnit:json['contentUnit']?.toString(),productForm:json['productForm']?.toString(),
    packagingNote:json['packagingNote']?.toString(),version:(json['unitVersion'] as num?)?.toInt() ?? 0);
  Map<String,dynamic> toJson() => {
    if (!setupNeeded) 'quantityUnit':quantityUnit,
    if (quantityUnitSingular != null) 'quantityUnitSingular':quantityUnitSingular,
    if (quantityUnitPlural != null) 'quantityUnitPlural':quantityUnitPlural,
    'contentQuantity':contentQuantity,'contentUnit':contentUnit,'productForm':productForm,
    'packagingNote':packagingNote,'unitVersion':version,
  };
}
