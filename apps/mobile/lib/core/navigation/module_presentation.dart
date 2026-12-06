import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../features/ai/explain/explain_facts.dart';
import '../../features/ai/explain/explain_request.dart';
import '../theme/tokens.dart';
import 'app_module.dart';

enum AdaptiveArchetype { directory, workflow, analytics, map, learning, records }

/// A nested collection on a record — order lines, territory members, a course's
/// modules. Rendered as its own section in the detail sheet.
class ModuleCollection {
  const ModuleCollection({required this.key, required this.rows});

  /// The field name on the parent record, e.g. `items`, `members`.
  final String key;

  /// Always a list, even for a single nested object, so the sheet has one
  /// rendering path.
  final List<Map<String, dynamic>> rows;
}

/// A single figure in a module's quick-status strip.
class ModuleQuickStat {
  const ModuleQuickStat({
    required this.label,
    required this.compute,
    this.icon = Icons.insights_outlined,
    this.tone,
  });

  final String label;

  /// Derived from the rows already on screen — a strip must never cost a
  /// request, or it becomes a reason for the list to be slow.
  final ModuleStatValue Function(List<Map<String, dynamic>> rows) compute;

  final IconData icon;

  /// Null means "use the module accent". A stat that signals a problem
  /// overrides it — see [_stockistNearLimit].
  final Color? tone;
}

class ModuleStatValue {
  const ModuleStatValue(this.display, {this.warn = false});
  final String display;

  /// Renders in the warning colour. Reserved for figures that mean someone
  /// has to do something, not merely non-zero ones.
  final bool warn;
}

num _num(Object? value) => value is num ? value : num.tryParse(value?.toString() ?? '') ?? 0;

String _compactInr(num value) {
  if (value >= 10000000) return '₹${(value / 10000000).toStringAsFixed(1)}Cr';
  if (value >= 100000) return '₹${(value / 100000).toStringAsFixed(1)}L';
  if (value >= 1000) return '₹${(value / 1000).toStringAsFixed(0)}K';
  return '₹${value.toStringAsFixed(0)}';
}

ModuleStatValue _countAll(List<Map<String, dynamic>> rows) => ModuleStatValue('${rows.length}');

ModuleStatValue _distinctCities(List<Map<String, dynamic>> rows) => ModuleStatValue(
      '${rows.map((r) => r['city']?.toString().trim()).where((c) => c != null && c.isNotEmpty).toSet().length}',
    );

ModuleStatValue _outstandingTotal(List<Map<String, dynamic>> rows) {
  final total = rows.fold<num>(0, (sum, r) => sum + _num(r['outstandingBalance']));
  return ModuleStatValue(_compactInr(total), warn: total > 0);
}

/// Stockists at or above 80% of their credit limit — the figure web flags,
/// and the one that decides whether a rep can take another order today.
ModuleStatValue _stockistNearLimit(List<Map<String, dynamic>> rows) {
  final count = rows.where((r) {
    final limit = _num(r['creditLimit']);
    if (limit <= 0) return false;
    return _num(r['outstandingBalance']) / limit >= 0.8;
  }).length;
  return ModuleStatValue('$count', warn: count > 0);
}

/// Preset windows for [ModulePresentationSpec.dateFilterKey].
enum ModuleDateRange {
  today('Today', 1),
  week('7 days', 7),
  month('30 days', 30),
  all('All', null);

  const ModuleDateRange(this.label, this.days);
  final String label;

  /// Null means no lower bound.
  final int? days;

  /// Whether [value] — an ISO timestamp from the row — falls inside the window.
  ///
  /// An unparseable or absent date is kept rather than dropped: hiding a row
  /// because its timestamp is malformed would make records disappear with no
  /// explanation, which is worse than showing one that is slightly out of range.
  bool includes(Object? value, {DateTime? now}) {
    if (days == null) return true;
    final parsed = DateTime.tryParse(value?.toString() ?? '');
    if (parsed == null) return true;
    final reference = now ?? DateTime.now();
    final cutoff = DateTime(reference.year, reference.month, reference.day)
        .subtract(Duration(days: days! - 1));
    return !parsed.isBefore(cutoff);
  }
}

ModuleStatValue _orderValueTotal(List<Map<String, dynamic>> rows) =>
    ModuleStatValue(_compactInr(rows.fold<num>(0, (sum, r) => sum + _num(r['totalValue']))));

