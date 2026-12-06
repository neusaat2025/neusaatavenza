import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/clients/client_fields.dart';

/// A doctor row as the API sends it: every column, most of them null.
Map<String, dynamic> doctorRow({
  String name = 'Dr A Kumar',
  String? phone = '9876543210',
  String? landmark,
  String city = 'Coimbatore',
}) =>
    {
      'masterVersion': 3,
      'id': 'ckq1234567890',
      'tenantId': 'tenant_1',
      'code': 'MGDT000001',
      'salutation': 'dr',
      'firstName': 'A',
      'lastName': 'Kumar',
      'name': name,
      'specialty': 'Cardiology',
      'qualification': null,
      'gender': null,
      'hospital': null,
      'email': null,
      'phone': phone,
      'address': null,
      'street1': null,
      'street2': null,
      'landmark': landmark,
      'taluk': null,
      'city': city,
      'district': null,
      'state': null,
      'pincode': null,
      'headquarter': null,
      'territory': 'CBE-01',
      'territoryId': 'terr_1',
      'division': 'human',
      'doctorType': 'prescriber',
      'category': null,
      'expectedBusiness': null,
      'tier': 'B',
      'latitude': 11.0168,
      'longitude': 76.9558,
      'dateOfBirth': null,
      'anniversary': null,
      'createdAt': '2024-04-01T00:00:00.000Z',
    };

List<String> keysOf(List<ClientFieldGroup> groups) =>
    [for (final g in groups) ...g.fields.map((f) => f.key)];

ClientField fieldFor(List<ClientFieldGroup> groups, String key) =>
    groups.expand((g) => g.fields).firstWhere((f) => f.key == key);

