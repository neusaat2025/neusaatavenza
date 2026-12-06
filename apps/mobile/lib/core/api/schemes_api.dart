import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'dart:convert';

import 'dio_client.dart';

/// The five scheme types the API's `SchemeType` enum defines.
enum SchemeType {
  quantityBreak('quantity_break', 'Qty Break'),
  flatDiscount('flat_discount', 'Flat Discount'),
  freeGoods('free_goods', 'Free Goods'),
  valueSlab('value_slab', 'Value Slab'),
  combo('combo', 'Combo');

  const SchemeType(this.wire, this.label);

  /// The value the API stores; the enum name is not it.
  final String wire;
  final String label;

  static SchemeType fromWire(String? value) => SchemeType.values.firstWhere(
        (t) => t.wire == value,
        orElse: () => SchemeType.flatDiscount,
      );
}

/// Which order flow a scheme applies to.
enum SchemeScope {
  secondary('secondary', 'Secondary only'),
  primary('primary', 'Primary only'),
  both('both', 'Both');

  const SchemeScope(this.wire, this.label);
  final String wire;
  final String label;

  static SchemeScope fromWire(String? value) => SchemeScope.values.firstWhere(
        (s) => s.wire == value,
        orElse: () => SchemeScope.secondary,
      );
}

/// Who the scheme is offered to.
enum SchemeAudience {
  all('all', 'All chemists'),
  tierA('chemist_tier_a', 'Category A only'),
  tierB('chemist_tier_b', 'Category B only'),
  tierC('chemist_tier_c', 'Category C only');

  const SchemeAudience(this.wire, this.label);
  final String wire;
  final String label;

  static SchemeAudience fromWire(String? value) => SchemeAudience.values.firstWhere(
        (a) => a.wire == value,
        orElse: () => SchemeAudience.all,
      );
}

/// A numeric field inside `conditions` or `benefits`.
///
/// Both are free-form JSON on the API, so the *shape* is a client-side
/// contract. These are the exact keys web reads and writes — anything else
/// would be stored happily and then ignored by the order engine, which applies
/// only `minValue`/`minQty` and `discountPct`/`freeQty`.
enum SchemeField {
  minQty('minQty', 'Min quantity', '10', null),
  minValue('minValue', 'Min order value', '500', '₹'),
  discountPct('discountPct', 'Discount', '8', '%'),
  freeQty('freeQty', 'Free units', '1', null),
  bonusValue('bonusValue', 'Bonus value', '500', '₹');

  const SchemeField(this.key, this.label, this.hint, this.suffix);

  final String key;
  final String label;
  final String hint;
  final String? suffix;
}

/// Which condition/benefit fields each type exposes, mirroring web's
/// `TYPE_FIELDS`. A scheme is only meaningful when it grants something, so
/// [requiredBenefits] marks the benefit web refuses to submit without.
class SchemeTypeFields {
  const SchemeTypeFields({
    required this.conditions,
    required this.benefits,
    this.requiredBenefits = const [],
  });

  final List<SchemeField> conditions;
  final List<SchemeField> benefits;
  final List<SchemeField> requiredBenefits;

  static const _byType = <SchemeType, SchemeTypeFields>{
    SchemeType.flatDiscount: SchemeTypeFields(
      conditions: [SchemeField.minQty, SchemeField.minValue],
      benefits: [SchemeField.discountPct],
      requiredBenefits: [SchemeField.discountPct],
    ),
    SchemeType.quantityBreak: SchemeTypeFields(
      conditions: [SchemeField.minQty],
      benefits: [SchemeField.discountPct, SchemeField.freeQty],
    ),
    SchemeType.freeGoods: SchemeTypeFields(
      conditions: [SchemeField.minQty],
      benefits: [SchemeField.freeQty],
      requiredBenefits: [SchemeField.freeQty],
    ),
    SchemeType.valueSlab: SchemeTypeFields(
      conditions: [SchemeField.minValue],
      benefits: [SchemeField.discountPct, SchemeField.bonusValue],
    ),
    SchemeType.combo: SchemeTypeFields(
      conditions: [SchemeField.minQty, SchemeField.minValue],
      benefits: [SchemeField.discountPct, SchemeField.bonusValue],
    ),
  };

  static SchemeTypeFields forType(SchemeType type) => _byType[type]!;
}

/// Status as shown, which is not the same as the stored `isActive`.
///
/// A scheme whose end date has passed is expired regardless of its flag, and
/// showing it as "Active" would misrepresent what the order engine will do —
/// `/schemes/applicable` filters on the date window too.
enum SchemeStatus { active, scheduled, expired, inactive, invalid }