/// Orders still in draft — booked but not confirmed, so they are the ones a
/// rep can still lose.
ModuleStatValue _draftOrders(List<Map<String, dynamic>> rows) {
  final count = rows.where((r) => r['status']?.toString() == 'draft').length;
  return ModuleStatValue('$count', warn: count > 0);
}

ModuleStatValue _distinctChemists(List<Map<String, dynamic>> rows) => ModuleStatValue(
      '${rows.map((r) => r['chemistId'] ?? r['chemist']?['id']).where((id) => id != null).toSet().length}',
    );

/// Declares that a module can have its figures narrated, and how.
///
/// The module supplies [basis] and [facts]; the model supplies only prose. That
/// split is the whole point — [facts] is built from rows the API already
/// returned to this user, so the explanation cannot reach past what the screen
/// itself was allowed to show, and no KPI is recomputed on the phone.
class ModuleExplainSpec {
  const ModuleExplainSpec({
    required this.kind,
    required this.title,
    required this.basis,
    required this.facts,
  });

  final ExplainKind kind;

  /// Sheet heading. Names what it explains, not the technology behind it.
  final String title;

  /// Provenance line — "This period's territory analytics".
  final String basis;

  /// Selects and formats the already-loaded rows. Returning an empty map means
  /// there is nothing worth explaining, and the action stays hidden.
  final Map<String, Object?> Function(List<Map<String, dynamic>> rows) facts;
}

class ModulePresentationSpec {
  const ModulePresentationSpec({
    required this.archetype,
    required this.titleKeys,
    required this.subtitleKeys,
    this.detailKeys = const [],
    this.detailLabels = const {},
    this.currencyKeys = const {},
    this.statusKey = 'status',
    this.accent = AppColors.brand500,
    this.quickStats = const [],
    this.filterKey,
    this.dateFilterKey,
    this.explain,
  });

  final AdaptiveArchetype archetype;
  final List<String> titleKeys;
  final List<String> subtitleKeys;
  final List<String> detailKeys;

  /// Field labels this module wants spelled a particular way.
  ///
  /// The generic fallback splits a camelCase key into words, which is right for
  /// `contactName` and wrong for every abbreviation and unit: `dlNo` became
  /// "Dl No", `gstNo` "Gst No", and `phone2` stayed "Phone2" because the split
  /// only fires between letters. A rep reading "Dl No" has to work out that it
  /// means the drug licence. Only the keys that need it appear here; the rest
  /// keep the fallback.
  final Map<String, String> detailLabels;

  /// Keys holding rupee amounts.
  ///
  /// A `num` was rendered with `toString()`, so a fifty-thousand credit limit
  /// read "50000.0" — the trailing `.0` of a double and no currency at all.
  /// These render as grouped rupees instead.
  final Set<String> currencyKeys;

  final String statusKey;
  final Color accent;

  /// Headline figures shown above the list, computed from the loaded rows.
  ///
  /// Declared per module rather than hardcoded in the screen, because "quick
  /// status" means something different for each — outstanding credit for a
  /// stockist, coverage for a territory. Empty means no strip, which is the
  /// default for modules where a summary would be noise.
  final List<ModuleQuickStat> quickStats;

  /// Row key offered as a chip filter above the list — `city` for a stockist.
  ///
  /// Options are the distinct values present in the loaded rows, so a module
  /// gains a working filter by naming a key rather than by growing a bespoke
  /// screen. Null means no filter row, which stays the default.
  final String? filterKey;

  /// Opt-in "explain these figures" action. Null — the default — means the
  /// module shows no AI affordance at all.
  ///
  /// Opt-in per module rather than on by default: an explanation is only worth
  /// offering where the screen shows figures that reward comparison. On a plain
  /// directory it would be a button that produces a paraphrase of a list.
  final ModuleExplainSpec? explain;

  /// Row key holding an ISO timestamp. When set, the screen offers preset date
  /// ranges above the list.
  ///
  /// Presets rather than a from/to pair: two date pickers on a phone is four
  /// taps before anything happens, and "last 7 days" is what a rep actually
  /// wants. Null means no date row.
  final String? dateFilterKey;

