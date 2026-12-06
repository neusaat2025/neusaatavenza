import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/models/product_units.dart';

void main() {
  test('counted pack contents use plural labels',()=>expect(const ProductUnits(quantityUnit:'strip',contentQuantity:10,contentUnit:'tablet').contents,'10 tablets per strip'));
  test('offline round trip preserves unit definition and version', () {
    final units=ProductUnits.fromJson({'quantityUnit':'bottle','contentQuantity':'100.5','contentUnit':'ml','unitVersion':2});
    expect(units.quantity(3),'3 bottles');
    expect(units.contents,'100.5 ml per bottle');
    final restored=ProductUnits.fromJson(units.toJson());
    expect(restored.contents,units.contents);
    expect(restored.version,2);
  });
  test('old caches remain legacy units, never guessed from product names', () {
    final units=ProductUnits.fromJson({'name':'Syrup 100 ml','packSize':100});
    expect(units.setupNeeded,isTrue);
    expect(units.quantity(4),'4 units');
    expect(units.contents,isEmpty);
  });
  test('mixed summaries and custom labels preserve distinct units', () {
    expect(ProductUnits.summary([
      (quantity:20,units:const ProductUnits(quantityUnit:'bottle')),
      (quantity:30,units:const ProductUnits(quantityUnit:'strip')),
    ]),'20 bottles · 30 strips');
    expect(const ProductUnits(quantityUnit:'box').quantity(2),'2 boxes');
    expect(const ProductUnits(quantityUnit:'custom',quantityUnitSingular:'dose kit',quantityUnitPlural:'dose kits').quantity(2),'2 dose kits');
  });
}
