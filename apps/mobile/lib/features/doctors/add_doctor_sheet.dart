import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/client_changes.dart';
import '../../core/api/field_day_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/format_validators.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/location_picker.dart';
import '../../shared/widgets/editable_address_option_field.dart';
import '../../shared/widgets/territory_picker.dart';
import '../../shared/widgets/client_placement_fields.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';

/// Pre-fill data for editing an existing doctor.
///
/// Mirrors `DoctorFields` in `apps/api/src/routes/doctors.ts`. The form used to
/// carry 8 of the API's 27 fields, so a doctor created on mobile was missing
/// its entire address block and every classification field that web captures.
class DoctorDraft {
  const DoctorDraft({
    this.id,
    this.salutation,
    this.name = '',
    this.firstName = '',
    this.lastName = '',
    this.specialty = '',
    this.qualification = '',
    this.gender,
    this.hospital = '',
    this.email = '',
    this.phone = '',
    this.address = '',
    this.street1 = '',
    this.street2 = '',
    this.landmark = '',
    this.taluk = '',
    this.city = '',
    this.district = '',
    this.state = '',
    this.pincode = '',
    this.headquarter = '',
    this.territory = '',
    this.territoryId,
    this.orgPlacement,
    this.division = 'human',
    this.doctorType = 'prescriber',
    this.category,
    this.expectedBusiness = '',
    this.tier = 'B',
    this.latitude,
    this.longitude,
    this.geofenceRadiusMeters,
    this.dateOfBirth,
    this.anniversary,
  });

  /// Builds a draft from an API doctor record.
  factory DoctorDraft.fromJson(Map<String, dynamic> d) {
    String s(String key) => d[key]?.toString() ?? '';
    DateTime? date(String key) {
      final raw = d[key]?.toString();
      return (raw == null || raw.isEmpty) ? null : DateTime.tryParse(raw);
    }

    return DoctorDraft(
      id: d['id']?.toString(),
      salutation: d['salutation']?.toString(),
      name: s('name'),
      firstName: s('firstName'),
      lastName: s('lastName'),
      specialty: s('specialty'),
      qualification: s('qualification'),
      gender: d['gender']?.toString(),
      hospital: s('hospital'),
      email: s('email'),
      phone: s('phone'),
      address: s('address'),
      street1: s('street1'),
      street2: s('street2'),
      landmark: s('landmark'),
      taluk: s('taluk'),
      city: s('city'),
      district: s('district'),
      state: s('state'),
      pincode: s('pincode'),
      headquarter: s('headquarter'),
      territory: s('territory'),
      territoryId: d['territoryId']?.toString(),
      orgPlacement: d['orgPlacement'] is Map
          ? Map<String, dynamic>.from(d['orgPlacement'] as Map)
          : null,
      division: s('division').isEmpty ? 'human' : s('division'),
      doctorType: s('doctorType').isEmpty ? 'prescriber' : s('doctorType'),
      category: d['category']?.toString(),
      expectedBusiness: s('expectedBusiness'),
      tier: s('tier').isEmpty ? 'B' : s('tier'),
      latitude: (d['latitude'] as num?)?.toDouble(),
      longitude: (d['longitude'] as num?)?.toDouble(),
      geofenceRadiusMeters: (d['geofenceRadiusMeters'] as num?)?.toInt(),
      dateOfBirth: date('dateOfBirth'),
      anniversary: date('anniversary'),
    );
  }

  final String? id;
  final String? salutation;
  final String name;
  final String firstName;
  final String lastName;
  final String specialty;
  final String qualification;
  final String? gender;
  final String hospital;
  final String email;
  final String phone;
  final String address;
  final String street1;
  final String street2;
  final String landmark;
  final String taluk;
  final String city;
  final String district;
  final String state;
  final String pincode;
  final String headquarter;
  final String territory;

