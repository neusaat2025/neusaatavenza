// The two rules in the generic module form that are easy to get subtly wrong
// and impossible to notice when they are.
//
// Both came out of making the stockist form ask for the map pin first. They are
// pure functions rather than logic inside `setState` precisely so they can be
// tested on the cases that matter — the failure mode in each is a record that
// saves cleanly and says something untrue.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/module_form_spec.dart';
import 'package:pharmarep_mobile/features/modules/module_form_sheet.dart';

void main() {
  group('a value resolved from the map', () {
    test('fills an empty field', () {
      expect(
        shouldReplaceWithResolved(current: '', wasMapWritten: false),
        isTrue,
      );
      expect(
        shouldReplaceWithResolved(current: '   ', wasMapWritten: false),
        isTrue,
        reason: 'whitespace is empty',
      );
    });

    test('replaces what the map itself put there', () {
      // The rule the old "fill only when blank" version got wrong. Moving the
      // pin used to leave the first pin's address under the second pin's
      // coordinates — a record that reads as correct and points at the wrong
      // place, which is worse than a blank address.
      expect(
        shouldReplaceWithResolved(current: '12 MG Road, Pune', wasMapWritten: true),
        isTrue,
      );
    });

    test('never overwrites what a person typed', () {
      // The reverse failure: a rep types "Shop 12, behind the bus stand",
      // nudges the marker, and loses it. Reverse-geocoding does not know about
      // shop numbers, so the typed value is the better one.
      expect(
        shouldReplaceWithResolved(current: 'Shop 12, behind the bus stand', wasMapWritten: false),
        isFalse,
      );
    });
  });

  group('grandfathering', () {
    final stockists = ModuleForms.forModule('stockists')!;

    /// A stockist as it might have been created before these rules existed.
    Map<String, dynamic> legacy() => {
          'id': 's1',
          'name': 'Metro Distributors',
          'address': '12 MG Road',
          'city': 'Pune',
          'territoryId': 'ter1',
          // Everything below was optional when this record was made.
          'contactName': null,
          'ownerName': '',
          'phone': null,
          'gstNo': null,
          'dlNo': null,
          'foodLicenseNo': null,
        };

    test('exempts the fields that were already empty on the record', () {
      // Otherwise a rep cannot correct the address of an old stockist without
      // first going and finding its FSSAI number — so the wrong address stays.
      final exempt = grandfatheredKeys(stockists, legacy(), isEdit: true);
      expect(exempt, containsAll(['contactName', 'ownerName', 'phone', 'gstNo', 'dlNo', 'foodLicenseNo']));
    });

    test('still holds the fields that do have a value', () {
      // You cannot remove a value that is there. A GST number already recorded
      // may be corrected but not blanked.
      final exempt = grandfatheredKeys(stockists, {...legacy(), 'gstNo': '27AXXXX1234A1ZX'}, isEdit: true);
      expect(exempt, isNot(contains('gstNo')));
      expect(exempt, isNot(contains('name')));
      expect(exempt, isNot(contains('address')));
    });

    test('exempts nothing on a create', () {
      // Nothing is grandfathered on a record that does not exist yet — which is
      // the whole point of tightening the rules.
      expect(grandfatheredKeys(stockists, null, isEdit: false), isEmpty);
      expect(grandfatheredKeys(stockists, legacy(), isEdit: false), isEmpty);
    });

    test('reads territory from the id, not the legacy name', () {
      // `territory` is the free-text name and `territoryId` is the reference the
      // picker actually sets. Judging the field by the name would exempt a
      // record that has a name but no reference — the exact rows the territory
      // master exists to fix.
      final noReference = grandfatheredKeys(
        stockists,
        {...legacy(), 'territoryId': null, 'territory': 'Pune West'},
        isEdit: true,
      );
      expect(noReference, contains('territory'));
    });
  });
}