void main() {
  group('groupClientFields', () {
    test('drops machine columns the reviewer cannot act on', () {
      final groups = groupClientFields(
        proposed: doctorRow(),
        current: doctorRow(),
        isNew: false,
      );
      final keys = keysOf(groups);

      for (final hidden in [
        'id',
        'tenantId',
        'masterVersion',
        'createdAt',
        'territoryId',
        // Drawn on the map above, not repeated as two decimals.
        'latitude',
        'longitude',
        // The sheet's title.
        'name',
      ]) {
        expect(keys, isNot(contains(hidden)), reason: '$hidden should be hidden');
      }
    });

    test('drops empty values so the list is what the record actually says', () {
      final groups = groupClientFields(
        proposed: doctorRow(),
        current: doctorRow(),
        isNew: false,
      );
      final keys = keysOf(groups);

      expect(keys, isNot(contains('qualification')));
      expect(keys, isNot(contains('landmark')));
      expect(keys, contains('phone'));
      expect(keys, contains('city'));
      // The whole point: a 30-column row reads as a handful of rows.
      expect(keys.length, lessThan(15));
    });

    test('keeps an emptied field, because clearing one is a change', () {
      final groups = groupClientFields(
        proposed: doctorRow(phone: null),
        current: doctorRow(phone: '9876543210'),
        isNew: false,
      );

      final phone = fieldFor(groups, 'phone');
      expect(phone.changed, isTrue);
      expect(phone.value, '—');
      expect(phone.previous, '9876543210');
    });

    test('marks a changed field and carries the published value with it', () {
      final groups = groupClientFields(
        proposed: doctorRow(city: 'Erode'),
        current: doctorRow(city: 'Coimbatore'),
        isNew: false,
      );

      final city = fieldFor(groups, 'city');
      expect(city.changed, isTrue);
      expect(city.previous, 'Coimbatore');
      expect(city.value, 'Erode');
      expect(changedFieldCount(groups), 1);
      // Everything else stays put.
      expect(fieldFor(groups, 'phone').changed, isFalse);
      expect(fieldFor(groups, 'phone').previous, isNull);
    });

    test('a newly filled field is a change and appears', () {
      final groups = groupClientFields(
        proposed: doctorRow(landmark: 'Near bus stand'),
        current: doctorRow(),
        isNew: false,
      );

      final landmark = fieldFor(groups, 'landmark');
      expect(landmark.changed, isTrue);
      expect(landmark.previous, '—');
      expect(landmark.value, 'Near bus stand');
    });

    test('a create marks nothing, having nothing to differ from', () {
      final groups = groupClientFields(
        proposed: doctorRow(),
        // A create still gets an empty map rather than null.
        current: const {},
        isNew: true,
      );

      expect(changedFieldCount(groups), 0);
      expect(groups.every((g) => g.fields.every((f) => f.previous == null)), isTrue);
    });

    test('groups the record in a fixed reading order', () {
      final groups = groupClientFields(
        proposed: doctorRow(),
        current: doctorRow(),
        isNew: false,
      );

      final titles = groups.map((g) => g.title).toList();
      expect(titles.first, 'Identity');
      expect(titles, contains('Contact'));
      expect(titles, contains('Address'));
      // Address after Contact, always, whichever request this is.
      expect(titles.indexOf('Address'), greaterThan(titles.indexOf('Contact')));
      // Nothing empty is titled.
      expect(groups.every((g) => g.fields.isNotEmpty), isTrue);
    });

    test('a column this file has never heard of still reaches the reviewer', () {
      final row = doctorRow()..['whatsappOptIn'] = 'yes';
      final groups = groupClientFields(proposed: row, current: row, isNew: false);

      final other = groups.firstWhere((g) => g.title == 'Other details');
      expect(other.fields.single.key, 'whatsappOptIn');
      expect(other.fields.single.label, 'Whatsapp Opt In');
    });

    test('formats values the way a person reads them', () {
      final row = doctorRow()
        ..['dateOfBirth'] = '1975-08-14T00:00:00.000Z'
        ..['isActive'] = true
        ..['creditLimit'] = 50000
        // A number-looking string that is not a date.
        ..['pincode'] = '641001';
      final groups = groupClientFields(proposed: row, current: row, isNew: false);

      expect(fieldFor(groups, 'dateOfBirth').value, contains('1975'));
      expect(fieldFor(groups, 'dateOfBirth').value, isNot(contains('T')));
      expect(fieldFor(groups, 'isActive').value, 'Yes');
      expect(fieldFor(groups, 'isActive').label, 'Active');
      expect(fieldFor(groups, 'creditLimit').value, '50000');
      expect(fieldFor(groups, 'pincode').value, '641001');
    });

    test('labels licence columns properly rather than splitting the camel case', () {
      final row = {'name': 'X', 'gstNo': '33ABC', 'dlNo': 'TN/123', 'city': 'Salem'};
      final groups = groupClientFields(proposed: row, current: row, isNew: false);

      expect(fieldFor(groups, 'gstNo').label, 'GST no.');
      expect(fieldFor(groups, 'dlNo').label, 'Drug licence no.');
      expect(groups.map((g) => g.title), contains('Licences'));
    });
  });

  group('editableClientFieldGroups', () {
    test('offers the name, which the review sheet shows as its title', () {
      final groups = editableClientFieldGroups(doctorRow());
      final keys = [for (final g in groups) ...g.keys];

      expect(keys, contains('name'));
      expect(groups.first.title, 'Identity');
      expect(groups.first.keys.first, 'name');
    });

    test('keeps empty fields, since a returned request is missing something', () {
      final keys = [for (final g in editableClientFieldGroups(doctorRow())) ...g.keys];

      expect(keys, contains('qualification'));
      expect(keys, contains('landmark'));
    });

    test('refuses to put a text field on a machine column', () {
      final keys = [for (final g in editableClientFieldGroups(doctorRow())) ...g.keys];

      for (final off in [
        'id',
        'tenantId',
        'masterVersion',
        'createdAt',
        // Generated, not typed.
        'code',
        // Picked on a map.
        'latitude',
        'longitude',
        // Has its own picker.
        'territoryId',
      ]) {
        expect(keys, isNot(contains(off)), reason: '$off must not be editable');
      }
    });
  });
}