  static const _specs = <String, ModulePresentationSpec>{
    // Ordered to match the columns and drawer web shows for a stockist. The
    // previous list named `contactPerson` (web reads `contactName`) and
    // `status` (the API returns `isActive`), so the two keys meant to lead the
    // sheet were both dead and the credit/order figures web leads with were
    // left to the unordered tail.
    'stockists': ModulePresentationSpec(
      archetype: AdaptiveArchetype.directory,
      titleKeys: ['name', 'firmName', 'code'],
      subtitleKeys: ['placementPath', 'phone'],
      detailKeys: [
        'code', 'contactName', 'ownerName', 'phone', 'phone2', 'email',
        'address', 'city', 'territory',
        'dlNo', 'gstNo', 'foodLicenseNo',
        'creditDays', 'orderCount',
      ],
      // Credit limit and outstanding balance are deliberately absent above:
      // they are shown together in the credit panel, where the headroom between
      // them is the number that decides whether a rep can book another order.
      // As two unrelated cells in the field grid they said nothing.
      detailLabels: {
        'code': 'Stockist code',
        'contactName': 'Contact',
        'ownerName': 'Owner',
        'phone2': 'Alternate phone',
        'dlNo': 'Drug Licence No.',
        'gstNo': 'GST No.',
        'foodLicenseNo': 'Food Licence No.',
        'creditDays': 'Credit days',
        'orderCount': 'Orders placed',
      },
      accent: AppColors.info,
      quickStats: [
        ModuleQuickStat(label: 'Stockists', compute: _countAll, icon: Icons.store_outlined),
        ModuleQuickStat(label: 'Cities', compute: _distinctCities, icon: Icons.location_city_outlined),
        ModuleQuickStat(label: 'Outstanding', compute: _outstandingTotal, icon: Icons.account_balance_wallet_outlined),
        ModuleQuickStat(label: 'Near limit', compute: _stockistNearLimit, icon: Icons.warning_amber_outlined),
      ],
      filterKey: 'city',
    ),
    // `animalCount` was never a field on the farm endpoint; tier is what web
    // badges each farm with.
    'farms': ModulePresentationSpec(
      archetype: AdaptiveArchetype.directory,
      titleKeys: ['name', 'farmName', 'code'],
      subtitleKeys: ['placementPath', 'ownerName'],
      detailKeys: [
        'code', 'ownerName', 'contactPerson', 'phone', 'phone2', 'email',
        'address', 'city', 'territory',
        'gstNo', 'drugLicenseNo', 'foodLicenseNo',
        'visitCount',
      ],
      // `tier` is the header badge (statusKey below) and `isActive` becomes an
      // Inactive badge, so neither is repeated as a field.
      detailLabels: {
        'code': 'Farm code',
        'ownerName': 'Owner',
        'contactPerson': 'Contact person',
        'phone2': 'Alternate phone',
        'gstNo': 'GST No.',
        'drugLicenseNo': 'Drug Licence No.',
        'foodLicenseNo': 'Food Licence No.',
        'visitCount': 'Visits logged',
      },
      statusKey: 'tier',
      accent: AppColors.success,
    ),
    // `/orders` now has its own screen (`features/orders/orders_screen.dart`),
    // so this only backs a fallback rendering. It was never accurate: the
    // primary-order endpoint has no `orderNumber`, `customerName`, or `total` —
    // it returns `stockist`, `orderDate`, `totalValue`/`totalValueWithGst`,
    // and `status`.
    // Secondary orders are chemist-facing; the primary-order spec above is
    // stockist-facing, so the titles and figures deliberately differ.
    'secondary_orders': ModulePresentationSpec(
      archetype: AdaptiveArchetype.workflow,
      titleKeys: ['chemistName', 'invoiceNo', 'id'],
      subtitleKeys: ['orderDate', 'status', 'totalValue'],
      detailKeys: [
        'orderDate', 'invoiceNo', 'chemistName', 'stockistName', 'repName',
        'totalValue', 'totalGst', 'status', 'deliveryDate', 'schemeName', 'notes',
      ],
      accent: AppColors.sales500,
      quickStats: [
        ModuleQuickStat(label: 'Orders', compute: _countAll, icon: Icons.shopping_bag_outlined),
        ModuleQuickStat(label: 'Chemists', compute: _distinctChemists, icon: Icons.storefront_outlined),
        ModuleQuickStat(label: 'Value', compute: _orderValueTotal, icon: Icons.currency_rupee),
        ModuleQuickStat(label: 'Draft', compute: _draftOrders, icon: Icons.edit_note_outlined),
      ],
      filterKey: 'status',
      dateFilterKey: 'orderDate',
    ),
    'orders': ModulePresentationSpec(
      archetype: AdaptiveArchetype.workflow,
      titleKeys: ['stockistName', 'invoiceNo', 'id'],
      subtitleKeys: ['orderDate', 'status', 'totalValueWithGst'],
      detailKeys: [
        'orderDate', 'invoiceNo', 'repName', 'totalValue', 'totalGst',
        'totalValueWithGst', 'paidAmount', 'status', 'deliveryDate',
      ],
      accent: AppColors.brand500,
    ),
    // `/schemes` now has its own screen, so this only backs a scheme appearing
    // in a generic context. Every key here used to be invented — the endpoint
    // returns none of description/validFrom/validTo/code/discount/status, so
    // the subtitle rendered blank and the detail order was arbitrary.
    'schemes': ModulePresentationSpec(
      archetype: AdaptiveArchetype.records,
      titleKeys: ['name'],
      subtitleKeys: ['type', 'appliesTo', 'endDate'],
      detailKeys: [
        'type', 'appliesTo', 'applicableTo', 'startDate', 'endDate',
        'principalName', 'usageCount', 'isActive',
      ],
      accent: AppColors.warning,
    ),
    'elearning': ModulePresentationSpec(
      archetype: AdaptiveArchetype.learning,
      titleKeys: ['title', 'name', 'courseName'],
      subtitleKeys: ['description', 'category', 'duration'],
      detailKeys: ['category', 'description', 'duration', 'progress', 'status', 'updatedAt'],
      accent: AppColors.violet500,
    ),
    // `/inventory` and `/batches` now have their own screens
    // (`features/inventory/`, `features/batches/`), so these only back a
    // fallback rendering. Both were wrong before — `sku`, `batchNumber`,
    // `available`, `allocated`, `location` and `manufacturedAt` don't exist on
    // either endpoint; the real keys are `productName`, `batchNo`,
    // `availableQty`, `expiryDate`, `manufacturedDate`, `status`.
    'inventory': ModulePresentationSpec(
      archetype: AdaptiveArchetype.records,
      titleKeys: ['name', 'productName'],
      subtitleKeys: ['category', 'stock'],
      detailKeys: ['category', 'stock', 'reorderThreshold', 'mrp', 'pts', 'ptr', 'gstPercent'],
      accent: AppColors.info,
    ),
    'batches': ModulePresentationSpec(
      archetype: AdaptiveArchetype.records,
      titleKeys: ['productName', 'batchNo'],
      subtitleKeys: ['batchNo', 'expiryDate', 'availableQty'],
      detailKeys: ['productName', 'batchNo', 'manufacturedDate', 'expiryDate', 'quantity', 'availableQty', 'status'],
      accent: AppColors.warning,
    ),
    'territories': ModulePresentationSpec(
      archetype: AdaptiveArchetype.directory,
      titleKeys: ['name', 'territoryName', 'code'],
      subtitleKeys: ['district', 'state', 'managerName'],
      detailKeys: ['code', 'city', 'district', 'state', 'managerName', 'memberCount', 'status'],
      accent: AppColors.success,
    ),
    'team': ModulePresentationSpec(
      archetype: AdaptiveArchetype.directory,
      titleKeys: ['name', 'fullName', 'email'],
      subtitleKeys: ['role', 'territoryName', 'email'],
      detailKeys: ['role', 'email', 'phone', 'territoryName', 'managerName', 'status', 'lastActiveAt'],
      accent: AppColors.success,
    ),
    // `/users` now has its own screen, so this only backs a fallback
    // rendering. The old keys were invented — `/admin/users` returns no
    // `fullName`, `phone`, `territoryName`, `status` or `lastLoginAt`; the
    // real fields are `name`, `email`, `role`, `lastCheckInAt`, `createdAt`.
    'users': ModulePresentationSpec(
      archetype: AdaptiveArchetype.directory,
      titleKeys: ['name', 'email'],
      subtitleKeys: ['role', 'email'],
      detailKeys: ['role', 'email', 'lastCheckInAt', 'createdAt'],
      accent: AppColors.brand500,
    ),
    'compliance': ModulePresentationSpec(
      archetype: AdaptiveArchetype.workflow,
      titleKeys: ['title', 'caseId', 'userName', 'visitId'],
      subtitleKeys: ['severity', 'reason', 'createdAt'],
      detailKeys: ['caseId', 'userName', 'reason', 'severity', 'score', 'status', 'createdAt'],
      accent: AppColors.danger,
    ),
    // `GET /leaderboard` sends `{id, name, territory, score, rank, badges}`.
    // `badges` is a nested list and renders as its own section rather than a
    // detail field.
    'leaderboard': ModulePresentationSpec(
      archetype: AdaptiveArchetype.analytics,
      titleKeys: ['name'],
      subtitleKeys: ['territory'],
      detailKeys: ['rank', 'score', 'territory'],
      accent: AppColors.brand500,
      explain: ModuleExplainSpec(
        kind: ExplainKind.leaderboard,
        title: 'Standings summary',
        basis: 'This month’s leaderboard, ranked by visits',
        facts: leaderboardFactsFromRows,
      ),
    ),
    'insights': ModulePresentationSpec(
      archetype: AdaptiveArchetype.analytics,
      titleKeys: ['title', 'name', 'summary'],
      subtitleKeys: ['description', 'category', 'createdAt'],
      detailKeys: ['category', 'summary', 'description', 'confidence', 'impact', 'createdAt'],
      accent: AppColors.violet500,
    ),
    'reports': ModulePresentationSpec(
      archetype: AdaptiveArchetype.records,
      titleKeys: ['title', 'name', 'reportType'],
      subtitleKeys: ['period', 'createdAt', 'status'],
      detailKeys: ['reportType', 'period', 'status', 'createdAt', 'updatedAt'],
      accent: AppColors.info,
      dateFilterKey: 'createdAt',
    ),
    'routes': ModulePresentationSpec(
      archetype: AdaptiveArchetype.map,
      titleKeys: ['name', 'title', 'date'],
      subtitleKeys: ['territoryName', 'status', 'distance'],
      detailKeys: ['date', 'territoryName', 'distance', 'duration', 'stopCount', 'status'],
      accent: AppColors.brand500,
    ),
  };

