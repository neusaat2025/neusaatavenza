// The 17 modules behind OperationalModuleScreen were read-only — search, list,
// detail sheet, nothing else — while twelve of them have full CRUD on web.
// These pin the field specs that now drive create/edit against the API's own
// Zod schemas, so a spec drifting from the API shows up here rather than as a
// 400 in a rep's hand.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/module_form_spec.dart';

void main() {
  ModuleField fieldOf(ModuleFormSpec spec, String key) =>
      spec.fields.firstWhere((f) => f.key == key);

  group('stockists', () {
    final spec = ModuleForms.forModule('stockists')!;

    test('posts to the collection endpoint', () {
      expect(spec.endpoint, '/stockists');
    });

    test('marks exactly the fields the API requires', () {
      // Was {name, address, city} — everything else optional, which let a
      // stockist be created with no phone number, no GST number and no licence:
      // a record that looks complete in the list and cannot be ordered against.
      // CreateStockist requires all of these now.
      final required = spec.fields.where((f) => f.required).map((f) => f.key).toSet();
      expect(required, {
        'name', 'address', 'city',
        'contactName', 'ownerName', 'phone',
        'gstNo', 'dlNo', 'foodLicenseNo',
      });
    });

    test('mirrors the API min-length where there is one', () {
      // z.string().trim().min(2) on each of these; the rest are min(1) by
      // virtue of being required at all.
      for (final key in ['name', 'address', 'city', 'contactName', 'ownerName']) {
        expect(fieldOf(spec, key).minLength, 2, reason: '$key is z.string().min(2)');
      }
    });

    test('email stays optional, and is checked when given', () {
      // Deliberately not required: plenty of stockists have no email, and a
      // required one is a field people fill with na@na.com.
      final email = fieldOf(spec, 'email');
      expect(email.required, isFalse);
      expect(email.validator, isNotNull);
      expect(email.validator!('agency'), isNotNull);
      expect(email.validator!('agency@example.com'), isNull);
      expect(email.validator!(''), isNull, reason: 'blank is missing, not malformed');
    });

    test('every statutory number is format-checked, not merely present', () {
      // Required alone would accept "n/a". These are the numbers an invoice and
      // a schedule-drug audit are raised against.
      for (final (key, good, bad) in [
        ('gstNo', '27AXXXX1234A1ZX', '27AXXXX1234A1Z'),
        ('dlNo', 'MH/R/2024/001234', 'MH/X/2024/001234'),
        ('foodLicenseNo', '10012345678901', '1001234567890'),
      ]) {
        final field = fieldOf(spec, key);
        expect(field.validator, isNotNull, reason: key);
        expect(field.validator!(good), isNull, reason: '$key should accept $good');
        expect(field.validator!(bad), isNotNull, reason: '$key should reject $bad');
      }
    });

    test('phone is ten digits, and is sent the way the column stores them', () {
      // The API normalises `+91 9876543210` to ten digits. Sending the raw
      // string means what comes back differs from what was typed, with nothing
      // on screen to explain why.
      final phone = fieldOf(spec, 'phone');
      expect(phone.required, isTrue);
      expect(phone.validator!('+91 98765 43210'), isNull);
      expect(phone.validator!('98765'), isNotNull);
      expect(phone.normalise, isNotNull);
      expect(phone.normalise!('+91-98765-43210'), '9876543210');
      // The alternate number takes the same shape, and may be left out.
      final phone2 = fieldOf(spec, 'phone2');
      expect(phone2.required, isFalse);
      expect(phone2.normalise, isNotNull);
      expect(phone2.validator!(''), isNull);
    });

    test('the pin is required, and asked for first', () {
      // A stockist with no coordinates never appears in /tour-plan/nearby,
      // which needs both. The map used to be the last field and optional.
      expect(spec.hasLocation, isTrue);
      expect(spec.locationRequired, isTrue);
    });

    test('address and city follow the pin, which fills them in', () {
      final main = spec.fields.where((f) => f.section == null).map((f) => f.key).toList();
      expect(main.indexOf('address'), lessThan(main.indexOf('name')),
          reason: 'the pin fills address; checking it is the next step, not the last');
      expect(main.indexOf('city'), lessThan(main.indexOf('name')));
    });

    test('covers the commercial and statutory fields web has', () {
      final keys = spec.fields.map((f) => f.key).toSet();
      expect(keys, containsAll(['gstNo', 'dlNo', 'foodLicenseNo', 'creditLimit', 'creditDays']));
    });

    test('credit days can only ever be a whole number, credit limit is free', () {
      // creditDays is z.coerce.number().int() — sending 30.5 would 400. It was
      // an integer text field; it is now the same fixed Select web offers,
      // which rules out a fractional entry outright rather than relying on the
      // keyboard. Every option must still parse as an int.
      final creditDays = fieldOf(spec, 'creditDays');
      expect(creditDays.kind, ModuleFieldKind.choice);
      for (final (value, _) in creditDays.choices) {
        expect(int.tryParse(value), isNotNull, reason: '"$value" must coerce to an int');
      }
      expect(fieldOf(spec, 'creditLimit').kind, ModuleFieldKind.number);
    });
  });

  group('farms', () {
    final spec = ModuleForms.forModule('farms')!;

    test('tier defaults to B, matching the API', () {
      final tier = fieldOf(spec, 'tier');
      expect(tier.kind, ModuleFieldKind.choice);
      expect(tier.defaultValue, 'B');
      expect(tier.choices.map((c) => c.$1).toList(), ['A', 'B', 'C']);
    });

    test('uses drugLicenseNo, not the stockist spelling', () {
      // farms.ts says drugLicenseNo; stockists.ts says dlNo. Getting this wrong
      // silently drops the value server-side.
      final keys = spec.fields.map((f) => f.key).toSet();
      expect(keys, contains('drugLicenseNo'));
      expect(keys, isNot(contains('dlNo')));
    });
  });

  group('notices', () {
    // AppModules maps /notices to the `dashboard` module id, but the endpoint
    // is /announcements — an easy pair to get backwards.
    final spec = ModuleForms.forModule('dashboard')!;

    test('module id and endpoint differ as expected', () {
      expect(spec.endpoint, '/announcements');
      expect(spec.singular, 'notice');
    });

    test('audience choices match the API enum', () {
      expect(fieldOf(spec, 'audience').choices.map((c) => c.$1).toList(),
          ['all', 'managers', 'mrs']);
    });

    test('booleans carry the API defaults', () {
      expect(fieldOf(spec, 'pinned').defaultValue, false);
      expect(fieldOf(spec, 'isPublished').defaultValue, true);
    });
  });

  test('modules needing a relation picker have no generic spec', () {
    // A generic text form would build invalid payloads for these — worse than
    // staying read-only. They are recorded so the gap stays visible.
    for (final moduleId in modulesNeedingBespokeForms.keys) {
      expect(ModuleForms.forModule(moduleId), isNull, reason: moduleId);
      expect(ModuleForms.bespokeReason(moduleId), isNotEmpty);
    }
  });

  test('every spec has a required field, so blank saves cannot be sent', () {
    for (final moduleId in ['stockists', 'farms', 'dashboard']) {
      final spec = ModuleForms.forModule(moduleId)!;
      expect(spec.fields.any((f) => f.required), isTrue, reason: moduleId);
    }
  });
}