class SchemeProduct {
  const SchemeProduct({required this.id, required this.name});
  final String id;
  final String name;
}

class SchemeLinePreview {
  const SchemeLinePreview({required this.productId, required this.schemeDiscount, required this.freeQty, required this.payableSavings, required this.freeGoodsValue});
  final String productId;
  final double schemeDiscount;
  final int freeQty;
  final double payableSavings;
  final double freeGoodsValue;

  factory SchemeLinePreview.fromJson(Map<String, dynamic> json) => SchemeLinePreview(
        productId: json['productId']?.toString() ?? '',
        schemeDiscount: (json['schemeDiscount'] as num?)?.toDouble() ?? 0,
        freeQty: (json['freeQty'] as num?)?.toInt() ?? 0,
        payableSavings: (json['payableSavings'] as num?)?.toDouble() ?? 0,
        freeGoodsValue: (json['freeGoodsValue'] as num?)?.toDouble() ?? 0,
      );
}

class Scheme {
  const Scheme({
    required this.id,
    required this.name,
    required this.type,
    required this.scope,
    required this.audience,
    required this.startDate,
    required this.endDate,
    required this.isActive,
    required this.conditions,
    required this.benefits,
    required this.products,
    required this.usageCount,
    required this.status,
    required this.isApplicableNow,
    required this.durationDays,
    required this.validationIssues,
    required this.version,
    this.recommended = false,
    this.payableSavings = 0,
    this.freeGoodsValue = 0,
    this.totalBenefit = 0,
    this.linePreviews = const [],
    this.principalId,
    this.principalName,
  });

  final String id;
  final String name;
  final SchemeType type;
  final SchemeScope scope;
  final SchemeAudience audience;
  final DateTime startDate;
  final DateTime endDate;
  final bool isActive;
  final Map<String, num> conditions;
  final Map<String, num> benefits;
  final List<SchemeProduct> products;

  /// How many secondary orders reference this scheme. Drives whether a delete
  /// removes the record or only deactivates it.
  final int usageCount;
  final SchemeStatus status;
  final bool isApplicableNow;
  final int durationDays;
  final List<String> validationIssues;
  final int version;
  final bool recommended;
  final double payableSavings;
  final double freeGoodsValue;
  final double totalBenefit;
  final List<SchemeLinePreview> linePreviews;
  final String? principalId;
  final String? principalName;

  bool get isExpired => status == SchemeStatus.expired;

  String get audienceLabel => audience != SchemeAudience.all
      ? audience.label
      : switch (scope) {
          SchemeScope.primary => 'All stockists',
          SchemeScope.secondary => 'All secondary customers',
          SchemeScope.both => 'All order customers',
        };

  /// Active, in-window, and ending within this calendar month.
  bool get isExpiringThisMonth {
    if (status != SchemeStatus.active) return false;
    final now = DateTime.now();
    final endOfMonth = DateTime(now.year, now.month + 1, 0, 23, 59, 59);
    return !endDate.isAfter(endOfMonth);
  }

  num? condition(SchemeField field) => conditions[field.key];
  num? benefit(SchemeField field) => benefits[field.key];

  /// One-line plain-English summary, matching web's `schemeOneliner`.
  String get summary {
    String? n(num? v) => v == null ? null : (v == v.roundToDouble() ? v.toInt().toString() : v.toString());
    final minQty = conditions['minQty'] == null ? null : '≥${n(conditions['minQty'])} units';
    final minValue = conditions['minValue'] == null ? null : '≥₹${n(conditions['minValue'])}';
    final discount = benefits['discountPct'] == null ? null : '${n(benefits['discountPct'])}% off';
    final free = benefits['freeQty'] == null ? null : '${n(benefits['freeQty'])} free';
    final bonus = benefits['bonusValue'] == null ? null : '₹${n(benefits['bonusValue'])} bonus';

    List<String> parts(Iterable<String?> values) => values.whereType<String>().toList();

    return switch (type) {
      SchemeType.flatDiscount => _join(
          [parts([minQty, minValue]).join(' & '), discount], ' → ', 'Flat discount'),
      SchemeType.quantityBreak => _join([minQty, discount ?? free], ' → ', 'Quantity break'),
      SchemeType.freeGoods => _join([minQty, free], ', get ', 'Free goods'),
      SchemeType.valueSlab => _join([minValue, discount ?? bonus], ' → ', 'Value slab'),
      SchemeType.combo => _join(['Combo purchase', discount ?? bonus], ' → ', 'Combo offer'),
    };
  }

