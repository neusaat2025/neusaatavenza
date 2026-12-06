/// Turning a client record into something a person can actually review.
///
/// A change request carries the whole database row, so `proposed` arrives with
/// around thirty keys for a doctor: primary keys, tenant ids, row versions,
/// timestamps, coordinates, and a long tail of columns that are null on most
/// records. Listed flat and unfiltered that reads as "30 fields" with the one
/// that matters somewhere inside it, which is what an approver was being asked
/// to work through.
///
/// Three rules cut it down to what is worth reading:
///
/// 1. **Machine columns never appear.** A cuid tells the reviewer nothing, and a
///    coordinate pair is already drawn on the map above.
/// 2. **Empty stays hidden — unless it changed.** A doctor with no landmark does
///    not need a row saying so. A doctor whose landmark was just *deleted* does.
/// 3. **The rest is grouped.** Contact details, address, licences and commercial
///    terms are read as sets, so they are shown as sets, in a fixed order that
///    does not shuffle between two requests for the same client type.
///
/// Shared with the web drawer's `clientFields.ts`, which mirrors this file.
/// Keeping the grouping in one shape on both platforms is deliberate: an
/// approver on a phone and an approver on a desk are reading the same record and
/// should be reading it in the same order.
library;

import 'package:intl/intl.dart';

/// One row of the review.
class ClientField {
  const ClientField({
    required this.key,
    required this.label,
    required this.value,
    required this.changed,
    this.previous,
  });

  final String key;
  final String label;

  /// Display-ready. Never null — an absent value that survives to here (because
  /// it changed) reads as an em dash.
  final String value;

  /// What the published record says, when this differs from it.
  final String? previous;
  final bool changed;
}

/// A titled set of rows.
class ClientFieldGroup {
  const ClientFieldGroup({required this.title, required this.fields});

  final String title;
  final List<ClientField> fields;
}

/// Columns that exist for the database's benefit, not the reviewer's.
///
/// `latitude`/`longitude` and `territoryId` are excluded because they *are*
/// shown — as the map and as `territory` respectively. Showing them twice, once
/// as a number and once as a place, invites the reader to reconcile two
/// renderings of the same fact.
const _hidden = <String>{
  'id',
  'tenantId',
  'masterVersion',
  'createdAt',
  'updatedAt',
  'latitude',
  'longitude',
  'territoryId',
  'orgUnitId',
  'stockistId',
  // The record's name is the sheet's title.
  'name',
};

/// The reading order, by group. A key's position here decides both which group
/// it lands in and where it sits inside it.
const _groups = <(String, List<String>)>[
  ('Identity', [
    // Listed so the edit form puts it first and the review's `_hidden` set can
    // still keep it out — the review shows it as the title instead.
    'name',
    'code',
    'salutation',
    'firstName',
    'lastName',
    'specialty',
    'qualification',
    'gender',
    'hospital',
    'ownerName',
    'contactName',
    'contactPerson',
    'designation',
  ]),
  ('Contact', ['phone', 'email']),
  ('Address', [
    'address',
    'street1',
    'street2',
    'landmark',
    'taluk',
    'city',
    'district',
    'state',
    'pincode',
    'pincode',
    // `headquarter` is legacy: it was a free-text box on the doctor form and is
    // no longer collected, because the territory decides which HQ a doctor rolls
    // up to. Kept in the reading order so an older record still shows what it
    // holds — an empty one is hidden anyway.
    'headquarter',
    'territory',
    'orgPlacement',
  ]),
  ('Licences', ['gstNo', 'dlNo', 'drugLicenseNo', 'foodLicenseNo']),
  ('Classification', [
    'division',
    'doctorType',
    'tier',
    'category',
    'expectedBusiness',
    'isActive',
  ]),
  ('Commercial terms', ['creditLimit', 'creditDays', 'outstandingBalance']),
  ('Dates', ['dateOfBirth', 'anniversary']),
];

/// Human label for a column name, for the keys not worth spelling out.
const _labels = <String, String>{
  'code': 'Client code',
  'dlNo': 'Drug licence no.',
  'drugLicenseNo': 'Drug licence no.',
  'foodLicenseNo': 'Food licence no.',
  'gstNo': 'GST no.',
  'isActive': 'Active',
  'creditLimit': 'Credit limit',
  'creditDays': 'Credit days',
  'street1': 'Street',
  'street2': 'Street (line 2)',
  'doctorType': 'Doctor type',
  'expectedBusiness': 'Expected business',
  'dateOfBirth': 'Date of birth',
  'headquarter': 'Headquarter',
  'orgPlacement': 'Route / Area',
};

String fieldLabel(String key) =>
    _labels[key] ??
    key
        .replaceAllMapped(RegExp(r'([a-z0-9])([A-Z])'), (m) => '${m[1]} ${m[2]}')
        .replaceFirstMapped(RegExp('^.'), (m) => m[0]!.toUpperCase());

