/// Create/update field definitions for the generic module screen.
///
/// The 17 modules behind `OperationalModuleScreen` were read-only: search,
/// list, detail sheet, nothing else. Twelve of them have full CRUD on web, so
/// anything a rep needed to add had to wait for a desk.
///
/// Only modules whose payload is entirely scalar are described here. Schemes
/// (principalId + productIds + JSON conditions/benefits), batches and orders
/// (product relations, line items) and e-learning (content upload) need a real
/// relation picker; a generic text form would produce invalid payloads and
/// fail server-side validation, which is worse than staying read-only. Those
/// are listed in [modulesNeedingBespokeForms] so the gap stays visible rather
/// than looking like an oversight.
library;

import '../../shared/format_validators.dart';

enum ModuleFieldKind {
  text,
  multiline,
  number,
  integer,
  email,
  phone,
  boolean,
  choice,

  /// Territory name, chosen from `/territories` rather than typed.
  ///
  /// Web uses a searchable Select backed by the real territory list, so free
  /// text on mobile produced names that matched nothing on the web side.
  /// Falls back to a plain text field when the list cannot be fetched, so an
  /// offline rep is not blocked from saving.
  territory,
}

class ModuleField {
  const ModuleField({
    required this.key,
    required this.label,
    this.kind = ModuleFieldKind.text,
    this.required = false,
    this.choices = const [],
    this.defaultValue,
    this.section,
    this.minLength,
    this.validator,
    this.normalise,
    this.uppercase = false,
    this.hint,
  });

  final String key;
  final String label;
  final ModuleFieldKind kind;
  final bool required;

  /// `(wire value, display label)` pairs for [ModuleFieldKind.choice].
  final List<(String, String)> choices;
  final Object? defaultValue;

  /// Groups fields under a collapsible heading; null keeps them in the main body.
  final String? section;

  /// Mirrors the API's `z.string().min(n)` so the user is told before the
  /// request rather than after a 400.
  final int? minLength;

  /// Format check run on blur and again on save, returning an error message or
  /// null. Mirrors the per-field validation web runs on the same forms.
  final String? Function(String)? validator;

  /// Rewrites the typed value into the shape the column stores, before sending.
  ///
  /// Phone numbers are the case: the API normalises `+91 98765 43210` to ten
  /// digits on the way in, so sending the raw string means the value that comes
  /// back from the server is not the value the rep typed, with nothing on screen
  /// to explain the difference.
  final String Function(String)? normalise;

  /// Upper-cases as the user types. GST numbers are stored upper-case on web
  /// (`e.target.value.toUpperCase()`), so a lower-case entry on mobile would
  /// otherwise round-trip differently.
  final bool uppercase;

  /// Placeholder showing the expected shape, mirroring web's `placeholder`.
  final String? hint;
}

class ModuleFormSpec {
  const ModuleFormSpec({
    required this.endpoint,
    required this.singular,
    required this.fields,
    this.canDelete = false,
    this.hasLocation = false,
    this.locationRequired = false,
    this.deleteWarning,
  });

  /// Collection endpoint; update posts to `$endpoint/$id`.
  final String endpoint;
  final String singular;
  final List<ModuleField> fields;

  /// Whether the API exposes `DELETE $endpoint/$id`. Farms deliberately do not
  /// — the API has no delete route for them, and web offers no delete either.
  final bool canDelete;

  /// Extra consequence text shown in the delete confirmation, matching the
  /// warning web shows for the same record type.
  final String? deleteWarning;

  /// Adds a map picker writing `latitude`/`longitude`, as web's form does.
  ///
  /// Rendered **first**, above every other field, wherever it is present. It
  /// used to sit below them, where it was routinely scrolled past — and a
  /// record with no coordinates is invisible to `/tour-plan/nearby`, which
  /// needs both. Asking first also means the pin can fill in the address and
  /// city, turning two fields the rep types into two they check.
  final bool hasLocation;

  /// Whether saving is refused without a pin.
  ///
  /// Create only, on both platforms. A record entered before the map was
  /// mandatory has to stay editable without someone being made to guess where
  /// it is — that guess is worse than the blank it replaces.
  final bool locationRequired;
}