  static String _join(List<String?> parts, String separator, String fallback) {
    final joined = parts.where((p) => p != null && p.isNotEmpty).join(separator);
    return joined.isEmpty ? fallback : joined;
  }

  /// Numeric-only view of a free-form JSON blob.
  ///
  /// The API stores whatever it is given, so a value may arrive as a string
  /// from a bulk upload. Anything non-numeric is dropped rather than crashing
  /// the list.
  static Map<String, num> _numbers(dynamic raw) {
    if (raw is! Map) return const {};
    final out = <String, num>{};
    raw.forEach((key, value) {
      final parsed = value is num ? value : num.tryParse(value?.toString() ?? '');
      if (parsed != null) out[key.toString()] = parsed;
    });
    return out;
  }

  static DateTime _calendarDate(dynamic raw) {
    final value = raw?.toString() ?? '';
    final parts = value.length >= 10 ? value.substring(0, 10).split('-') : const <String>[];
    if (parts.length == 3) {
      final year = int.tryParse(parts[0]);
      final month = int.tryParse(parts[1]);
      final day = int.tryParse(parts[2]);
      if (year != null && month != null && day != null) return DateTime(year, month, day);
    }
    return DateTime.now();
  }

  factory Scheme.fromJson(Map<String, dynamic> j) {
    final preview = j['preview'] is Map ? Map<String, dynamic>.from(j['preview'] as Map) : const <String, dynamic>{};
    final startDate = _calendarDate(j['startDate']);
    final endDate = _calendarDate(j['endDate']);
    final active = j['isActive'] as bool? ?? true;
    final validationIssues = (j['validationIssues'] as List? ?? const [])
        .map((value) => value.toString())
        .toList();
    final serverStatus = SchemeStatus.values
        .where((status) => status.name == j['effectiveStatus']?.toString())
        .firstOrNull;
    final today = DateTime.now();
    final calendarToday = DateTime(today.year, today.month, today.day);
    final status = serverStatus ??
        (!active
            ? SchemeStatus.inactive
            : validationIssues.isNotEmpty
                ? SchemeStatus.invalid
                : calendarToday.isBefore(startDate)
                    ? SchemeStatus.scheduled
                    : calendarToday.isAfter(endDate)
                        ? SchemeStatus.expired
                        : SchemeStatus.active);
    return Scheme(
        id: j['id'].toString(),
        name: (j['name'] ?? 'Untitled scheme').toString(),
        type: SchemeType.fromWire(j['type']?.toString()),
        scope: SchemeScope.fromWire(j['appliesTo']?.toString()),
        audience: SchemeAudience.fromWire(j['applicableTo']?.toString()),
        startDate: startDate,
        endDate: endDate,
        isActive: active,
        conditions: _numbers(j['conditions']),
        benefits: _numbers(j['benefits']),
        products: (j['products'] as List? ?? const [])
            .whereType<Map>()
            .map((p) => SchemeProduct(
                  id: p['id']?.toString() ?? '',
                  name: p['name']?.toString() ?? 'Product',
                ))
            .where((p) => p.id.isNotEmpty)
            .toList(),
        usageCount: (j['usageCount'] as num?)?.toInt() ?? 0,
        status: status,
        isApplicableNow: j['isApplicableNow'] is bool
            ? j['isApplicableNow'] == true
            : status == SchemeStatus.active,
        durationDays: (j['durationDays'] as num?)?.toInt() ?? 0,
        validationIssues: validationIssues,
        version: (j['version'] as num?)?.toInt() ?? 1,
        recommended: j['recommended'] == true,
        payableSavings: (preview['payableSavings'] as num?)?.toDouble() ?? 0,
        freeGoodsValue: (preview['freeGoodsValue'] as num?)?.toDouble() ?? 0,
        totalBenefit: (preview['totalBenefit'] as num?)?.toDouble() ?? 0,
        linePreviews: (preview['lines'] as List? ?? const [])
            .whereType<Map>()
            .map((line) => SchemeLinePreview.fromJson(Map<String, dynamic>.from(line)))
            .toList(),
        principalId: j['principalId']?.toString(),
        principalName: j['principalName']?.toString(),
      );
  }
}

/// Result of a delete: the API deactivates rather than removing a scheme that
/// orders already reference, so the caller can say which happened.
typedef SchemeDeleteResult = ({bool ok, bool deactivated});

class SchemesApi {
  SchemesApi(this._dio);
  final Dio _dio;