/// One value, as a reviewer should read it.
String showFieldValue(dynamic value) {
  if (value == null || value == '') return '—';
  if (value is bool) return value ? 'Yes' : 'No';
  if (value is String) {
    // ISO timestamps only. A plain `tryParse` would also swallow things like a
    // pincode, so the shape is checked first.
    if (RegExp(r'^\d{4}-\d{2}-\d{2}').hasMatch(value)) {
      final date = DateTime.tryParse(value);
      if (date != null) return DateFormat.yMMMd().format(date.toLocal());
    }
    return value;
  }
  if (value is DateTime) return DateFormat.yMMMd().format(value.toLocal());
  if (value is Map && (value.containsKey('route') || value.containsKey('area'))) {
    String unit(dynamic raw, String label) {
      if (raw is! Map) return '';
      final name = raw['name']?.toString() ?? 'Selected value';
      final status = raw['id'] == null ? 'New—created on approval' : 'Existing';
      return '$label: $name ($status)';
    }
    return [unit(value['route'], 'Route'), unit(value['area'], 'Area')].where((v) => v.isNotEmpty).join(' · ');
  }
  return value.toString();
}

bool _isEmpty(dynamic value) => value == null || value == '';

/// Group a request's fields for review.
///
/// [isNew] suppresses change marking entirely: on a create there is no published
/// record to differ from, so every field being "changed" would be noise.
List<ClientFieldGroup> groupClientFields({
  required Map<String, dynamic> proposed,
  required Map<String, dynamic> current,
  required bool isNew,
}) {
  bool changed(String key) =>
      !isNew && showFieldValue(current[key]) != showFieldValue(proposed[key]);

  ClientField? build(String key) {
    if (_hidden.contains(key)) return null;
    final value = proposed[key];
    final differs = changed(key);
    // Rule 2: an empty value earns its row only by having been emptied.
    if (_isEmpty(value) && !differs) return null;
    return ClientField(
      key: key,
      label: fieldLabel(key),
      value: showFieldValue(value),
      previous: differs ? showFieldValue(current[key]) : null,
      changed: differs,
    );
  }

  final placed = <String>{};
  final out = <ClientFieldGroup>[];

  for (final (title, keys) in _groups) {
    final fields = <ClientField>[];
    for (final key in keys) {
      placed.add(key);
      if (!proposed.containsKey(key)) continue;
      final field = build(key);
      if (field != null) fields.add(field);
    }
    if (fields.isNotEmpty) out.add(ClientFieldGroup(title: title, fields: fields));
  }

  // A column added to the schema after this file was written still has to
  // appear. Falling through to a trailing group beats silently dropping it.
  final extra = <ClientField>[];
  for (final key in proposed.keys) {
    if (placed.contains(key)) continue;
    final field = build(key);
    if (field != null) extra.add(field);
  }
  if (extra.isNotEmpty) {
    out.add(ClientFieldGroup(title: 'Other details', fields: extra));
  }

  return out;
}

/// How many fields differ from the published record, across every group.
int changedFieldCount(List<ClientFieldGroup> groups) =>
    groups.fold(0, (n, g) => n + g.fields.where((f) => f.changed).length);

/// Columns a submitter may not type over, when editing a returned request.
///
/// A shorter list than [_hidden] on purpose. The name is excluded from the
/// *review* because it is the sheet's title, but it is very much editable — a
/// misspelt clinic name is one of the commoner reasons a request comes back. The
/// code is generated, and the coordinates are picked on a map rather than typed,
/// so both stay out.
const _notEditable = <String>{
  'id',
  'tenantId',
  'masterVersion',
  'createdAt',
  'updatedAt',
  'latitude',
  'longitude',
  'territoryId',
  'orgPlacement',
  'stockistId',
  'code',
  // Nothing reads this any more; see the note in the groups above.
  'headquarter',
};

/// The fields a submitter may edit, in the same reading order as the review.
///
/// Empty values are kept here, unlike in the review: a returned request is
/// usually returned *because* something is missing, and a field you cannot see
/// is a field you cannot fill in.
List<({String title, List<String> keys})> editableClientFieldGroups(
  Map<String, dynamic> proposed,
) {
  final placed = <String>{};
  final out = <({String title, List<String> keys})>[];

  for (final (title, keys) in _groups) {
    final present = <String>[];
    for (final key in keys) {
      placed.add(key);
      if (proposed.containsKey(key) && !_notEditable.contains(key)) {
        present.add(key);
      }
    }
    if (present.isNotEmpty) out.add((title: title, keys: present));
  }

  final extra = proposed.keys
      .where((k) => !placed.contains(k) && !_notEditable.contains(k))
      .toList();
  if (extra.isNotEmpty) out.add((title: 'Other details', keys: extra));

  return out;
}