  /// The spec declared for a module id, or null when the module falls back to
  /// its archetype default. Mirrors `ModuleForms.forModule(String)`.
  @visibleForTesting
  static ModulePresentationSpec? forId(String moduleId) => _specs[moduleId];

  static ModulePresentationSpec forModule(AppModule module) {
    return _specs[module.id] ??
        ModulePresentationSpec(
          archetype: switch (module.group) {
            ModuleGroup.clients || ModuleGroup.org => AdaptiveArchetype.directory,
            ModuleGroup.field || ModuleGroup.sales => AdaptiveArchetype.workflow,
            ModuleGroup.insights => AdaptiveArchetype.analytics,
            ModuleGroup.learning => AdaptiveArchetype.learning,
            _ => AdaptiveArchetype.records,
          },
          titleKeys: const ['name', 'title', 'code', 'email', 'id'],
          subtitleKeys: const ['description', 'city', 'email', 'createdAt'],
        );
  }

  String title(Map<String, dynamic> record) => _first(record, titleKeys) ?? 'Record';

  /// Which key supplied [title], so a detail view can avoid printing the same
  /// value again as a field under a heading that already says it.
  String? titleKeyFor(Map<String, dynamic> record) {
    for (final key in titleKeys) {
      if (_visible(record[key])) return key;
    }
    return null;
  }