  /// Territory master reference. Null on records that predate the master.
  final String? territoryId;
  final Map<String, dynamic>? orgPlacement;
  final String division;
  final String doctorType;
  final String? category;
  final String expectedBusiness;
  final String tier;
  final double? latitude;
  final double? longitude;
  final int? geofenceRadiusMeters;
  final DateTime? dateOfBirth;
  final DateTime? anniversary;
}

/// Validates a phone number against the shared rule: exactly 10 digits.
/// Returns null when acceptable — an empty field is optional on both
/// platforms. Separators are ignored, since web formats as "98765 43210" and
/// pasted numbers often carry a country code.
String? doctorPhoneError(String raw) {
  return phoneError(raw);
}

/// Validates an email the way the API does, so a typo is caught here.
///
/// `CreateDoctor` declares `email: z.string().email().optional()`, so a
/// malformed address came back as a bare 400 and the sheet reported "Could not
/// save doctor (400)" — which names neither the field nor the problem. Empty is
/// fine: the field is optional and the API drops it.
String? doctorEmailError(String raw) {
  final value = raw.trim();
  if (value.isEmpty) return null;
  // Deliberately close to Zod's own rule rather than a stricter one of our own:
  // a client that rejects what the server accepts is its own kind of bug.
  final ok = RegExp(r"^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$").hasMatch(value);
  return ok ? null : 'Enter a valid email address, like name@hospital.com';
}

/// Specialties offered in the picker.
///
/// The same list web offers in `SpecialtyCombobox`, in the same order, so a
/// doctor added on one platform reads identically on the other. Free text let
/// "Cardiology", "cardiology" and "Cardio" become three specialties that no
/// report could group.
const kDoctorSpecialties = <String>[
  'Cardiology',
  'Dermatology',
  'Diabetology',
  'ENT (Ear, Nose & Throat)',
  'Endocrinology',
  'Gastroenterology',
  'General Medicine',
  'General Surgery',
  'Gynecology & Obstetrics',
  'Hematology',
  'Hepatology',
  'Infectious Disease',
  'Internal Medicine',
  'Nephrology',
  'Neurology',
  'Neurosurgery',
  'Oncology',
  'Ophthalmology',
  'Orthopedics',
  'Pediatrics',
  'Plastic Surgery',
  'Psychiatry',
  'Pulmonology',
  'Rheumatology',
  'Urology',
];

/// Veterinary specialties offered when the practice type is Veterinary.
const kVeterinaryDoctorSpecialties = <String>[
  'General Veterinary Practice',
  'Small Animal Medicine',
  'Large Animal Medicine',
  'Veterinary Medicine',
  'Veterinary Surgery',
  'Veterinary Gynecology & Obstetrics',
  'Veterinary Pathology',
  'Veterinary Microbiology',
  'Veterinary Parasitology',
  'Veterinary Pharmacology & Toxicology',
  'Veterinary Public Health',
  'Animal Nutrition',
  'Livestock Production & Management',
  'Poultry Science',
  'Dairy Science',
  'Equine Medicine',
  'Wildlife Medicine',
];

List<String> doctorSpecialtiesForDivision(String division) =>
    division == 'veterinary'
        ? kVeterinaryDoctorSpecialties
        : kDoctorSpecialties;

/// The display name to send.
///
/// The form no longer has a full-name field — first and last name already said
/// the same thing, and a doctor could be recorded two ways depending on which
/// the rep happened to fill. [name] survives as a fallback for an existing
/// record whose stored name cannot be rebuilt from its parts.
String resolveDoctorName({
  required String name,
  required String firstName,
  required String lastName,
}) {
  final parts =
      [firstName, lastName].where((part) => part.isNotEmpty).join(' ').trim();
  if (parts.isNotEmpty) return parts;
  return name;
}

/// Split a stored display name into first and last, for editing.
///
/// Doctors created on web, or on this form before it dropped the full-name
/// field, may carry a `name` with no `firstName`/`lastName` at all. Without
/// this the edit sheet would open with both name fields blank and saving would
/// wipe the doctor's name.
({String firstName, String lastName}) splitDoctorName(String name) {
  final trimmed = name.trim();
  if (trimmed.isEmpty) return (firstName: '', lastName: '');
  final space = trimmed.indexOf(' ');
  if (space < 0) return (firstName: trimmed, lastName: '');
  return (
    firstName: trimmed.substring(0, space),
    lastName: trimmed.substring(space + 1).trim(),
  );
}