/// Modules that genuinely need a bespoke form, and why.
const modulesNeedingBespokeForms = <String, String>{
  // 'schemes', 'orders', 'secondary_orders', 'batches' and 'inventory' used
  // to be listed here. 'schemes' conditions/benefits are free-form JSON on
  // the API, but not in practice — web drives the shape from the scheme type,
  // modelled in `SchemeTypeFields`. 'orders'/'secondary_orders' need line
  // items, a stockist/chemist picker and a credit-limit check.
  // 'batches'/'inventory' need GRN, stock-adjust, product CRUD and a recall
  // workflow across five sub-views. 'org'/'territories'/'users' need a
  // parent-unit picker, a geofence map picker, and role/territory assignment
  // respectively. Each now has its own screen under `features/`.
  'elearning': 'needs content upload',
};

class ModuleForms {
  const ModuleForms._();

  static const _specs = <String, ModuleFormSpec>{
    'stockists': ModuleFormSpec(
      endpoint: '/stockists',
      singular: 'stockist',
      // DELETE /stockists/:id exists and is admin-only; the screen additionally
      // gates on `stockists: full`, which only admins hold by default.
      canDelete: true,
      deleteWarning:
          'All associated orders, inventory, and ledger entries will also be '
          'deleted. This cannot be undone.',
      hasLocation: true,
      // The map is required and drawn first, as on web. See `locationRequired`.
      locationRequired: true,
      // Address and city lead, because the pin above has just filled them in
      // and checking them is the natural next step. Identity follows.
      fields: [
        ModuleField(key: 'address', label: 'Street address', kind: ModuleFieldKind.multiline, minLength: 2, hint: 'Shop 12, Medical Market, MG Road'),
        ModuleField(key: 'city', label: 'City', minLength: 2, hint: 'Mumbai'),
        ModuleField(key: 'territory', label: 'Headquarter', kind: ModuleFieldKind.territory, required: true),
        ModuleField(key: 'name', label: 'Business name', required: true, minLength: 2, hint: 'M/s Sharma Medical Agencies'),
        // Web labels this "Contact person" but stores it as `contactName`, and
        // both its list column and detail drawer read `contactName`. Mobile
        // wrote `contactPerson`, so a contact entered here was invisible on web.
        ModuleField(key: 'contactName', label: 'Contact person', minLength: 2, hint: 'Rajesh Sharma'),
        ModuleField(key: 'ownerName', label: 'Owner name', minLength: 2, hint: 'Proprietor name'),
        // Ten digits, as the column stores them. The old hint carried a `+91-`
        // prefix, which the API then stripped back off — so two spellings of
        // one number both looked correct while only one survived the round trip.
        ModuleField(
          key: 'phone',
          label: 'Phone',
          kind: ModuleFieldKind.phone,
          validator: phoneError,
          normalise: normalisePhone,
          hint: '9876543210',
        ),
        ModuleField(
          key: 'phone2',
          label: 'Alternate phone',
          kind: ModuleFieldKind.phone,
          validator: phoneError,
          normalise: normalisePhone,
          hint: 'Optional',
        ),
        // Optional, and checked when given. A required email is a field people
        // fill with `na@na.com`, which is worse than blank because it looks like
        // an address.
        ModuleField(key: 'email', label: 'Email', kind: ModuleFieldKind.email, validator: emailError),
        // All three required: an order raised against this stockist needs the
        // GST number, and stocking schedule drugs needs the licences. The form
        // opens this section rather than leaving the requirement behind a
        // collapsed heading.
        ModuleField(
          key: 'gstNo',
          label: 'GST No.',
          section: 'Licences',
          validator: gstinError,
          uppercase: true,
          hint: '27AXXXX1234A1ZX',
        ),
        ModuleField(
          key: 'dlNo',
          label: 'Drug Licence No.',
          section: 'Licences',
          validator: drugLicenceError,
          uppercase: true,
          hint: 'MH/R/2024/001234',
        ),
        ModuleField(
          key: 'foodLicenseNo',
          label: 'Food Licence No. (FSSAI)',
          section: 'Licences',
          validator: foodLicenceError,
          hint: '10012345678901',
        ),
        ModuleField(key: 'creditLimit', label: 'Credit limit (₹)', kind: ModuleFieldKind.number, section: 'Credit terms', hint: 'e.g. 150000'),
        // Web offers these as a fixed Select rather than a free number, so the
        // terms stay comparable across stockists.
        ModuleField(
          key: 'creditDays',
          label: 'Credit days',
          kind: ModuleFieldKind.choice,
          section: 'Credit terms',
          defaultValue: '30',
          choices: [
            ('0', 'Cash / advance'),
            ('7', '7 days'),
            ('15', '15 days'),
            ('30', '30 days'),
            ('45', '45 days'),
            ('60', '60 days'),
            ('90', '90 days'),
          ],
        ),
      ],
    ),
    'farms': ModuleFormSpec(
      endpoint: '/farms',
      singular: 'farm',
      // `DELETE /farms/:id` now exists and is admin-only and soft, matching
      // chemists. Before it did, a farm that closed stayed in every visit
      // picker and tour-plan stop list with no way to retire it.
      canDelete: true,
      deleteWarning:
          'The farm is marked inactive and hidden from pickers. Visits already '
          'recorded against it are kept.',
      // The farm's own coordinates. Without this the form had no location
      // field at all, so `latitude`/`longitude` were null on every farm ever
      // created — which is why farms never appeared in location-based tour
      // planning, whose `/tour-plan/nearby` query requires both.
      hasLocation: true,
      // The map is required and drawn first, as on web and as for stockists.
      locationRequired: true,
      // Address and city lead, because the pin above has just filled them in
      // and checking them is the natural next step. Identity follows.
      fields: [
        ModuleField(key: 'address', label: 'Address', kind: ModuleFieldKind.multiline, minLength: 2),
        ModuleField(key: 'city', label: 'City', minLength: 2),
        ModuleField(key: 'territory', label: 'Headquarter', kind: ModuleFieldKind.territory, required: true),
        ModuleField(key: 'name', label: 'Farm name', required: true, minLength: 2),
        ModuleField(key: 'ownerName', label: 'Owner name', minLength: 2),
        ModuleField(key: 'contactPerson', label: 'Contact person', minLength: 2),
        ModuleField(
          key: 'phone',
          label: 'Phone',
          kind: ModuleFieldKind.phone,
          validator: phoneError,
          normalise: normalisePhone,
          hint: '9876543210',
        ),
        ModuleField(
          key: 'phone2',
          label: 'Alternate phone',
          kind: ModuleFieldKind.phone,
          validator: phoneError,
          normalise: normalisePhone,
          hint: 'Optional',
        ),
        ModuleField(key: 'email', label: 'Email', kind: ModuleFieldKind.email, validator: emailError),
        ModuleField(
          key: 'tier',
          label: 'Category',
          kind: ModuleFieldKind.choice,
          defaultValue: 'B',
          choices: [('A', 'Category A'), ('B', 'Category B'), ('C', 'Category C')],
        ),
        // These used to carry no validators at all, on the reasoning that web's
        // farm form did not validate them either and rejecting on mobile what
        // web accepted would strand records. Web validates them now — the gap
        // was closed on that side rather than copied onto this one.
        ModuleField(
          key: 'gstNo',
          label: 'GST No.',
          section: 'Licences',
          validator: gstinError,
          uppercase: true,
          hint: '27AXXXX1234A1ZX',
        ),
        ModuleField(
          key: 'drugLicenseNo',
          label: 'Drug Licence No.',
          section: 'Licences',
          validator: drugLicenceError,
          uppercase: true,
          hint: 'MH/R/2024/001234',
        ),
        ModuleField(
          key: 'foodLicenseNo',
          label: 'Food Licence No. (FSSAI)',
          section: 'Licences',
          validator: foodLicenceError,
          hint: '10012345678901',
        ),
      ],
    ),
    // Notices are served by the `dashboard` module id (AppModules maps
    // /notices → 'dashboard'), but the endpoint is /announcements.
    'dashboard': ModuleFormSpec(
      endpoint: '/announcements',
      singular: 'notice',
      canDelete: true,
      fields: [
        ModuleField(key: 'title', label: 'Title', required: true, minLength: 1),
        ModuleField(key: 'body', label: 'Notice', kind: ModuleFieldKind.multiline, required: true, minLength: 1),
        ModuleField(
          key: 'audience',
          label: 'Audience',
          kind: ModuleFieldKind.choice,
          defaultValue: 'all',
          choices: [('all', 'Everyone'), ('managers', 'Managers only'), ('mrs', 'Field reps only')],
        ),
        ModuleField(key: 'pinned', label: 'Pin to top', kind: ModuleFieldKind.boolean, defaultValue: false),
        ModuleField(key: 'isPublished', label: 'Publish now', kind: ModuleFieldKind.boolean, defaultValue: true),
      ],
    ),
  };

  static ModuleFormSpec? forModule(String moduleId) => _specs[moduleId];

  /// Why a module has no form, for surfacing in the UI instead of silence.
  static String? bespokeReason(String moduleId) => modulesNeedingBespokeForms[moduleId];
}
