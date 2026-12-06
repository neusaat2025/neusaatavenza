// Schemes were read-only on mobile, behind the generic module screen, on the
// grounds that `conditions`/`benefits` are free-form JSON. They are free-form
// on the wire but not in practice: web drives the shape from the scheme type
// (its TYPE_FIELDS map), and the secondary-order engine reads only a fixed set
// of keys. These tests pin that contract, the derived status, and the summary
// wording against apps/web/app/(app)/schemes/page.tsx and
// apps/api/src/routes/{schemes,secondary-orders}.ts.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/schemes_api.dart';

void main() {
  Map<String, dynamic> apiScheme({
    String type = 'flat_discount',
    String appliesTo = 'secondary',
    String applicableTo = 'all',
    bool isActive = true,
    String start = '2026-01-01T00:00:00.000Z',
    String end = '2099-12-31T00:00:00.000Z',
    Map<String, dynamic> conditions = const {'minValue': 500},
    Map<String, dynamic> benefits = const {'discountPct': 8},
    int usageCount = 0,
  }) =>
      {
        'id': 'sch1',
        'name': 'Cardio 10+1',
        'type': type,
        'principalId': 'pr1',
        'principalName': 'Acme Pharma',
        'appliesTo': appliesTo,
        'applicableTo': applicableTo,
        'startDate': start,
        'endDate': end,
        'isActive': isActive,
        'conditions': conditions,
        'benefits': benefits,
        'products': [
          {'id': 'p1', 'name': 'Amoxil 500'},
        ],
        'usageCount': usageCount,
        'createdAt': '2026-01-01T00:00:00.000Z',
        'updatedAt': '2026-01-01T00:00:00.000Z',
      };

  group('parsing', () {
    test('maps every enum off its wire value, not the Dart name', () {
      final scheme = Scheme.fromJson(apiScheme(
        type: 'quantity_break',
        appliesTo: 'both',
        applicableTo: 'chemist_tier_a',
      ));
      expect(scheme.type, SchemeType.quantityBreak);
      expect(scheme.type.wire, 'quantity_break');
      expect(scheme.scope, SchemeScope.both);
      expect(scheme.audience, SchemeAudience.tierA);
    });

    test('falls back rather than throwing on an unknown value', () {
      // A scheme created by a newer server must not crash the list.
      final scheme = Scheme.fromJson(apiScheme(type: 'mystery', appliesTo: 'nope'));
      expect(scheme.type, SchemeType.flatDiscount);
      expect(scheme.scope, SchemeScope.secondary);
    });

    test('reads numeric conditions and benefits, including string-encoded ones', () {
      // The bulk-upload path can store numbers as strings.
      final scheme = Scheme.fromJson(apiScheme(
        conditions: {'minQty': '10'},
        benefits: {'discountPct': 7.5, 'note': 'ignore me'},
      ));
      expect(scheme.condition(SchemeField.minQty), 10);
      expect(scheme.benefit(SchemeField.discountPct), 7.5);
      expect(scheme.benefits.containsKey('note'), isFalse,
          reason: 'non-numeric values are not part of the contract');
    });

    test('carries products and usage count', () {
      final scheme = Scheme.fromJson(apiScheme(usageCount: 4));
      expect(scheme.products.single.name, 'Amoxil 500');
      expect(scheme.usageCount, 4);
    });

    test('reads the server-ranked monetary and per-line preview', () {
      final json = apiScheme();
      json['recommended'] = true;
      json['preview'] = {
        'payableSavings': 448,
        'freeGoodsValue': 0,
        'totalBenefit': 448,
        'lines': [
          {'productId': 'p1', 'schemeDiscount': 10, 'freeQty': 0, 'payableSavings': 448, 'freeGoodsValue': 0},
        ],
      };
      final scheme = Scheme.fromJson(json);
      expect(scheme.recommended, isTrue);
      expect(scheme.payableSavings, 448);
      expect(scheme.linePreviews.single.schemeDiscount, 10);
    });
  });

  group('derived status', () {
    test('a past end date is expired even when the flag says active', () {
      // /schemes/applicable filters on the date window too, so showing this as
      // "Active" would misrepresent what an order will actually apply.
      final scheme = Scheme.fromJson(
          apiScheme(isActive: true, end: '2020-01-01T00:00:00.000Z'));
      expect(scheme.isExpired, isTrue);
      expect(scheme.status, SchemeStatus.expired);
    });

    test('in-window but switched off is inactive', () {
      expect(Scheme.fromJson(apiScheme(isActive: false)).status, SchemeStatus.inactive);
    });

    test('in-window and switched on is active', () {
      expect(Scheme.fromJson(apiScheme()).status, SchemeStatus.active);
    });

    test('expiry warning only applies to a live scheme', () {
      expect(Scheme.fromJson(apiScheme()).isExpiringThisMonth, isFalse,
          reason: 'ends in 2099');
      expect(
        Scheme.fromJson(apiScheme(isActive: false, end: '2099-12-31T00:00:00.000Z'))
            .isExpiringThisMonth,
        isFalse,
        reason: 'an inactive scheme is not about to lapse',
      );
    });
  });

  group('type-driven fields', () {
    test('each type exposes exactly the fields web offers', () {
      SchemeTypeFields f(SchemeType t) => SchemeTypeFields.forType(t);

      expect(f(SchemeType.flatDiscount).conditions, [SchemeField.minQty, SchemeField.minValue]);
      expect(f(SchemeType.flatDiscount).benefits, [SchemeField.discountPct]);
      expect(f(SchemeType.quantityBreak).conditions, [SchemeField.minQty]);
      expect(f(SchemeType.quantityBreak).benefits, [SchemeField.discountPct, SchemeField.freeQty]);
      expect(f(SchemeType.freeGoods).conditions, [SchemeField.minQty]);
      expect(f(SchemeType.freeGoods).benefits, [SchemeField.freeQty]);
      expect(f(SchemeType.valueSlab).conditions, [SchemeField.minValue]);
      expect(f(SchemeType.valueSlab).benefits, [SchemeField.discountPct, SchemeField.bonusValue]);
      expect(f(SchemeType.combo).conditions, [SchemeField.minQty, SchemeField.minValue]);
      expect(f(SchemeType.combo).benefits, [SchemeField.discountPct, SchemeField.bonusValue]);
    });

    test('marks the benefit each type cannot work without', () {
      expect(SchemeTypeFields.forType(SchemeType.flatDiscount).requiredBenefits,
          [SchemeField.discountPct]);
      expect(SchemeTypeFields.forType(SchemeType.freeGoods).requiredBenefits,
          [SchemeField.freeQty]);
      // The others accept either of their two benefits, so neither is required.
      expect(SchemeTypeFields.forType(SchemeType.quantityBreak).requiredBenefits, isEmpty);
    });

    test('every field key is one the order engine actually reads', () {
      // secondary-orders.ts applies only minValue/minQty and discountPct/freeQty;
      // bonusValue is recorded for reporting. Anything outside this set would be
      // stored and then silently ignored.
      const known = {'minQty', 'minValue', 'discountPct', 'freeQty', 'bonusValue'};
      for (final field in SchemeField.values) {
        expect(known, contains(field.key));
      }
    });

    test('a type never exposes another type\'s fields', () {
      // Switching type in the form must not smuggle a stale value through.
      final freeGoods = SchemeTypeFields.forType(SchemeType.freeGoods);
      expect(freeGoods.benefits, isNot(contains(SchemeField.discountPct)));
      expect(freeGoods.conditions, isNot(contains(SchemeField.minValue)));
    });
  });

  group('summary wording', () {
    String summaryFor(SchemeType type, Map<String, dynamic> c, Map<String, dynamic> b) =>
        Scheme.fromJson(apiScheme(type: type.wire, conditions: c, benefits: b)).summary;

    test('flat discount reads as condition then benefit', () {
      expect(
        summaryFor(SchemeType.flatDiscount, {'minValue': 500}, {'discountPct': 8}),
        '≥₹500 → 8% off',
      );
    });

    test('free goods reads as "get"', () {
      expect(
        summaryFor(SchemeType.freeGoods, {'minQty': 10}, {'freeQty': 1}),
        '≥10 units, get 1 free',
      );
    });

    test('quantity break prefers the discount over free units', () {
      expect(
        summaryFor(SchemeType.quantityBreak, {'minQty': 12}, {'discountPct': 5, 'freeQty': 2}),
        '≥12 units → 5% off',
      );
    });

    test('value slab falls back to the bonus when there is no discount', () {
      expect(
        summaryFor(SchemeType.valueSlab, {'minValue': 10000}, {'bonusValue': 750}),
        '≥₹10000 → ₹750 bonus',
      );
    });

    test('an empty scheme still reads as something', () {
      expect(summaryFor(SchemeType.flatDiscount, {}, {}), 'Flat discount');
      expect(summaryFor(SchemeType.valueSlab, {}, {}), 'Value slab');
      // Combo leads with a fixed phrase rather than a condition, so its
      // "Combo offer" fallback is unreachable on web too — the literal
      // "Combo purchase" is always present. Matching that exactly.
      expect(summaryFor(SchemeType.combo, {}, {}), 'Combo purchase');
    });

    test('whole numbers are not shown with a trailing .0', () {
      expect(summaryFor(SchemeType.flatDiscount, {'minValue': 500.0}, {'discountPct': 8.0}),
          '≥₹500 → 8% off');
    });
  });
}