  String subtitle(Map<String, dynamic> record) {
    return subtitleKeys
        .map((key) => key == 'placementPath' ? _placementPath(record) : record[key])
        .where((value) => value != null && value.toString().trim().isNotEmpty)
        .take(2)
        .map((value) => value.toString())
        .join(' | ');
  }

  static String? _placementPath(Map<String, dynamic> record) {
    final hq = record['headquarter'] is Map
        ? (record['headquarter'] as Map)['name']?.toString()
        : record['territory']?.toString();
    final placement = record['orgPlacement'];
    final route = placement is Map && placement['route'] is Map
        ? (placement['route'] as Map)['name']?.toString()
        : null;
    final area = placement is Map && placement['area'] is Map
        ? (placement['area'] as Map)['name']?.toString()
        : null;
    if ((hq ?? '').isEmpty) return null;
    return [hq, route, area].whereType<String>().where((v) => v.trim().isNotEmpty).join(' · ');
  }

  String? status(Map<String, dynamic> record) {
    final value = record[statusKey];
    return value == null || value.toString().isEmpty ? null : value.toString();
  }

  /// Scalar fields, in [detailKeys] order, then whatever else the record
  /// carries. Nested values are excluded here and returned by [collections]
  /// instead — a `List` or `Map` rendered into a single-line field reads as
  /// `[{id: ...}]` and tells the user nothing.
  List<MapEntry<String, dynamic>> details(Map<String, dynamic> record) {
    final ordered = <MapEntry<String, dynamic>>[];
    final used = <String>{};
    for (final key in detailKeys) {
      final value = record[key];
      if (_visible(value) && !_isNested(value)) {
        ordered.add(MapEntry(key, value));
        used.add(key);
      }
    }
    for (final entry in record.entries) {
      if (!used.contains(entry.key) &&
          _visible(entry.value) &&
          !_isNested(entry.value) &&
          !isHiddenFromFields(entry.key)) {
        ordered.add(entry);
      }
      if (ordered.length >= 18) break;
    }
    return ordered;
  }