/// Bottom sheet for adding or editing a doctor.
///
/// Grouped into three collapsible sections rather than one long scroll:
/// Identity is open by default and holds everything the API requires, so a rep
/// can capture a doctor in the field in seconds and fill in address and
/// classification later. Pass [initial] to pre-fill for editing.
class AddDoctorSheet extends ConsumerStatefulWidget {
  const AddDoctorSheet({this.initial, this.onSaved, super.key});

  final DoctorDraft? initial;
  final VoidCallback? onSaved;

  @override
  ConsumerState<AddDoctorSheet> createState() => _AddDoctorSheetState();
}

/// Sentinel for the "Other…" row. Not a specialty, and never sent.
const _otherSpecialty = '__other__';

class _AddDoctorSheetState extends ConsumerState<AddDoctorSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [
        _salutation,
        _gender,
        _tier,
        _division,
        _doctorType,
        _dob,
        _anniversary,
        _lat,
        _lng,
        _territoryId,
        _orgPlacement.toString(),
        _specialtyIsCustom
      ]);

  /// True while the specialty is typed rather than picked.
  bool _specialtyIsCustom = false;

  final _controllers = <String, TextEditingController>{};
  String? _salutation;
  String? _salutationError;
  String? _gender;
  late String _tier;
  late String _division;
  late String _doctorType;
  DateTime? _dob;
  DateTime? _anniversary;
  bool _saving = false;
  double? _lat, _lng;

  /// Reverse-geocoded address for the pin, shown under the location tile.
  String? _locationAddress;

  /// Catchment radius chosen in the picker. Kept so reopening the picker
  /// restores it — the approved client radius is persisted with the doctor, so
  /// endpoints do not accept it and it is not sent on save.
  int _locationRadius = 100;
  String? _error;

  /// The chosen `Territory.id`, and the picker's own error line.
  ///
  /// Territory is required and must come from the master — the field here used
  /// to be free text, which is how doctors ended up filed under territories
  /// that existed nowhere.
  String? _territoryId;
  Map<String, dynamic>? _orgPlacement;
  String? _territoryError;

  TextEditingController _c(String key) =>
      _controllers.putIfAbsent(key, TextEditingController.new);

  @override
  void initState() {
    super.initState();
    final d = widget.initial ?? const DoctorDraft();
    _c('name').text = d.name;
    _c('firstName').text = d.firstName;
    _c('lastName').text = d.lastName;
    // A doctor created on web, or here before the full-name field was removed,
    // may have a display name and no parts. Rebuild them so the edit sheet does
    // not open with both name fields blank.
    if (d.firstName.isEmpty && d.lastName.isEmpty && d.name.isNotEmpty) {
      final parts = splitDoctorName(d.name);
      _c('firstName').text = parts.firstName;
      _c('lastName').text = parts.lastName;
    }
    _c('specialty').text = d.specialty;
    // An existing specialty outside the offered list keeps its own field, the
    // way web's combobox does — editing a doctor must never silently retype
    // their specialty into something else.
    _specialtyIsCustom = d.specialty.isNotEmpty &&
        !doctorSpecialtiesForDivision(d.division).contains(d.specialty);
    _c('qualification').text = d.qualification;
    _c('hospital').text = d.hospital;
    _c('email').text = d.email;
    _c('phone').text = d.phone;
    _c('address').text = d.address;
    _c('street1').text = d.street1;
    _c('street2').text = d.street2;
    _c('landmark').text = d.landmark;
    _c('taluk').text = d.taluk;
    _c('city').text = d.city;
    _c('district').text = d.district;
    _c('state').text = d.state;
    _c('pincode').text = d.pincode;
    _c('headquarter').text = d.headquarter;
    _c('territory').text = d.territory;
    _territoryId = d.territoryId?.isEmpty ?? true ? null : d.territoryId;
    _orgPlacement = d.orgPlacement == null
        ? null
        : Map<String, dynamic>.from(d.orgPlacement!);
    _c('expectedBusiness').text = d.expectedBusiness;
    _salutation = d.salutation;
    _gender = d.gender;
    // Category and tier are one concept; seed from whichever the record has.
    _tier = d.tier.isNotEmpty ? d.tier : (d.category ?? 'B');
    _division = d.division;
    _doctorType = d.doctorType;
    _dob = d.dateOfBirth;
    _anniversary = d.anniversary;
    _lat = d.latitude;
    _lng = d.longitude;
    _locationRadius = d.geofenceRadiusMeters ?? 300;
  }

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _openLocationPicker() async {
    final rules = ref.read(fieldDayConfigProvider).valueOrNull?.clientLocation ?? const ClientLocationRules();
    final picked = await LocationPickerScreen.show(
      context,
      minRadius: 25,
      maxRadius: 5000,
      defaultRadius: rules.defaultFor('doctor'),
      radiusEditable: rules.radiusEditable,
      initial: _lat == null || _lng == null
          ? null
          : PickedLocation(
              latitude: _lat!,
              longitude: _lng!,
              address: _locationAddress,
              street: _c('street1').text,
              city: _c('city').text,
              taluk: _c('taluk').text,
              district: _c('district').text,
              state: _c('state').text,
              pincode: _c('pincode').text,
              radiusMeters: _locationRadius,
            ),
    );
    if (picked == null || !mounted) return;

    setState(() {
      _lat = picked.latitude;
      _lng = picked.longitude;
      _locationAddress = picked.address;
      _locationRadius = picked.radiusMeters;

      _locationMissing = false;
      // Same behaviour as web: the pin fills a field that is blank *or* that
      // the pin filled last time, and never one a person typed into. Filling
      // only when blank looks right until the marker is moved, at which point
      // the first pin's address sits under the second pin's coordinates.
      _applyResolved('address', picked.address);
      _applyResolved('street1', picked.street);
      _applyResolved('city', picked.city);
      _applyResolved('taluk', picked.taluk);
      _applyResolved('district', picked.district);
      _applyResolved('state', picked.state);
      _applyResolved('pincode', picked.pincode);
    });
  }

  bool get _isEdit => widget.initial?.id != null;

  /// Field keys already empty on the doctor being edited.
  ///
  /// These rules are new; the doctors in the database are not. One recorded
  /// before email was required has none, and demanding one before a misspelt
  /// name can be corrected means the misspelling stays. So: you cannot remove a
  /// value that is there, and you cannot be made to invent one that is not —
  /// which is what `PatchDoctor` being fully partial says on the API side.
  late final Set<String> _grandfathered = !_isEdit
      ? const <String>{}
      : {
          for (final entry in _controllers.entries)
            if (entry.value.text.trim().isEmpty) entry.key,
          if (_territoryId == null || _territoryId!.isEmpty) 'territory',
          // Not a text controller, so it needs saying separately.
          if (_salutation == null || _salutation!.isEmpty) 'salutation',
        };

  bool _enforced(String key) => !_grandfathered.contains(key);

  /// Which of address and city the map filled in, rather than a person.
  final _fromMap = <String>{};

  /// Whether the last save attempt was refused for want of a pin.
  bool _locationMissing = false;

  void _applyResolved(String key, String? value) {
    if (value == null || value.isEmpty) return;
    final controller = _c(key);
    if (controller.text.trim().isNotEmpty && !_fromMap.contains(key)) return;
    controller.text = value;
    _fromMap.add(key);
  }

  Widget _locationTile(ThemeData theme) => Card(
        margin: EdgeInsets.zero,
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: _openLocationPicker,
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.md),
            child: Row(children: [
              Icon(_lat == null ? Icons.add_location_alt_outlined : Icons.place,
                  color: _lat != null ? AppColors.brand500 : _locationMissing ? AppColors.danger : theme.colorScheme.onSurfaceVariant),
              const SizedBox(width: AppSpacing.md),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(_lat == null ? (_isEdit ? 'Set location on map' : 'Set location on map *') : 'Location set',
                    style: AppTextStyles.labelMd.copyWith(color: _locationMissing ? AppColors.danger : null)),
                const SizedBox(height: 2),
                Text(_locationMissing ? 'Pin the doctor on the map before saving.'
                    : _lat == null ? 'Search or tap the map. Address fields fill from the selected pin.'
                    : 'Lat ${_lat!.toStringAsFixed(6)}, Lng ${_lng!.toStringAsFixed(6)}',
                    style: AppTextStyles.bodySm.copyWith(color: _locationMissing ? AppColors.danger : theme.colorScheme.onSurfaceVariant)),
                if (_locationAddress != null) ...[
                  const SizedBox(height: 2),
                  Text(_locationAddress!, maxLines: 2, overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
                ],
              ])),
              Icon(Icons.chevron_right, color: theme.colorScheme.onSurfaceVariant),
            ]),
          ),
        ),
      );

  Future<void> _pickDate(
      DateTime? current, ValueChanged<DateTime> onPicked) async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: current ?? DateTime(now.year - 40),
      firstDate: DateTime(1930),
      lastDate: now,
    );
    if (picked != null) onPicked(picked);
  }

  Future<void> _save() async {
    final specialty = _c('specialty').text.trim();
    final city = _c('city').text.trim();
    final name = resolveDoctorName(
      name: _c('name').text.trim(),
      firstName: _c('firstName').text.trim(),
      lastName: _c('lastName').text.trim(),
    );

    final phoneProblem = doctorPhoneError(_c('phone').text);
    final emailProblem = doctorEmailError(_c('email').text);
    // Optional supplied values are format checked; legacy omissions remain editable.
    bool need(String key, String value, int minLength) =>
        _enforced(key) && value.length < minLength;

    final needsPin = !_isEdit && (_lat == null || _lng == null);
    final missing = [
      if (!_isEdit && (_salutation == null || _salutation!.isEmpty)) 'salutation',
      if (need('firstName', _c('firstName').text.trim(), 1)) 'first name',
      if (_enforced('territory') && (_territoryId == null || _territoryId!.isEmpty)) 'Headquarter',
      if (needsPin) 'map location',
    ];
    // A format problem is reported only once the required fields are there, so
    // a rep filling the form top to bottom is not told about the email before
    // being told the name is missing.
    if (missing.isEmpty && (phoneProblem ?? emailProblem) != null) {
      setState(() => _error = phoneProblem ?? emailProblem);
      return;
    }
    if (missing.isNotEmpty) {
      setState(() {
        _error = 'Required: ${missing.join(', ')}';
        _territoryError =
            (_enforced('territory') && (_territoryId == null || _territoryId!.isEmpty))
                ? 'Pick a Headquarter from the list.'
                : null;
        _locationMissing = needsPin;
        _salutationError = null;
      });
      return;
    }

    setState(() {
      _saving = true;
      _error = null;
    });

    String? text(String key) {
      final value = _c(key).text.trim();
      return value.isEmpty ? null : value;
    }

    final data = <String, dynamic>{
      'name': name,
      'specialty': specialty,
      'city': city,
      'tier': _tier,
      'division': _division,
      'doctorType': _doctorType,
      if (!_isEdit) 'validationVersion': 2,
      if (_salutation != null) 'salutation': _salutation,
      if (_gender != null) 'gender': _gender,
      // Tier and category are one concept — send the same value for both, as
      // web does, so they can never drift apart.
      'category': _tier,
      for (final key in const [
        'firstName',
        'lastName',
        'qualification',
        'hospital',
        'email',
        'address',
        'street1',
        'street2',
        'landmark',
        'taluk',
        'district',
        'state',
        'pincode',
        'expectedBusiness',
      ])
        if (text(key) != null) key: text(key),
      // Reduced to the ten digits the column stores, as the API does. Sending
      // the raw string means the value that comes back is not the one typed.
      if (text('phone') != null) 'phone': normalisePhone(text('phone')!),
      // `headquarter` was in the list above. It is gone: a territory hangs off
      // an area, an area off a region, a region off a zone, a zone off the HQ,
      // so the org tree already answers this — and a typed second answer went
      // stale the moment a territory was re-hung.
      // `territoryId`, not `territory`: the API resolves it against the master
      // and writes the master's own spelling into the legacy column.
      'territoryId': _territoryId,
      'orgPlacement': _orgPlacement,
      if (_lat != null) 'latitude': _lat,
      if (_lng != null) 'longitude': _lng,
      if (_lat != null && _lng != null) 'geofenceRadiusMeters': _locationRadius,
      if (_dob != null) 'dateOfBirth': _dob!.toIso8601String(),
      if (_anniversary != null) 'anniversary': _anniversary!.toIso8601String(),
    };

    try {
      final id = widget.initial?.id;
      final result = await submitClientWrite(ref, 'doctors', data, id: id);
      if (mounted) {
        if (!showClientWriteReceipt(context, result)) widget.onSaved?.call();
        Navigator.of(context).pop();
      }
    } on DioException catch (error) {
      if (mounted) {
        // Surface the server's reason instead of a generic failure — a 403 from
        // the RBAC matrix and a 400 from validation need different responses.
        final status = error.response?.statusCode;
        setState(() => _error = status == 403
            ? 'You do not have permission to save doctors.'
            : 'Could not save doctor${status == null ? '' : ' ($status)'}.');
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  /// Specialty as a picker, with an escape hatch.
  ///
  /// It was free text, so "Cardiology", "cardiology" and "Cardio" all went in
  /// as different specialties and no report could group them — web has offered
  /// a fixed list here for exactly that reason. The "Other" row keeps the
  /// typed field available, because the list cannot cover every practice and
  /// an existing doctor may already sit outside it.
  Widget _specialtyField() {
    if (_specialtyIsCustom) {
      return Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: _field('specialty', 'Specialty')),
          Padding(
            padding: const EdgeInsets.only(top: AppSpacing.sm),
            child: TextButton(
              onPressed: () => setState(() {
                _specialtyIsCustom = false;
                _c('specialty').clear();
              }),
              child: const Text('Pick from list'),
            ),
          ),
        ],
      );
    }

    final current = _c('specialty').text.trim();
    final specialties = doctorSpecialtiesForDivision(_division);
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: DropdownButtonFormField<String>(
        key: ValueKey('specialty-$_division-$current'),
        // A value not on the list would throw; `initState` routes those to the
        // custom field, so this is only ever a listed value or null.
        initialValue: current.isEmpty ? null : current,
        isExpanded: true,
        decoration: const InputDecoration(
          labelText: 'Specialty',
          border: OutlineInputBorder(),
        ),
        items: [
          for (final specialty in specialties)
            DropdownMenuItem(value: specialty, child: Text(specialty)),
          const DropdownMenuItem(value: _otherSpecialty, child: Text('Other…')),
        ],
        onChanged: (value) => setState(() {
          if (value == _otherSpecialty) {
            _specialtyIsCustom = true;
            _c('specialty').clear();
            return;
          }
          _c('specialty').text = value ?? '';
        }),
      ),
    );
  }

  Widget _field(
    String key,
    String label, {
    TextInputType? keyboard,
    bool caps = true,
    List<TextInputFormatter>? formatters,
  }) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: TextField(
        controller: _c(key),
        decoration: InputDecoration(labelText: label),
        keyboardType: keyboard,
        // `keyboardType` is only a hint — a physical keyboard, a paste, or a
        // stock Android keypad can all put letters into a "number" field. A
        // formatter is what actually constrains the value.
        inputFormatters: formatters,
        textCapitalization:
            caps ? TextCapitalization.words : TextCapitalization.none,
        onChanged: (_) => _fromMap.remove(key),
      ),
    );
  }

  /// Indian PIN codes are exactly six digits.
  ///
  /// Restricting input rather than validating on submit: the backend accepts
  /// `pincode` as a free string, so this narrows what the app sends without
  /// contradicting the contract, and the rep finds out at the keypress rather
  /// than after a failed save.
  static final _pincodeFormatters = <TextInputFormatter>[
    FilteringTextInputFormatter.digitsOnly,
    LengthLimitingTextInputFormatter(6),
  ];

  Widget _dropdown(String label, String? value, List<(String, String)> options,
      ValueChanged<String?> onChanged, {String? error}) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: DropdownButtonFormField<String>(
        initialValue: value,
        decoration: InputDecoration(labelText: label, errorText: error),
        items: [
          for (final (v, l) in options)
            DropdownMenuItem(value: v, child: Text(l)),
        ],
        onChanged: onChanged,
      ),
    );
  }

  Widget _dateTile(
      String label, DateTime? value, ValueChanged<DateTime> onPicked) {
    return ListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(label, style: AppTextStyles.labelMd),
      subtitle: Text(
          value == null ? 'Not set' : DateFormat('d MMM yyyy').format(value)),
      trailing: const Icon(Icons.event_outlined),
      onTap: () => _pickDate(value, (d) => setState(() => onPicked(d))),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final bottomInset = sheetBottomInset(context);
    final isEdit = widget.initial?.id != null;

    return UnsavedChangesGuard(
      controllers: _controllers.values,
      alsoDirty: () => _extras.isDirty,
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(20, 16, 20, 20 + bottomInset),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: 12),
                decoration: BoxDecoration(
                  color: theme.dividerColor,
                  borderRadius: BorderRadius.circular(AppRadius.full),
                ),
              ),
            ),
            Text(isEdit ? 'Edit doctor' : 'Add doctor',
                style: AppTextStyles.headingLg),
            const SizedBox(height: AppSpacing.lg),

            // ---- Identity — everything the API requires lives here ----------
            _dropdown(
                _enforced('salutation') ? 'Salutation *' : 'Salutation',
                _salutation,
                const [
                  ('dr', 'Dr'),
                  ('mr', 'Mr'),
                  ('mrs', 'Mrs'),
                  ('miss', 'Miss'),
                ],
                (v) => setState(() {
                      _salutation = v;
                      _salutationError = null;
                    }),
                error: _salutationError),
            // No full-name field: first and last already carry it, and offering
            // both let the same doctor be recorded two ways.
            Row(children: [
              Expanded(child: _field('firstName', 'First name *')),
              const SizedBox(width: AppSpacing.md),
              Expanded(child: _field('lastName', 'Last name')),
            ]),
            _dropdown(
                'Practice type',
                _division,
                const [
                  ('human', 'Human medicine'),
                  ('veterinary', 'Veterinary medicine'),
                ],
                (v) => setState(() {
                      final next = v ?? 'human';
                      if (next != _division) {
                        _division = next;
                        _c('specialty').clear();
                        _specialtyIsCustom = false;
                      }
                    })),
            _specialtyField(),
            _field('qualification', 'Qualification'),
            _dropdown(
                'Gender',
                _gender,
                const [
                  ('male', 'Male'),
                  ('female', 'Female'),
                  ('other', 'Other'),
                ],
                (v) => setState(() => _gender = v)),
            Row(children: [
              // The asterisk follows what is actually enforced: a field left
              // empty on a doctor that predates the rule is not marked, because
              // saving will not insist on it. See `_grandfathered`.
              // Digits only: `TextInputType.phone` is a hint to the keyboard,
              // not a constraint on what can reach the field.
              Expanded(
                  child: _field('phone', 'Phone',
                      keyboard: TextInputType.phone,
                      caps: false,
                      formatters: const [PhoneInputFormatter()])),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                  child: _field('email', 'Email',
                      keyboard: TextInputType.emailAddress, caps: false)),
            ]),

            ExpansionTile(
              title: const Text('Address', style: AppTextStyles.headingSm),
              tilePadding: EdgeInsets.zero,
              childrenPadding: EdgeInsets.zero,
              children: [
                _locationTile(theme),
                const SizedBox(height: AppSpacing.md),
                _field('hospital', 'Hospital / clinic'),
                _field('address', 'Address'),
                _field('street1', 'Street address line 1'),
                _field('street2', 'Street address line 2'),
                _field('landmark', 'Landmark'),
                Row(children: [
                  Expanded(child: _field('taluk', 'Taluk')),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(child: _field('city', 'City')),
                ]),
                Row(children: [
                  Expanded(child: EditableAddressOptionField(controller: _c('district'), field: 'district', label: 'District', stateController: _c('state'), onChanged: (_) => _fromMap.remove('district'))),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(child: EditableAddressOptionField(controller: _c('state'), field: 'state', label: 'State', onChanged: (_) => _fromMap.remove('state'))),
                ]),
                _field('pincode', 'Pincode',
                    keyboard: TextInputType.number,
                    caps: false,
                    formatters: _pincodeFormatters),
              ],
            ),

            ExpansionTile(
              title:
                  const Text('Classification', style: AppTextStyles.headingSm),
              tilePadding: EdgeInsets.zero,
              childrenPadding: EdgeInsets.zero,
              children: [
                const SizedBox(height: AppSpacing.sm),
                const Text('Category', style: AppTextStyles.labelMd),
                const SizedBox(height: AppSpacing.sm),
                SegmentedButton<String>(
                  segments: const [
                    ButtonSegment(value: 'A', label: Text('A')),
                    ButtonSegment(value: 'B', label: Text('B')),
                    ButtonSegment(value: 'C', label: Text('C')),
                  ],
                  selected: {_tier},
                  onSelectionChanged: (s) => setState(() => _tier = s.first),
                ),
                const SizedBox(height: AppSpacing.md),
                // No separate Category control. Web has one "Category" and sends
                // it as both `tier` and `category`; two independent controls here
                // let them disagree, and the API's sync only fills a missing one
                // — it does not reconcile two supplied values.
                _dropdown(
                    'Doctor type',
                    _doctorType,
                    const [
                      ('prescriber', 'Prescriber'),
                      ('non_prescriber', 'Non-prescriber'),
                    ],
                    (v) => setState(() => _doctorType = v ?? 'prescriber')),
                // The Headquarter field used to sit here; territory answers for
                // it now. See the payload note above.
                TerritoryPicker(
                  value: _territoryId,
                  legacyName: _c('territory').text.trim().isEmpty
                      ? null
                      : _c('territory').text.trim(),
                  errorText: _territoryError,
                  onChanged: (id) => setState(() {
                    _territoryId = id;
                    _orgPlacement = null;
                    _territoryError = null;
                  }),
                ),
                const SizedBox(height: AppSpacing.md),
                ClientPlacementFields(
                  territoryId: _territoryId,
                  value: _orgPlacement,
                  deferred: !(ref.watch(permissionsProvider).valueOrNull ?? const PermissionState())
                      .can('doctors', AccessLevel.full),
                  onChanged: (value) => setState(() => _orgPlacement = value),
                ),
                const SizedBox(height: AppSpacing.md),
                _field('expectedBusiness', 'Expected business (₹/month)',
                    keyboard: TextInputType.number, caps: false),
                // Drives the celebrations/greetings feature.
                _dateTile('Birthday', _dob, (d) => _dob = d),
                _dateTile('Anniversary', _anniversary, (d) => _anniversary = d),
              ],
            ),

            if (_error != null) ...[
              const SizedBox(height: AppSpacing.md),
              Text(_error!,
                  style:
                      AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
            ],
            const SizedBox(height: AppSpacing.xl),
            FilledButton(
              onPressed: _saving ? null : _save,
              child: _saving
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                          strokeWidth: 2, color: Colors.white),
                    )
                  : Text(clientSaveLabel(ref, 'doctors')),
            ),
          ],
        ),
      ),
    );
  }
}
