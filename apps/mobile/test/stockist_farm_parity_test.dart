// Stockists and Farms are driven by the generic module form/presentation
// specs rather than bespoke screens, so parity with web is a property of those
// specs. These tests pin the differences that were actually found against
// apps/web/app/(app)/stockists/page.tsx, apps/web/app/(app)/farms/page.tsx and
// the Zod schemas in apps/api/src/routes/{stockists,farms}.ts.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/navigation/module_form_spec.dart';
import 'package:pharmarep_mobile/core/navigation/module_presentation.dart';
import 'package:pharmarep_mobile/features/modules/operational_module_screen.dart';
import 'package:pharmarep_mobile/shared/format_validators.dart';

void main() {
  final stockists = ModuleForms.forModule('stockists')!;
  final farms = ModuleForms.forModule('farms')!;

  Set<String> keysOf(ModuleFormSpec spec) => spec.fields.map((f) => f.key).toSet();
  ModuleField fieldOf(ModuleFormSpec spec, String key) =>
      spec.fields.firstWhere((f) => f.key == key);

  group('stockist form', () {
    test('writes the contact into the field web actually reads', () {
      // Web labels the input "Contact person" but stores it as `contactName`,
      // and both its table column and detail drawer read `contactName`. Mobile
      // sent `contactPerson`, so a contact entered on mobile was invisible on
      // web — the whole reason this key is pinned.
      expect(keysOf(stockists), contains('contactName'));
      expect(keysOf(stockists), isNot(contains('contactPerson')));
      expect(fieldOf(stockists, 'contactName').label, 'Contact person');
    });

    test('covers every field the web form submits', () {
      // From the payload built in StockistFormModal's mutationFn.
      expect(
        keysOf(stockists),
        containsAll(<String>[
          'name', 'ownerName', 'contactName', 'phone', 'phone2', 'email',
          'gstNo', 'dlNo', 'foodLicenseNo', 'address', 'city', 'territory',
          'creditLimit', 'creditDays',
        ]),
      );
    });

    test('offers a map pin, since web sends latitude/longitude', () {
      // latitude/longitude are not ModuleFields — they come from the picker —
      // so the spec flag is what proves the form can produce them.
      expect(stockists.hasLocation, isTrue);
    });

    test('validates DL and GST exactly as web does', () {
      expect(fieldOf(stockists, 'dlNo').validator, isNotNull);
      expect(fieldOf(stockists, 'gstNo').validator, isNotNull);
      expect(fieldOf(stockists, 'dlNo').validator!('MH/R/2024/001234'), isNull);
      expect(fieldOf(stockists, 'dlNo').validator!('MH-R-2024-001234'), isNotNull);
      expect(fieldOf(stockists, 'gstNo').validator!('27AAPFU0939F1ZV'), isNull);
      expect(fieldOf(stockists, 'gstNo').validator!('27AAPFU0939F1Z'), isNotNull);
    });

    test('upper-cases both licence numbers, as web now does', () {
      // Web upper-cased GST on change and left the drug licence as typed, so a
      // licence entered in lower case validated (the check is
      // case-insensitive) and was then stored in a different case from every
      // other row. Both inputs upper-case now, on both platforms.
      expect(fieldOf(stockists, 'gstNo').uppercase, isTrue);
      expect(fieldOf(stockists, 'dlNo').uppercase, isTrue);
    });

    test('credit days are the fixed set web offers, not free entry', () {
      final creditDays = fieldOf(stockists, 'creditDays');
      expect(creditDays.kind, ModuleFieldKind.choice);
      expect(
        creditDays.choices.map((c) => c.$1),
        ['0', '7', '15', '30', '45', '60', '90'],
      );
      expect(creditDays.defaultValue, '30', reason: 'web defaults to 30 days');
    });

    test('territory is picked from the real list rather than typed', () {
      expect(fieldOf(stockists, 'territory').kind, ModuleFieldKind.territory);
    });

    test('required fields mirror the API schema', () {
      // Since 1.3.22 CreateStockist requires only the name; the headquarter is
      // enforced by the route. Everything else is optional, and the min(2)
      // fields still carry their length for when they are given.
      for (final key in ['territory', 'name']) {
        expect(fieldOf(stockists, key).required, isTrue, reason: '$key is required');
      }
      for (final key in ['address', 'city', 'contactName', 'ownerName']) {
        expect(fieldOf(stockists, key).required, isFalse, reason: '$key is optional');
        expect(fieldOf(stockists, key).minLength, 2, reason: '$key is min(2)');
      }
      // Phone and the statutory numbers are optional, but their validators
      // still decide the shape when a value is given.
      for (final key in ['phone', 'gstNo', 'dlNo', 'foodLicenseNo']) {
        expect(fieldOf(stockists, key).required, isFalse, reason: '$key is optional');
        expect(fieldOf(stockists, key).validator, isNotNull, reason: '$key is format-checked');
      }
      // Email stays optional on both platforms — see the note in
      // client-validation.ts. So does the alternate number.
      expect(fieldOf(stockists, 'email').required, isFalse);
      expect(fieldOf(stockists, 'phone2').required, isFalse);
    });

    test('delete is offered, and warns the way web warns', () {
      // DELETE /stockists/:id exists (admin-only); the screen additionally
      // gates on `stockists: full`.
      expect(stockists.canDelete, isTrue);
      expect(stockists.deleteWarning, contains('cannot be undone'));
    });
  });

  group('farm form', () {
    test('covers every field the web form submits', () {
      expect(
        keysOf(farms),
        containsAll(<String>[
          'name', 'ownerName', 'contactPerson', 'phone', 'phone2', 'email',
          'address', 'city', 'territory', 'gstNo', 'drugLicenseNo',
          'foodLicenseNo', 'tier',
        ]),
      );
    });

    test('uses contactPerson — the key the farm API and web both use', () {
      // Unlike the stockist endpoint, the farm endpoint really does store
      // `contactPerson`, so the two modules legitimately differ here.
      expect(keysOf(farms), contains('contactPerson'));
      expect(keysOf(farms), isNot(contains('contactName')));
    });

    test('tier is an A/B/C choice defaulting to B, as the API does', () {
      final tier = fieldOf(farms, 'tier');
      expect(tier.kind, ModuleFieldKind.choice);
      expect(tier.choices.map((c) => c.$1), ['A', 'B', 'C']);
      expect(tier.defaultValue, 'B', reason: 'CreateFarm defaults tier to B');
    });

    test('offers delete, now that the farm API has a soft-delete route', () {
      // `DELETE /farms/:id` did not exist, so a farm that closed stayed in
      // every visit picker and tour-plan stop list with no way to retire it.
      // It is admin-only and soft — visits reference the row — matching
      // `DELETE /chemists/:id`.
      expect(farms.canDelete, isTrue);
      expect(farms.deleteWarning, isNotNull,
          reason: 'a soft delete must say what it does and does not remove');
    });

    test('offers a map picker, as the chemist and stockist forms do', () {
      // Until this was set, the farm form had no location field at all, so
      // `latitude`/`longitude` were null on every farm ever created — and
      // `/tour-plan/nearby` filters on a bounding box over both, so farms
      // could never appear in location-based planning.
      expect(farms.hasLocation, isTrue);
    });

    test('requires the pin, and asks for it first', () {
      // Optional was not enough: the field sat at the bottom of the form and
      // was routinely scrolled past, which is the same outcome as not having it.
      expect(farms.locationRequired, isTrue);
    });

    test('required fields mirror CreateFarm', () {
      // Since 1.3.22 CreateFarm requires only the name, plus the headquarter
      // the route enforces.
      final required = farms.fields.where((f) => f.required).map((f) => f.key).toSet();
      expect(required, {'territory', 'name'});
      expect(fieldOf(farms, 'email').required, isFalse);
      expect(fieldOf(farms, 'phone2').required, isFalse);
    });

    test('validates its statutory numbers, which it used not to at all', () {
      // These carried no validator on the reasoning that web's farm form did
      // not validate them either, and rejecting on mobile what web accepted
      // would strand records. Web validates them now — the gap was closed on
      // that side rather than copied onto this one.
      for (final (key, good, bad) in [
        ('gstNo', '27AXXXX1234A1ZX', '27AXXXX1234A1Z'),
        ('drugLicenseNo', 'MH/R/2024/001234', 'MH/X/2024/001234'),
        ('foodLicenseNo', '10012345678901', '1001234567890'),
      ]) {
        final field = fieldOf(farms, key);
        expect(field.validator, isNotNull, reason: key);
        expect(field.validator!(good), isNull, reason: '$key should accept $good');
        expect(field.validator!(bad), isNotNull, reason: '$key should reject $bad');
      }
    });

    test('sends a phone number the way the column stores it', () {
      final phone = fieldOf(farms, 'phone');
      expect(phone.validator!('+91 98765 43210'), isNull);
      expect(phone.validator!('98765'), isNotNull);
      expect(phone.normalise!('+91-98765-43210'), '9876543210');
    });

    test('address and city follow the pin, which fills them in', () {
      final main = farms.fields.where((f) => f.section == null).map((f) => f.key).toList();
      expect(main.indexOf('address'), lessThan(main.indexOf('name')));
      expect(main.indexOf('city'), lessThan(main.indexOf('name')));
    });
  });

  group('detail presentation', () {
    test('stockist detail leads with the keys the record actually has', () {
      final spec = ModulePresentationSpec.forModule(AppModules.byPath('/stockists')!);
      expect(spec.detailKeys, contains('contactName'));
      expect(spec.detailKeys, isNot(contains('contactPerson')),
          reason: 'the stockist endpoint returns contactName');
      expect(spec.detailKeys, containsAll(['dlNo', 'gstNo']));
      expect(spec.detailKeys, isNot(contains('status')),
          reason: 'the endpoint returns isActive, never status');
    });

    test('the credit figures are presented together, not as two loose fields', () {
      // These used to sit in `detailKeys` and render as unrelated cells in the
      // field grid — "Credit Limit 50000.0" in one, "Outstanding Balance
      // 41000.0" several rows away in another. The question a rep opens a
      // stockist to answer is whether there is room for another order, and that
      // is the gap between them. CreditStandingPanel shows the pair with the
      // headroom, so they are deliberately absent here.
      final spec = ModulePresentationSpec.forModule(AppModules.byPath('/stockists')!);
      expect(spec.detailKeys, isNot(contains('creditLimit')));
      expect(spec.detailKeys, isNot(contains('outstandingBalance')));
      expect(CreditStandingPanel.appliesTo({'creditLimit': 50000}), isTrue,
          reason: 'a stockist with a limit must still get the panel');
    });

    test('farm detail drops the field that never existed and badges the tier', () {
      final spec = ModulePresentationSpec.forModule(AppModules.byPath('/farms')!);
      expect(spec.detailKeys, isNot(contains('animalCount')),
          reason: 'no such field on the farm endpoint');
      expect(spec.statusKey, 'tier', reason: 'web badges each farm with its tier');
      expect(spec.status({'tier': 'A'}), 'A');
      // Badged in the header, so repeating it as a field said the same thing
      // twice on one screen.
      expect(spec.detailKeys, isNot(contains('tier')));
    });
  });

  group('shared field validators', () {
    test('accept the formats web accepts, case-insensitively', () {
      expect(drugLicenceError('mh/r/2024/001234'), isNull);
      expect(gstinError('27aapfu0939f1zv'), isNull);
      expect(foodLicenceError('10012345678901'), isNull);
    });

    test('pass on empty, because a blank is missing rather than malformed', () {
      // These fields are required on a stockist now, but requiredness is the
      // form's question and it has its own message. A format error on a field
      // nobody has typed into yet is noise — and the same validators are
      // reused where the field genuinely is optional.
      expect(drugLicenceError(''), isNull);
      expect(gstinError('   '), isNull);
      expect(foodLicenceError(''), isNull);
      expect(phoneError(''), isNull);
      expect(emailError('  '), isNull);
    });

    test('reduce a phone number to what the column stores', () {
      // Four spellings of one number. Stored verbatim they are four different
      // strings, and a duplicate check across them finds nothing.
      for (final typed in ['9876543210', '+91 9876543210', '+91-98765-43210', '09876543210']) {
        expect(normalisePhone(typed), '9876543210', reason: typed);
        expect(phoneError(typed), isNull, reason: typed);
      }
      // A real ten-digit number that starts with 91 is not a country code with
      // eight digits behind it.
      expect(normalisePhone('9198765432'), '9198765432');
      expect(phoneError('98765'), isNotNull);
    });

    test('accept an FSSAI number typed as it is printed, in groups', () {
      expect(foodLicenceError('100 1234 5678 901'), isNull);
      expect(foodLicenceError('1001234567890'), isNotNull, reason: 'thirteen digits');
    });

    test('catch the email typos a person actually makes', () {
      for (final bad in ['agency', 'agency@', '@example.com']) {
        expect(emailError(bad), isNotNull, reason: bad);
      }
      expect(emailError('agency@example.com'), isNull);
    });
  });
}
