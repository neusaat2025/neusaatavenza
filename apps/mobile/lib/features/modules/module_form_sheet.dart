import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/api/field_day_api.dart';
import '../../core/api/client_changes.dart';
import '../../core/navigation/module_form_spec.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/format_validators.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/location_picker.dart';
import '../../shared/widgets/territory_picker.dart';
import '../../shared/widgets/client_placement_fields.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Whether a value resolved from the map should replace what is in the field.
///
/// Yes when the field is empty, and yes when the map itself put the current
/// value there. No when a person typed it.
///
/// The map is the first field on a form that declares one, so on a create it
/// fills the address and city before anyone types. Without the second clause —
/// the old rule was simply "fill only when blank" — moving the pin would leave
/// the *first* pin's address sitting under the *second* pin's coordinates,
/// which is the exact mismatch a pin exists to prevent. Without the third, a
/// carefully typed shop number would be wiped out by a nudge of the marker.
bool shouldReplaceWithResolved({required String current, required bool wasMapWritten}) =>
    current.trim().isEmpty || wasMapWritten;

/// The fields on an existing record that were already empty when it loaded.
///
/// A field's rules can be tightened after records exist. A stockist created
/// before GST was required has none, and demanding one before its address can
/// be corrected means the address stays wrong — the rep fixing a phone number
/// in the field is rarely the person who can go and find a licence number.
///
/// So: you cannot remove a value that is there, and you cannot be made to
/// invent one that is not. This mirrors the API, whose update schemas are
/// `.partial()` for the same reason; a form that blocks where the API would
/// have accepted is a form inventing a rule of its own.
///
/// Empty for a create, where nothing is grandfathered.
Set<String> grandfatheredKeys(
  ModuleFormSpec spec,
  Map<String, dynamic>? initial, {
  required bool isEdit,
}) {
  if (!isEdit) return const {};
  return {
    for (final field in spec.fields)
      if (field.kind == ModuleFieldKind.territory
          ? (initial?['territoryId']?.toString() ?? '').isEmpty
          : (initial?[field.key]?.toString() ?? '').trim().isEmpty)
        field.key,
  };
}

/// Create/edit form built from a [ModuleFormSpec].
///
/// One form serves every module that has a spec, so adding CRUD to another
/// module is a spec entry rather than a new screen.
class ModuleFormSheet extends ConsumerStatefulWidget {
  const ModuleFormSheet({
    required this.spec,
    this.initial,
    this.onSaved,
    super.key,
  });

  final ModuleFormSpec spec;

  /// Existing record for edit; null creates.
  final Map<String, dynamic>? initial;
  final VoidCallback? onSaved;

  @override
  ConsumerState<ModuleFormSheet> createState() => _ModuleFormSheetState();
}