  /// Schemes that could apply to an order being built.
  ///
  /// `GET /schemes/applicable` narrows to active, in-window schemes that apply
  /// to secondary sales, and evaluates the order's value and products against
  /// each scheme's conditions. Deliberately a server call rather than filtering
  /// [list] on the client: the eligibility rules live with the scheme
  /// definition, and the same endpoint decides what the order form on web
  /// offers.
  Future<List<Scheme>> applicable({
    required String orderKind,
    required String customerId,
    required String customerType,
    required List<Map<String, dynamic>> lines,
  }) async {
    final r = await _dio.post<dynamic>('/schemes/applicable', data: {
      'orderKind': orderKind,
      'customerId': customerId,
      'customerType': customerType,
      'lines': lines,
    });
    final raw = r.data is Map ? (r.data['items'] ?? r.data['data']) : r.data;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => Scheme.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  Future<List<Scheme>> list() async {
    final r = await _dio.get<dynamic>('/schemes', queryParameters: {'limit': 100});
    final raw = r.data is Map ? (r.data['items'] ?? r.data['data']) : r.data;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => Scheme.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  Map<String, dynamic> _body({
    required String name,
    required SchemeType type,
    required SchemeScope scope,
    required SchemeAudience audience,
    required DateTime startDate,
    required DateTime endDate,
    required Map<String, num> conditions,
    required Map<String, num> benefits,
    required List<String> productIds,
    bool? isActive,
  }) =>
      {
        'name': name,
        'type': type.wire,
        'appliesTo': scope.wire,
        'applicableTo': audience.wire,
        // Dates only — the API coerces, and a time component would make an
        // end-of-day scheme look expired hours early.
        'startDate': _dateOnly(startDate),
        'endDate': _dateOnly(endDate),
        'conditions': conditions,
        'benefits': benefits,
        'productIds': productIds,
        if (isActive != null) 'isActive': isActive,
      };

  static String _dateOnly(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  Future<Scheme?> create({
    required String name,
    required SchemeType type,
    required SchemeScope scope,
    required SchemeAudience audience,
    required DateTime startDate,
    required DateTime endDate,
    required Map<String, num> conditions,
    required Map<String, num> benefits,
    required List<String> productIds,
  }) async {
    final r = await _dio.post<dynamic>(
      '/schemes',
      data: _body(
        name: name, type: type, scope: scope, audience: audience,
        startDate: startDate, endDate: endDate,
        conditions: conditions, benefits: benefits, productIds: productIds,
      ),
    );
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return Scheme.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  Future<Scheme?> update(
    String id, {
    required String name,
    required SchemeType type,
    required SchemeScope scope,
    required SchemeAudience audience,
    required DateTime startDate,
    required DateTime endDate,
    required Map<String, num> conditions,
    required Map<String, num> benefits,
    required List<String> productIds,
    bool? isActive,
  }) async {
    final r = await _dio.patch<dynamic>(
      '/schemes/$id',
      data: _body(
        name: name, type: type, scope: scope, audience: audience,
        startDate: startDate, endDate: endDate,
        conditions: conditions, benefits: benefits, productIds: productIds,
        isActive: isActive,
      ),
    );
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return Scheme.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  /// Toggle only the active flag, leaving everything else untouched.
  Future<bool> setActive(String id, bool isActive) async {
    final r = await _dio.patch<dynamic>('/schemes/$id', data: {'isActive': isActive});
    return (r.statusCode ?? 0) < 300;
  }

  Future<SchemeDeleteResult> delete(String id) async {
    final r = await _dio.delete<dynamic>('/schemes/$id');
    final data = r.data;
    return (
      ok: (r.statusCode ?? 0) < 300,
      deactivated: data is Map && data['deactivated'] == true,
    );
  }
}

/// Key for [applicableSchemesProvider]. A record gives value equality for free,
/// which a `.family` key must have or every rebuild refetches.
typedef ApplicableSchemeQuery = ({String orderKind, String customerId, String customerType, String linesJson});

/// Schemes eligible for an order as currently composed.
///
/// Keyed on chemist, running total and products because all three decide
/// eligibility — a quantity-break scheme only qualifies once the line reaches
/// its minimum.
final applicableSchemesProvider =
    FutureProvider.family<List<Scheme>, ApplicableSchemeQuery>((ref, query) {
  return ref.watch(schemesApiProvider).applicable(
        orderKind: query.orderKind,
        customerId: query.customerId,
        customerType: query.customerType,
        lines: (jsonDecode(query.linesJson) as List).map((line) => Map<String, dynamic>.from(line as Map)).toList(),
      );
});

final schemesApiProvider = Provider<SchemesApi>((ref) => SchemesApi(ref.watch(apiClientProvider)));

final schemesListProvider = FutureProvider<List<Scheme>>(
  (ref) => ref.watch(schemesApiProvider).list(),
);