  /// Keys the field grid should not pick up on its own.
  ///
  /// Only the spillover pass is filtered — a key a module names in
  /// [detailKeys] is shown because the module asked for it. Without this the
  /// stockist sheet ended with "Id: cmk3x9…", "Latitude", "Longitude" and
  /// "Created At" after the fields a rep came for, because the record carries
  /// them and the spillover took whatever was left over.
  ///
  /// Two of these are hidden because they are rendered better elsewhere rather
  /// than because they are noise: coordinates become a single "Location" row,
  /// the way the chemist sheet shows them, and `isActive` becomes an Inactive
  /// badge beside the title — a row reading "Is Active: No" buries the one
  /// thing about that record a rep needs to notice first.
  static bool isHiddenFromFields(String key) {
    if (key == 'id' || key.endsWith('Id')) return true;
    if (key == 'latitude' || key == 'longitude') return true;
    if (key == 'isActive') return true;
    return const {'createdAt', 'updatedAt', 'deletedAt', 'tenantId'}.contains(key);
  }

  /// What to call [key] on screen.
  String labelFor(String key) => detailLabels[key] ?? humanizeKey(key);

  /// camelCase or snake_case to Title Case — the fallback when a module has not
  /// spelled a label out in [detailLabels].
  static String humanizeKey(String value) {
    return value
        .replaceAll('_', ' ')
        .replaceAllMapped(RegExp(r'([a-z])([A-Z])'), (match) => '${match[1]} ${match[2]}')
        .trim()
        .split(' ')
        .map((word) => word.isEmpty ? word : '${word[0].toUpperCase()}${word.substring(1)}')
        .join(' ');
  }

  /// Grouped rupees, Indian digit grouping: 1234567 becomes ₹12,34,567.
  static String formatInr(num value) => _inr.format(value);
  static final NumberFormat _inr =
      NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);

  /// Nested collections and objects — order lines, territory members, a team
  /// member's last visit, course modules.
  ///
  /// These used to be dropped entirely: `details()` filtered out every `List`
  /// and `Map`, so the detail sheet showed a record that looked complete and
  /// was not. Returning them separately lets the sheet give each one a section
  /// rather than trying to squeeze it into a key/value cell.
  List<ModuleCollection> collections(Map<String, dynamic> record) {
    final out = <ModuleCollection>[];
    for (final entry in record.entries) {
      final value = entry.value;
      if (value is List) {
        final rows = value.whereType<Map>().map((row) => Map<String, dynamic>.from(row)).toList();
        // A list of scalars (e.g. tags) is shown as a single joined field by
        // details(); only lists of records need a section of their own.
        if (rows.length != value.length || rows.isEmpty) continue;
        out.add(ModuleCollection(key: entry.key, rows: rows));
      } else if (value is Map && value.isNotEmpty) {
        out.add(ModuleCollection(key: entry.key, rows: [Map<String, dynamic>.from(value)]));
      }
    }
    return out;
  }

  static bool _isNested(dynamic value) => value is List || value is Map;

  static String? _first(Map<String, dynamic> record, List<String> keys) {
    for (final key in keys) {
      final value = record[key];
      if (_visible(value)) return value.toString();
    }
    return null;
  }

  static bool _visible(dynamic value) => value != null && value.toString().trim().isNotEmpty;
}