class _ModuleFormSheetState extends ConsumerState<ModuleFormSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [
              // Maps are mutated in place, so `==` would always hold. Sorted so
              // insertion order cannot read as a change.
              (_choice.entries.map((e) => '${e.key}=${e.value}').toList()..sort()).join('|'),
              (_bool.entries.map((e) => '${e.key}=${e.value}').toList()..sort()).join('|'),
              _lat, _lng, _territoryId, _orgPlacement.toString(),
            ]);


  final _text = <String, TextEditingController>{};
  final _choice = <String, String>{};
  final _bool = <String, bool>{};

  /// Per-field format errors, shown under the input as web does.
  final _fieldErrors = <String, String>{};
  bool _saving = false;
  String? _error;

  double? _lat;
  double? _lng;
  String? _locationAddress;

  /// Which of address and city the map filled in, rather than a person.
  ///
  /// The map is the first field now, so on a create it fills both before anyone
  /// types. If a later pin move then refused to touch them — the old rule was
  /// "fill only when blank" — the record would keep the address of the *first*
  /// pin while carrying the coordinates of the second, which is exactly the
  /// mismatch the pin exists to prevent. A map-written value is replaced by the
  /// next pin; a hand-typed one never is.
  final _fromMap = <String>{};

  /// See [grandfatheredKeys]. Taken once, from the record as loaded, so it
  /// cannot shift under the rep as they type.
  late final Set<String> _grandfathered =
      grandfatheredKeys(widget.spec, widget.initial, isEdit: _isEdit);

  /// Sections holding a field the last save attempt complained about.
  ///
  /// Licences are required for a stockist and live behind a collapsed heading.
  /// "Required: GST No." pointing at a closed section is a dead end, so a
  /// section with an error opens itself.
  final _forceOpenSections = <String>{};

  /// The chosen `Territory.id`.
  ///
  /// Was a list of territory *names* fetched here and rendered as a dropdown
  /// that fell back to free text on failure. TerritoryPicker owns the lookup
  /// now, through a shared provider, so every form gets the same list and the
  /// same scoping.
  String? _territoryId;
  Map<String, dynamic>? _orgPlacement;
  int _locationRadius = 100;

  bool get _isEdit => widget.initial?['id'] != null;

  @override
  void initState() {
    super.initState();
    final initial = widget.initial;
    for (final field in widget.spec.fields) {
      final existing = initial?[field.key];
      switch (field.kind) {
        case ModuleFieldKind.boolean:
          _bool[field.key] = existing is bool ? existing : (field.defaultValue as bool? ?? false);
        case ModuleFieldKind.choice:
          final value = existing?.toString();
          _choice[field.key] = (value != null && value.isNotEmpty)
              ? value
              : (field.defaultValue as String? ?? field.choices.first.$1);
        default:
          _text[field.key] = TextEditingController(text: existing?.toString() ?? '');
      }
    }
    if (widget.spec.hasLocation) {
      _lat = (initial?['latitude'] as num?)?.toDouble();
      _lng = (initial?['longitude'] as num?)?.toDouble();
      _locationRadius = (initial?['geofenceRadiusMeters'] as num?)?.toInt() ?? (_isEdit ? 300 : (widget.spec.endpoint == '/stockists' ? 200 : 100));
    }
    _territoryId = initial?['territoryId']?.toString();
    if (_territoryId?.isEmpty ?? false) _territoryId = null;
    _orgPlacement = initial?['orgPlacement'] is Map
        ? Map<String, dynamic>.from(initial!['orgPlacement'] as Map)
        : null;
  }

  /// Whether this field must be filled in before saving is allowed.
  bool _enforced(String key) => !_grandfathered.contains(key);

  @override
  void dispose() {
    for (final controller in _text.values) {
      controller.dispose();
    }
    super.dispose();
  }

  /// Client type for the company's default radius: `/stockists` → `stockist`.
  String get _clientKind {
    final name = widget.spec.endpoint.replaceAll('/', '');
    return name.endsWith('s') ? name.substring(0, name.length - 1) : name;
  }

  Future<void> _openLocationPicker() async {
    final rules = ref.read(fieldDayConfigProvider).valueOrNull?.clientLocation ?? const ClientLocationRules();
    final picked = await LocationPickerScreen.show(
      context,
      minRadius: 25,
      maxRadius: 5000,
      defaultRadius: rules.defaultFor(_clientKind),
      radiusEditable: rules.radiusEditable,
      initial: _lat == null || _lng == null
          ? null
          : PickedLocation(latitude: _lat!, longitude: _lng!, address: _locationAddress, radiusMeters: _locationRadius),
    );
    if (picked == null || !mounted) return;
    setState(() {
      _lat = picked.latitude;
      _lng = picked.longitude;
      _locationAddress = picked.address;
      _locationRadius = picked.radiusMeters;
      _fieldErrors.remove(_locationKey);
      // Same as web: the pin fills a field that is blank *or* that the pin
      // filled last time, and never one a person typed into. See [_fromMap].
      _applyResolved('address', picked.address);
      _applyResolved('city', picked.city);
    });
  }

  /// Key used for the map's own error, which belongs to no [ModuleField].
  static const _locationKey = r'$location';

  void _applyResolved(String key, String? value) {
    if (value == null || value.isEmpty) return;
    final controller = _text[key];
    if (controller == null) return;
    final replace = shouldReplaceWithResolved(
      current: controller.text,
      wasMapWritten: _fromMap.contains(key),
    );
    if (!replace) return;
    controller.text = value;
    _fromMap.add(key);
  }

  Map<String, dynamic>? _buildPayload() {
    final missing = <String>[];
    // Field keys, alongside the labels in `missing`, so a section holding one
    // can be opened rather than the rep being told about a field they cannot
    // see.
    final missingKeys = <String>{};
    final payload = <String, dynamic>{};
    final formatErrors = <String, String>{};

    for (final field in widget.spec.fields) {
      // Format checks run on every text-ish field before anything is sent, so
      // a bad licence number is reported here rather than as an opaque 400.
      final validator = field.validator;
      if (validator != null) {
        final message = validator(_text[field.key]?.text ?? '');
        if (message != null) formatErrors[field.key] = message;
      }
      switch (field.kind) {
        case ModuleFieldKind.territory:
          // Sent as `territoryId`. The legacy `territory` name is deliberately
          // not sent: the API resolves the id against the master and writes the
          // master's own spelling into that column.
          if (_territoryId == null || _territoryId!.isEmpty) {
            if (_enforced(field.key)) {
              missing.add(field.label);
              missingKeys.add(field.key);
              formatErrors[field.key] = 'Pick a Headquarter from the list.';
            }
            continue;
          }
          payload['territoryId'] = _territoryId;
        case ModuleFieldKind.boolean:
          payload[field.key] = _bool[field.key] ?? false;
        case ModuleFieldKind.choice:
          payload[field.key] = _choice[field.key];
        case ModuleFieldKind.number:
        case ModuleFieldKind.integer:
          final raw = _text[field.key]!.text.trim();
          if (raw.isEmpty) {
            if (field.required && _enforced(field.key)) {
              missing.add(field.label);
              missingKeys.add(field.key);
            }
            continue;
          }
          final parsed = double.tryParse(raw);
          if (parsed == null) {
            missing.add('${field.label} (must be a number)');
            missingKeys.add(field.key);
            continue;
          }
          payload[field.key] = field.kind == ModuleFieldKind.integer ? parsed.toInt() : parsed;
        default:
          // Normalised first, so the length check and the payload both see the
          // value that will actually be stored — a `+91 ` prefix is not four
          // characters of phone number.
          final typed = _text[field.key]!.text.trim();
          final raw = field.normalise?.call(typed) ?? typed;
          // Check the API's own min-length here so the user is told which
          // field is short, instead of getting an opaque 400.
          if (raw.length < (field.minLength ?? (field.required ? 1 : 0))) {
            if (field.required && _enforced(field.key)) {
              missing.add(field.label);
              missingKeys.add(field.key);
            }
            continue;
          }
          if (raw.isNotEmpty) payload[field.key] = raw;
      }
    }

    if (widget.spec.hasLocation) {
      final pinned = _lat != null && _lng != null;
      if (pinned) {
        payload['latitude'] = _lat;
        payload['longitude'] = _lng;
        payload['geofenceRadiusMeters'] = _locationRadius;
      } else if (widget.spec.locationRequired && !_isEdit) {
        // Create only. A record entered before the pin was mandatory stays
        // editable without someone being made to guess where it is.
        missing.add('Pin location on map');
        formatErrors[_locationKey] = 'Pin the ${widget.spec.singular} on the map before saving.';
      }
    }
    if (widget.spec.fields.any((field) => field.kind == ModuleFieldKind.territory)) {
      payload['orgPlacement'] = _orgPlacement;
    }

    setState(() {
      _fieldErrors
        ..clear()
        ..addAll(formatErrors);
      // Open any collapsed section holding something to fix, so the message
      // names a field the rep can actually reach.
      _forceOpenSections
        ..clear()
        ..addAll(widget.spec.fields
            .where((f) => f.section != null &&
                (missingKeys.contains(f.key) || formatErrors.containsKey(f.key)))
            .map((f) => f.section!));
      _error = missing.isEmpty ? null : 'Required: ${missing.join(', ')}';
    });
    if (missing.isNotEmpty || formatErrors.isNotEmpty) return null;
    return payload;
  }

  Future<void> _save() async {
    final payload = _buildPayload();
    if (payload == null) return;

    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final dio = ref.read(apiClientProvider);
      final id = widget.initial?['id']?.toString();
      final module = widget.spec.endpoint.replaceAll('/', '');
      if (clientModules.contains(module)) {
        final result = await submitClientWrite(ref, module, payload, id: id);
        if (!mounted) return;
        if (!showClientWriteReceipt(context, result)) widget.onSaved?.call();
        Navigator.of(context).pop(true);
        return;
      }
      if (id != null) {
        await dio.patch<dynamic>('${widget.spec.endpoint}/$id', data: payload);
      } else {
        await dio.post<dynamic>(widget.spec.endpoint, data: payload);
      }
      if (mounted) {
        widget.onSaved?.call();
        Navigator.of(context).pop(true);
      }
    } on DioException catch (error) {
      if (!mounted) return;
      final status = error.response?.statusCode;
      setState(() => _error = switch (status) {
            // The RBAC matrix is enforced server-side now, so this is a real
            // and expected outcome rather than an unexplained failure.
            403 => 'You do not have permission to change ${widget.spec.singular}s.',
            400 || 422 => 'Some details were rejected. Check the fields and try again.',
            _ => 'Could not save${status == null ? '' : ' ($status)'}. Try again.',
          });
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Widget _input(ModuleField field) {
    switch (field.kind) {
      case ModuleFieldKind.boolean:
        return SwitchListTile.adaptive(
          contentPadding: EdgeInsets.zero,
          value: _bool[field.key] ?? false,
          onChanged: (v) => setState(() => _bool[field.key] = v),
          title: Text(field.label, style: AppTextStyles.labelMd),
        );
      case ModuleFieldKind.choice:
        return Padding(
          padding: const EdgeInsets.only(bottom: AppSpacing.md),
          child: DropdownButtonFormField<String>(
            initialValue: _choice[field.key],
            decoration: InputDecoration(labelText: field.label),
            items: [
              for (final (value, label) in field.choices)
                DropdownMenuItem(value: value, child: Text(label)),
            ],
            onChanged: (v) => setState(() => _choice[field.key] = v ?? field.choices.first.$1),
          ),
        );
      case ModuleFieldKind.territory:
        // The id, not the name, and no free-text fallback. The old dropdown
        // degraded to a plain text field whenever the lookup was slow or
        // failed, so a bad network was enough to put an unmatchable territory
        // on a record. It also offered "— None —"; territory is required now.
        return Column(
          children: [
            TerritoryPicker(
              label: field.label,
              value: _territoryId,
              legacyName: _text[field.key]?.text.trim().isEmpty ?? true
                  ? null
                  : _text[field.key]!.text.trim(),
              errorText: _fieldErrors[field.key],
              onChanged: (id) => setState(() {
                _territoryId = id;
                _orgPlacement = null;
                _fieldErrors.remove(field.key);
              }),
            ),
            const SizedBox(height: AppSpacing.md),
            ClientPlacementFields(
              territoryId: _territoryId,
              value: _orgPlacement,
              deferred: !(ref.watch(permissionsProvider).valueOrNull ?? const PermissionState())
                  .can(widget.spec.endpoint.replaceFirst('/', ''), AccessLevel.full),
              onChanged: (value) => setState(() => _orgPlacement = value),
            ),
            const SizedBox(height: AppSpacing.md),
          ],
        );
      default:
        return _textInput(field);
    }
  }

  Widget _textInput(ModuleField field, {String? helper}) {
    final multiline = field.kind == ModuleFieldKind.multiline;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: TextField(
        controller: _text[field.key],
        maxLines: multiline ? 3 : 1,
        keyboardType: switch (field.kind) {
          ModuleFieldKind.number => const TextInputType.numberWithOptions(decimal: true),
          ModuleFieldKind.integer => TextInputType.number,
          ModuleFieldKind.email => TextInputType.emailAddress,
          ModuleFieldKind.phone => TextInputType.phone,
          ModuleFieldKind.multiline => TextInputType.multiline,
          _ => TextInputType.text,
        },
        textCapitalization: switch (field.kind) {
          ModuleFieldKind.email || ModuleFieldKind.phone || ModuleFieldKind.number ||
          ModuleFieldKind.integer => TextCapitalization.none,
          ModuleFieldKind.multiline => TextCapitalization.sentences,
          _ => TextCapitalization.words,
        },
        // A phone field takes digits and nothing else. `TextInputType.phone` is
        // only a hint to the keyboard — most Android keyboards still offer `+`,
        // `-` and a space on it, and a hardware keyboard offers everything — so
        // the rule is enforced here rather than suggested.
        inputFormatters: field.kind == ModuleFieldKind.phone
            ? const [PhoneInputFormatter()]
            : field.uppercase
                ? const [UpperCaseTextFormatter()]
                : null,
        // Clear a stale format error as soon as the value changes, matching
        // web, which clears on change and re-checks on blur. Typing also takes
        // the field out of [_fromMap]: once a person has edited it, the next
        // pin must not overwrite what they wrote.
        onChanged: (_) {
          final wasMapWritten = _fromMap.remove(field.key);
          if (_fieldErrors.containsKey(field.key)) {
            setState(() => _fieldErrors.remove(field.key));
          } else if (wasMapWritten) {
            setState(() {});
          }
        },
        onEditingComplete: field.validator == null
            ? null
            : () {
                final message = field.validator!(_text[field.key]!.text);
                setState(() {
                  if (message == null) {
                    _fieldErrors.remove(field.key);
                  } else {
                    _fieldErrors[field.key] = message;
                  }
                });
                FocusScope.of(context).nextFocus();
              },
        decoration: InputDecoration(
          // The asterisk follows what is actually enforced: a field left empty
          // on a record that predates the rule is not marked, because the form
          // will not insist on it. See `_grandfathered`.
          labelText: field.required && _enforced(field.key) ? '${field.label} *' : field.label,
          hintText: field.hint,
          helperText: helper,
          errorText: _fieldErrors[field.key],
        ),
      ),
    );
  }

  /// Map row shown when the spec declares a location, mirroring web's picker.
  ///
  /// Drawn above every other field. It used to sit underneath them, where it
  /// was routinely scrolled past — and a record with no coordinates never
  /// appears in `/tour-plan/nearby`, which needs both. First also means the pin
  /// can fill in the address and city below it.
  Widget _locationField() {
    final hasPin = _lat != null && _lng != null;
    final required = widget.spec.locationRequired && !_isEdit;
    final error = _fieldErrors[_locationKey];
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          OutlinedButton.icon(
            onPressed: _openLocationPicker,
            icon: Icon(hasPin ? Icons.edit_location_alt_outlined : Icons.map_outlined),
            style: error == null
                ? null
                : OutlinedButton.styleFrom(
                    side: const BorderSide(color: AppColors.danger),
                    foregroundColor: AppColors.danger,
                  ),
            label: Text(
              hasPin
                  ? 'Change location on map'
                  : 'Pin location on map${required ? ' *' : ''}',
            ),
          ),
          const SizedBox(height: AppSpacing.xs),
          Text(
            error ??
                (hasPin
                    ? '📍 ${_lat!.toStringAsFixed(6)}, ${_lng!.toStringAsFixed(6)} — the address and city below are filled in from here, and stay editable.'
                    : 'Search or drop a pin. The address and city below fill in from it.'),
            style: AppTextStyles.bodySm.copyWith(
              color: error == null ? scheme.onSurfaceVariant : AppColors.danger,
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final bottomInset = sheetBottomInset(context);
    final main = widget.spec.fields.where((f) => f.section == null).toList();
    final sections = <String, List<ModuleField>>{};
    for (final field in widget.spec.fields.where((f) => f.section != null)) {
      sections.putIfAbsent(field.section!, () => []).add(field);
    }

    return UnsavedChangesGuard(
        controllers: _text.values,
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
            Text(
              '${_isEdit ? 'Edit' : 'Add'} ${widget.spec.singular}',
              style: AppTextStyles.headingLg,
            ),
            const SizedBox(height: AppSpacing.lg),
            if (widget.spec.hasLocation) _locationField(),
            for (final field in main) _input(field),
            for (final entry in sections.entries)
              ExpansionTile(
                // A section holding a required field starts open, and one
                // holding an error is forced open — the key changes so the
                // tile rebuilds and `initiallyExpanded` is read again. Telling
                // someone a field is required while it sits behind a collapsed
                // heading is a dead end.
                key: ValueKey('${entry.key}:${_forceOpenSections.contains(entry.key)}'),
                initiallyExpanded: _forceOpenSections.contains(entry.key) ||
                    entry.value.any((f) => f.required),
                title: Text(entry.key, style: AppTextStyles.headingSm),
                tilePadding: EdgeInsets.zero,
                childrenPadding: EdgeInsets.zero,
                children: [for (final field in entry.value) _input(field)],
              ),
            if (_error != null) ...[
              const SizedBox(height: AppSpacing.md),
              Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
            ],
            const SizedBox(height: AppSpacing.xl),
            FilledButton(
              onPressed: _saving ? null : _save,
              child: _saving
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : Text(clientModules.contains(widget.spec.endpoint.replaceAll('/', '')) ? clientSaveLabel(ref, widget.spec.endpoint.replaceAll('/', '')) : _isEdit ? 'Save changes' : 'Add ${widget.spec.singular}'),
            ),
          ],
        ),
      ),
      );
  }
}

/// Upper-cases as the user types, so GST numbers are stored the way web stores
/// them (`e.target.value.toUpperCase()`) rather than however they were typed.
class UpperCaseTextFormatter extends TextInputFormatter {
  const UpperCaseTextFormatter();

  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    // Same length, so the existing selection stays valid.
    return newValue.copyWith(text: newValue.text.toUpperCase());
  }
}
