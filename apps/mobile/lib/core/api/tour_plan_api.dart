import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import 'cached_screen_read.dart';
import 'detailing_api.dart';
import '../models/product_units.dart';

enum TourPlanStatus { draft, submitted, approved, rejected, revising, revisionRequested }

TourPlanStatus _statusFrom(String v) => switch (v) {
      'submitted' => TourPlanStatus.submitted,
      'approved' => TourPlanStatus.approved,
      'rejected' => TourPlanStatus.rejected,
      'revising' => TourPlanStatus.revising,
      // The API sets this when a rep asks to reopen an approved plan. It was
      // missing here, so such a plan fell through to `draft` and mobile
      // rendered it as editable while the server would reject any edit.
      'revision_requested' => TourPlanStatus.revisionRequested,
      _ => TourPlanStatus.draft,
    };

extension TourPlanStatusX on TourPlanStatus {
  String get label => switch (this) {
        TourPlanStatus.draft => 'Draft',
        TourPlanStatus.submitted => 'Submitted',
        TourPlanStatus.approved => 'Approved',
        TourPlanStatus.rejected => 'Rejected',
        TourPlanStatus.revising => 'Revising',
        TourPlanStatus.revisionRequested => 'Revision requested',
      };

  /// Wire value the API expects in `?status=`.
  String get wire => switch (this) {
        TourPlanStatus.revisionRequested => 'revision_requested',
        _ => name,
      };
}

/// New workdays. Leave/holiday remain readable for historical plans only.
const kWorkTypes = ['field', 'office', 'meeting', 'training', 'travel'];

String workTypeLabel(String wt) => switch (wt) {
      'office' => 'Admin Activity',
      'meeting' => 'Meeting',
      'training' => 'Training',
      'travel' => 'Travel',
      'leave' => 'Leave',
      'holiday' => 'Holiday',
      _ => 'Field',
    };

/// `YYYY-MM-DD` for a local calendar date, with no timezone component.
///
/// The API column is a `DateTime`, so it answers with a full ISO timestamp;
/// sending one back re-interprets the instant against the server's zone and can
/// land the day either side of midnight. Web only ever exchanges the date part
/// (`mkDateStr` out, `.slice(0, 10)` in), so mobile does the same.
String dateKey(DateTime d) =>
    '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

DateTime _dateOnly(Object? raw) {
  final s = (raw ?? '').toString();
  final parsed = s.length >= 10 ? DateTime.tryParse(s.substring(0, 10)) : null;
  return parsed ?? DateTime.now();
}

/// A server-resolved batch allocation for one product selection.
class PlannedBatchAllocation {
  const PlannedBatchAllocation({
    required this.batchId,
    required this.quantity,
    this.batchNo,
    this.expiryDate,
  });

  final String batchId;
  final String? batchNo;
  final DateTime? expiryDate;
  final int quantity;

  factory PlannedBatchAllocation.fromJson(Map<String, dynamic> j) => PlannedBatchAllocation(
        batchId: (j['batchId'] ?? '').toString(),
        batchNo: j['batchNo']?.toString(),
        expiryDate: DateTime.tryParse((j['expiryDate'] ?? '').toString())?.toLocal(),
        quantity: (j['quantity'] as num?)?.toInt() ?? 0,
      );

  Map<String, dynamic> toJson() => {'batchId': batchId, 'quantity': quantity};
}

class PlannedSampleLine {
  const PlannedSampleLine({
    required this.doctorId,
    required this.productId,
    required this.quantity,
    this.productName,
    this.allocations = const [],
    this.allocationMode = 'automatic_fefo',
    this.overrideReason,
    this.replaceBlockedAllocation = false,
    this.units = const ProductUnits(),
    this.unitVersion,
  });

  final String doctorId;
  final String productId;
  final int quantity;
  final String? productName;
  final List<PlannedBatchAllocation> allocations;
  final String allocationMode;
  final String? overrideReason;
  final bool replaceBlockedAllocation;
  final ProductUnits units;
  final int? unitVersion;
  /// Legacy batch-specific compatibility. New draft writes never use this.
  String get batchId => allocations.isEmpty ? '' : allocations.first.batchId;

  PlannedSampleLine copyWith({int? quantity, bool? replaceBlockedAllocation}) => PlannedSampleLine(
        doctorId: doctorId,
        productId: productId,
        quantity: quantity ?? this.quantity,
        productName: productName,
        allocations: allocations,
        allocationMode: allocationMode,
        overrideReason: overrideReason,
        replaceBlockedAllocation: replaceBlockedAllocation ?? this.replaceBlockedAllocation,
        units: units,
        unitVersion: unitVersion,
      );

  factory PlannedSampleLine.fromJson(Map<String, dynamic> j) => PlannedSampleLine(
        doctorId: (j['doctorId'] ?? '').toString(),
        productId: (j['productId'] ?? '').toString(),
        productName: j['productName']?.toString(),
        quantity: (j['quantity'] as num?)?.toInt() ?? 0,
        allocations: ((j['allocations'] as List?) ?? const [])
            .whereType<Map>()
            .map((row) => PlannedBatchAllocation.fromJson(Map<String, dynamic>.from(row)))
            .toList(),
        allocationMode: j['allocationMode']?.toString() ?? 'automatic_fefo',
        overrideReason: j['overrideReason']?.toString(),
        replaceBlockedAllocation: j['replaceBlockedAllocation'] == true,
        units: ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
        unitVersion: (j['unitVersion'] as num?)?.toInt(),
      );

  Map<String, dynamic> toJson() => {
        'doctorId': doctorId,
        'productId': productId,
        'quantity': quantity,
        'unitSnapshot': units.toJson(),
        if (unitVersion != null) 'unitVersion': unitVersion,
        'allocationMode': allocationMode,
        if (allocations.isNotEmpty && allocationMode == 'audited_override')
          'allocations': allocations.map((row) => row.toJson()).toList(),
        if (overrideReason != null && overrideReason!.isNotEmpty) 'overrideReason': overrideReason,
        if (replaceBlockedAllocation) 'replaceBlockedAllocation': true,
      };
}

class TourPlanDay {
  TourPlanDay({
    required this.date,
    this.workType = 'field',
    List<String>? doctorIds,
    List<String>? chemistIds,
    List<String>? stockistIds,
    List<String>? farmIds,
    this.routeOrder,
    this.estimatedKm,
    this.territoryId,
    this.jointWithId,
    this.notes,
    List<PlannedSampleLine>? samplePlans,
    List<PlannedDetailingLine>? detailingPlans,
    this.samplesEmbedded = false,
  })  : doctorIds = doctorIds ?? [],
        chemistIds = chemistIds ?? [],
        stockistIds = stockistIds ?? [],
        farmIds = farmIds ?? [],
        samplePlans = samplePlans ?? [],
        detailingPlans = detailingPlans ?? [];

  final DateTime date;
  String workType;
  List<String> doctorIds;
  List<String> chemistIds;
  List<String> stockistIds;
  List<String> farmIds;
  List<String>? routeOrder;
  double? estimatedKm;
  String? territoryId;
  String? jointWithId;
  String? notes;

  /// Product-level samples planned per doctor for this day. They travel in the
  /// same save as the day; the API resolves and returns their batch allocations.
  List<PlannedSampleLine> samplePlans;
  List<PlannedDetailingLine> detailingPlans;
  final bool samplesEmbedded;

  /// `YYYY-MM-DD` — the identity of a day within a plan.
  String get key => dateKey(date);

  /// Every client planned for this day, of any type.
  int get stopCount =>
      doctorIds.length + chemistIds.length + stockistIds.length + farmIds.length;

  // Every field the API accepts is carried here. Mobile used to model only
  // date/workType/doctorIds/chemistIds/notes — and because POST /tour-plan
  // *replaces* the whole day list, opening a web-built plan on mobile and
  // saving silently discarded its stockists, farms, route order, estimated km,
  // territory and joint-work partner.
  factory TourPlanDay.fromJson(Map<String, dynamic> j) => TourPlanDay(
        date: _dateOnly(j['date']),
        workType: (j['workType'] as String?) ?? 'field',
        doctorIds: _ids(j['doctorIds']),
        chemistIds: _ids(j['chemistIds']),
        stockistIds: _ids(j['stockistIds']),
        farmIds: _ids(j['farmIds']),
        routeOrder: j['routeOrder'] == null ? null : _ids(j['routeOrder']),
        estimatedKm: (j['estimatedKm'] as num?)?.toDouble(),
        territoryId: j['territoryId'] as String?,
        jointWithId: j['jointWithId'] as String?,
        notes: j['notes'] as String?,
        samplePlans: ((j['sampleSelections'] as List?) ?? const [])
            .whereType<Map>()
            .map((row) => PlannedSampleLine.fromJson(Map<String, dynamic>.from(row)))
            .toList(),
        samplesEmbedded: j.containsKey('sampleSelections'),
        detailingPlans: ((j['detailingSelections'] as List?) ?? const [])
            .whereType<Map>()
            .map((row) => PlannedDetailingLine.fromJson(Map<String, dynamic>.from(row)))
            .toList(),
      );

  static List<String> _ids(Object? raw) =>
      ((raw as List?) ?? const []).whereType<String>().toList();

  Map<String, dynamic> toJson() => {
        'date': dateKey(date),
        'workType': workType,
        'doctorIds': doctorIds,
        'chemistIds': chemistIds,
        'stockistIds': stockistIds,
        'farmIds': farmIds,
        if (routeOrder != null && routeOrder!.isNotEmpty) 'routeOrder': routeOrder,
        if (estimatedKm != null) 'estimatedKm': estimatedKm,
        if (territoryId != null) 'territoryId': territoryId,
        if (jointWithId != null) 'jointWithId': jointWithId,
        if (notes != null && notes!.isNotEmpty) 'notes': notes,
        'sampleSelections': samplePlans.map((sample) => sample.toJson()).toList(),
        'detailingSelections': detailingPlans.map((item) => item.toJson()).toList(),
      };

  TourPlanDay copy() => TourPlanDay(
        date: date,
        workType: workType,
        doctorIds: [...doctorIds],
        chemistIds: [...chemistIds],
        stockistIds: [...stockistIds],
        farmIds: [...farmIds],
        routeOrder: routeOrder == null ? null : [...routeOrder!],
        estimatedKm: estimatedKm,
        territoryId: territoryId,
        jointWithId: jointWithId,
        notes: notes,
        samplePlans: [...samplePlans],
        detailingPlans: [...detailingPlans],
        samplesEmbedded: samplesEmbedded,
      );
}

class PlannedDetailingLine {
  const PlannedDetailingLine({required this.targetType, required this.targetId,
    required this.assetId, this.assetTitle, this.assetVersion, this.productName});
  final String targetType;
  final String targetId;
  final String assetId;
  final String? assetTitle;
  final int? assetVersion;
  final String? productName;

  factory PlannedDetailingLine.fromJson(Map<String, dynamic> j) => PlannedDetailingLine(
    targetType: (j['targetType'] ?? '').toString(), targetId: (j['targetId'] ?? '').toString(),
    assetId: (j['assetId'] ?? '').toString(), assetTitle: j['assetTitle']?.toString(),
    assetVersion: (j['assetVersion'] as num?)?.toInt(), productName: j['productName']?.toString(),
  );

  Map<String, dynamic> toJson() => {'targetType': targetType, 'targetId': targetId, 'assetId': assetId};
}

class TourPlan {
  const TourPlan({
    required this.id,
    required this.month,
    required this.status,
    required this.days,
    this.version = 1,
    this.repId,
    this.repName,
    this.approverComment,
    this.repRevisionNote,
    this.submittedAt,
    this.approvedAt,
    this.review,
    this.approvedRevision = 0,
    this.editableFrom,
  });

  final String id;
  final String month;
  final TourPlanStatus status;
  final List<TourPlanDay> days;
  final int version;
  final String? repId;
  final String? repName;
  final String? approverComment;
  final String? repRevisionNote;
  final DateTime? submittedAt;
  final DateTime? approvedAt;
  final TourPlanReview? review;
  final int approvedRevision;
  final String? editableFrom;

  bool get editable => status == TourPlanStatus.draft || status == TourPlanStatus.revising;

  /// Only draft/revising plans can be deleted (API returns 409 otherwise).
  bool get deletable => editable && approvedRevision == 0;

  factory TourPlan.fromJson(Map<String, dynamic> j) => TourPlan(
        id: j['id'] as String,
        month: (j['month'] as String?) ?? '',
        status: _statusFrom((j['status'] as String?) ?? 'draft'),
        version: (j['version'] as num?)?.toInt() ?? 1,
        repId: j['repId'] as String?,
        repName: j['repName'] as String?,
        approverComment: j['approverComment'] as String?,
        repRevisionNote: j['repRevisionNote'] as String?,
        submittedAt: DateTime.tryParse((j['submittedAt'] ?? '').toString())?.toLocal(),
        approvedAt: DateTime.tryParse((j['approvedAt'] ?? '').toString())?.toLocal(),
        approvedRevision: (j['approvedRevision'] as num?)?.toInt() ?? 0,
        editableFrom: j['editableFrom']?.toString(),
        days: ((j['days'] as List?) ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(TourPlanDay.fromJson)
            .toList(),
        review: j['review'] is Map
            ? TourPlanReview.fromJson(Map<String, dynamic>.from(j['review'] as Map))
            : null,
      );
}

class TourPlanAmendment {
  const TourPlanAmendment({
    required this.id,
    required this.tourPlanId,
    required this.repId,
    required this.month,
    required this.status,
    required this.days,
    this.repName,
    this.reviewerComment,
  });

  final String id;
  final String tourPlanId;
  final String repId;
  final String month;
  final String status;
  final List<TourPlanDay> days;
  final String? repName;
  final String? reviewerComment;

  factory TourPlanAmendment.fromJson(Map<String, dynamic> j) {
    final plan = j['tourPlan'] is Map
        ? Map<String, dynamic>.from(j['tourPlan'] as Map)
        : const <String, dynamic>{};
    final rep = plan['rep'] is Map
        ? Map<String, dynamic>.from(plan['rep'] as Map)
        : const <String, dynamic>{};
    return TourPlanAmendment(
      id: (j['id'] ?? '').toString(),
      tourPlanId: (j['tourPlanId'] ?? '').toString(),
      repId: (j['repId'] ?? '').toString(),
      month: (j['month'] ?? '').toString(),
      status: (j['status'] ?? '').toString(),
      days: ((j['days'] as List?) ?? const [])
          .whereType<Map>()
          .map((row) => TourPlanDay.fromJson(Map<String, dynamic>.from(row)))
          .toList(),
      repName: rep['name']?.toString(),
      reviewerComment: j['reviewerComment']?.toString(),
    );
  }
}

class TourPlanAmendmentsResult {
  const TourPlanAmendmentsResult({required this.items, required this.enabled});
  final List<TourPlanAmendment> items;
  final bool enabled;
}

class TourPlanReview {
  const TourPlanReview({required this.days, required this.plannedDays, required this.fieldDays,
    required this.stopCount, required this.doctorCount, required this.sampleUnits, required this.detailingMaterials});
  final List<TourPlanReviewDay> days;
  final int plannedDays;
  final int fieldDays;
  final int stopCount;
  final int doctorCount;
  final int sampleUnits;
  final int detailingMaterials;

  factory TourPlanReview.fromJson(Map<String, dynamic> j) {
    final totals = j['totals'] is Map ? Map<String, dynamic>.from(j['totals'] as Map) : const <String, dynamic>{};
    return TourPlanReview(
      days: ((j['days'] as List?) ?? const []).whereType<Map>()
          .map((row) => TourPlanReviewDay.fromJson(Map<String, dynamic>.from(row))).toList(),
      plannedDays: (totals['plannedDays'] as num?)?.toInt() ?? 0,
      fieldDays: (totals['fieldDays'] as num?)?.toInt() ?? 0,
      stopCount: (totals['stops'] as num?)?.toInt() ?? 0,
      doctorCount: (totals['doctors'] as num?)?.toInt() ?? 0,
      sampleUnits: (totals['sampleUnits'] as num?)?.toInt() ?? 0,
      detailingMaterials: (totals['detailingMaterials'] as num?)?.toInt() ?? 0,
    );
  }
}

class TourPlanReviewDay {
  const TourPlanReviewDay({required this.date, required this.workType, required this.stops,
    required this.samples, required this.detailings, this.territoryName, this.territoryCity, this.jointWithName,
    this.estimatedKm, this.notes});
  final DateTime date;
  final String workType;
  final String? territoryName;
  final String? territoryCity;
  final List<TourPlanReviewStop> stops;
  final List<PlannedSampleLine> samples;
  final List<PlannedDetailingLine> detailings;
  final String? jointWithName;
  final double? estimatedKm;
  final String? notes;

  factory TourPlanReviewDay.fromJson(Map<String, dynamic> j) {
    final territory = j['territory'] is Map ? Map<String, dynamic>.from(j['territory'] as Map) : null;
    final joint = j['jointWith'] is Map ? Map<String, dynamic>.from(j['jointWith'] as Map) : null;
    return TourPlanReviewDay(
      date: _dateOnly(j['date']),
      workType: (j['workType'] ?? 'field').toString(),
      territoryName: territory?['name']?.toString(), territoryCity: territory?['city']?.toString(),
      stops: ((j['stops'] as List?) ?? const []).whereType<Map>()
          .map((row) => TourPlanReviewStop.fromJson(Map<String, dynamic>.from(row))).toList(),
      samples: ((j['samples'] as List?) ?? const []).whereType<Map>()
          .map((row) => PlannedSampleLine.fromJson(Map<String, dynamic>.from(row))).toList(),
      detailings: ((j['detailings'] as List?) ?? const []).whereType<Map>()
          .map((row) => PlannedDetailingLine.fromJson(Map<String, dynamic>.from(row))).toList(),
      jointWithName: joint?['name']?.toString(),
      estimatedKm: (j['estimatedKm'] as num?)?.toDouble(), notes: j['notes']?.toString(),
    );
  }
}

class TourPlanReviewStop {
  const TourPlanReviewStop({required this.id, required this.type, required this.name,
    required this.sequence, this.code, this.city, this.headquarterName, this.routeName, this.areaName});
  final String id;
  final String type;
  final String name;
  final int sequence;
  final String? code;
  final String? city;
  final String? headquarterName;
  final String? routeName;
  final String? areaName;
  factory TourPlanReviewStop.fromJson(Map<String, dynamic> j) {
    final headquarter = j['headquarter'] is Map ? j['headquarter'] as Map : null;
    final placement = j['orgPlacement'] is Map ? j['orgPlacement'] as Map : null;
    final route = placement?['route'] is Map ? placement!['route'] as Map : null;
    final area = placement?['area'] is Map ? placement!['area'] as Map : null;
    return TourPlanReviewStop(
      id: (j['id'] ?? '').toString(), type: (j['type'] ?? '').toString(),
      name: (j['name'] ?? 'Unknown client').toString(), sequence: (j['sequence'] as num?)?.toInt() ?? 0,
      code: j['code']?.toString(), city: j['city']?.toString(),
      headquarterName: headquarter?['name']?.toString(), routeName: route?['name']?.toString(),
      areaName: area?['name']?.toString(),
    );
  }
}

/// A client with saved coordinates found near a chosen centre point.
class NearbyStop {
  const NearbyStop({
    required this.type,
    required this.id,
    required this.name,
    required this.lat,
    required this.lng,
    required this.distanceKm,
    this.code,
    this.city,
  });

  final String type; // doctor | chemist | stockist | farm
  final String id;
  final String name;
  final String? code;
  final String? city;
  final double lat;
  final double lng;
  final double distanceKm;

  /// Ids are only unique within a type, so selection is keyed on both.
  String get key => '$type:$id';

  factory NearbyStop.fromJson(Map<String, dynamic> j) => NearbyStop(
        type: (j['type'] as String?) ?? 'doctor',
        id: (j['id'] ?? '').toString(),
        name: (j['name'] as String?) ?? 'Unnamed',
        code: j['code'] as String?,
        city: j['city'] as String?,
        lat: (j['lat'] as num?)?.toDouble() ?? 0,
        lng: (j['lng'] as num?)?.toDouble() ?? 0,
        distanceKm: (j['distanceKm'] as num?)?.toDouble() ?? 0,
      );
}

/// An organisation Route under the selected operational Headquarter.
/// This is distinct from a day's optimised visiting order.
class TourPlanOrgRoute {
  const TourPlanOrgRoute({
    required this.id,
    required this.name,
    required this.total,
    required this.doctors,
    required this.chemists,
    required this.stockists,
    required this.farms,
  });

  final String id;
  final String name;
  final int total;
  final int doctors;
  final int chemists;
  final int stockists;
  final int farms;

  factory TourPlanOrgRoute.fromJson(Map<String, dynamic> j) {
    final counts = j['counts'] is Map
        ? Map<String, dynamic>.from(j['counts'] as Map)
        : const <String, dynamic>{};
    return TourPlanOrgRoute(
      id: (j['id'] ?? '').toString(),
      name: (j['name'] ?? 'Route').toString(),
      total: (counts['total'] as num?)?.toInt() ?? 0,
      doctors: (counts['doctor'] as num?)?.toInt() ?? 0,
      chemists: (counts['chemist'] as num?)?.toInt() ?? 0,
      stockists: (counts['stockist'] as num?)?.toInt() ?? 0,
      farms: (counts['farm'] as num?)?.toInt() ?? 0,
    );
  }
}

class TourPlanRouteClient {
  const TourPlanRouteClient({
    required this.id,
    required this.type,
    required this.name,
    required this.routeId,
    required this.routeName,
    this.areaId,
    this.areaName,
    this.code,
    this.city,
    this.tier,
    this.subtitle,
    this.hasCoordinates = false,
  });

  final String id;
  final String type;
  final String name;
  final String routeId;
  final String routeName;
  final String? areaId;
  final String? areaName;
  final String? code;
  final String? city;
  final String? tier;
  final String? subtitle;
  final bool hasCoordinates;
  String get key => '$type:$id';

  factory TourPlanRouteClient.fromJson(Map<String, dynamic> j) {
    final route = j['route'] is Map ? Map<String, dynamic>.from(j['route'] as Map) : const <String, dynamic>{};
    final area = j['area'] is Map ? Map<String, dynamic>.from(j['area'] as Map) : null;
    return TourPlanRouteClient(
      id: (j['id'] ?? '').toString(),
      type: (j['type'] ?? 'doctor').toString(),
      name: (j['name'] ?? 'Unnamed client').toString(),
      routeId: (route['id'] ?? '').toString(),
      routeName: (route['name'] ?? 'Route').toString(),
      areaId: area?['id']?.toString(),
      areaName: area?['name']?.toString(),
      code: j['code']?.toString(),
      city: j['city']?.toString(),
      tier: j['tier']?.toString(),
      subtitle: (j['specialty'] ?? j['ownerName'])?.toString(),
      hasCoordinates: j['hasCoordinates'] == true,
    );
  }
}

class GeocodeResult {
  const GeocodeResult({required this.displayName, required this.lat, required this.lng});
  final String displayName;
  final double lat;
  final double lng;

  factory GeocodeResult.fromJson(Map<String, dynamic> j) => GeocodeResult(
        displayName: (j['displayName'] as String?) ?? '',
        lat: (j['lat'] as num?)?.toDouble() ?? 0,
        lng: (j['lng'] as num?)?.toDouble() ?? 0,
      );
}

class RouteOptimization {
  const RouteOptimization({
    required this.order,
    required this.estimatedKm,
    required this.estimatedMinutes,
    this.geometry = const [],
  });

  /// Indices into the request's stop list, in visiting order.
  final List<int> order;
  final double estimatedKm;
  final int estimatedMinutes;

  /// The driving line between the stops, decoded from OSRM's encoded polyline.
  ///
  /// `POST /tour-plan/optimize` has always returned this and no client ever
  /// read it, so an "optimised" route could only be seen as a reordered list —
  /// never as the roads it actually follows.
  final List<({double lat, double lng})> geometry;

  factory RouteOptimization.fromJson(Map<String, dynamic> j) => RouteOptimization(
        order: ((j['order'] as List?) ?? const [])
            .whereType<num>()
            .map((n) => n.toInt())
            .toList(),
        estimatedKm: (j['estimatedKm'] as num?)?.toDouble() ?? 0,
        estimatedMinutes: (j['estimatedMinutes'] as num?)?.toInt() ?? 0,
        geometry: decodePolyline(j['geometry'] as String?),
      );
}

/// Decode an encoded polyline into coordinates.
///
/// Google's algorithm, which is what OSRM emits at the default precision of 5.
/// Written out rather than pulled from a package: it is twenty lines, and the
/// alternative is a dependency for one function.
///
/// Malformed input yields the points decoded so far rather than throwing — a
/// truncated geometry should degrade to a shorter line, not break the planner.
List<({double lat, double lng})> decodePolyline(String? encoded, {int precision = 5}) {
  if (encoded == null || encoded.isEmpty) return const [];
  final factor = math.pow(10, precision).toDouble();
  final points = <({double lat, double lng})>[];
  var index = 0;
  var lat = 0;
  var lng = 0;

  int? readValue() {
    var result = 0;
    var shift = 0;
    while (true) {
      if (index >= encoded.length) return null;
      final byte = encoded.codeUnitAt(index++) - 63;
      if (byte < 0) return null;
      result |= (byte & 0x1f) << shift;
      shift += 5;
      if (byte < 0x20) break;
      // 32 bits is the widest a legal value can be; beyond that the string is
      // corrupt and would otherwise loop until the buffer ran out.
      if (shift > 35) return null;
    }
    return (result & 1) != 0 ? ~(result >> 1) : result >> 1;
  }

  while (index < encoded.length) {
    final dLat = readValue();
    if (dLat == null) break;
    final dLng = readValue();
    if (dLng == null) break;
    lat += dLat;
    lng += dLng;
    points.add((lat: lat / factor, lng: lng / factor));
  }
  return points;
}

class TourPlanApi {
  TourPlanApi(this._dio);
  final Dio _dio;

  Future<TourPlan?> mine(String month) async {
    final r = await _dio.get<dynamic>('/tour-plan/me', queryParameters: {'month': month});
    final plan = r.data is Map ? r.data['plan'] : null;
    return plan is Map<String, dynamic> ? TourPlan.fromJson(plan) : null;
  }

  /// Plans visible to the caller — own for a rep, the team's for a manager.
  Future<List<TourPlan>> list({String? month, TourPlanStatus? status, String? mrId}) async {
    final r = await _dio.get<dynamic>('/tour-plan', queryParameters: {
      if (month != null) 'month': month,
      if (status != null) 'status': status.wire,
      if (mrId != null) 'mrId': mrId,
    });
    return _items(r.data);
  }

  /// Manager queue — plans awaiting a decision (`submitted` + `revision_requested`).
  Future<List<TourPlan>> pending() async {
    final r = await _dio.get<dynamic>('/tour-plan/pending');
    return _items(r.data);
  }

  Future<TourPlan> byId(String id) async {
    final r = await _dio.get<dynamic>('/tour-plan/$id');
    return TourPlan.fromJson(r.data as Map<String, dynamic>);
  }

  static List<TourPlan> _items(Object? data) {
    final raw = data is Map ? data['items'] : data;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(TourPlan.fromJson).toList();
  }

  Future<TourPlan> save(String month, List<TourPlanDay> days, {int? expectedVersion}) async {
    final r = await _dio.post<dynamic>('/tour-plan', data: {
      'month': month,
      if (expectedVersion != null) 'expectedVersion': expectedVersion,
      'sampleSnapshotVersion': 1,
      'detailingSnapshotVersion': 1,
      'days': days.map((d) => d.toJson()).toList(),
    });
    return TourPlan.fromJson(r.data as Map<String, dynamic>);
  }

  /// Delete a draft/revising plan (409 in any other state).
  Future<void> delete(String id) => _dio.delete<dynamic>('/tour-plan/$id');

  Future<TourPlan> submit(String id) async {
    final r = await _dio.patch<dynamic>('/tour-plan/$id/submit');
    return TourPlan.fromJson(r.data as Map<String, dynamic>);
  }

  Future<void> submitAddedDays(
    String id,
    List<TourPlanDay> days, {
    int? expectedVersion,
    String? comment,
  }) async {
    await _dio.post<dynamic>('/tour-plan/$id/amendments', data: {
      'days': days.map((day) => day.toJson()).toList(),
      if (expectedVersion != null) 'expectedVersion': expectedVersion,
      if (comment != null && comment.trim().isNotEmpty) 'comment': comment.trim(),
    });
  }

  Future<TourPlanAmendmentsResult> amendments(String id) async {
    final r = await _dio.get<dynamic>('/tour-plan/$id/amendments');
    final raw = r.data is Map ? r.data['items'] : null;
    final items = raw is! List ? const <TourPlanAmendment>[] : raw.whereType<Map>()
        .map((row) => TourPlanAmendment.fromJson(Map<String, dynamic>.from(row)))
        .toList();
    return TourPlanAmendmentsResult(
      items: items,
      enabled: r.data is Map && r.data['enabled'] == true,
    );
  }

  Future<List<TourPlanAmendment>> pendingAmendments() async {
    final r = await _dio.get<dynamic>('/tour-plan/amendments/pending');
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw.whereType<Map>()
        .map((row) => TourPlanAmendment.fromJson(Map<String, dynamic>.from(row)))
        .toList();
  }

  Future<void> resubmitAmendment(
    String id,
    List<TourPlanDay> days, {
    String? comment,
  }) =>
      _dio.patch<dynamic>('/tour-plan/amendments/$id/resubmit', data: {
        'days': days.map((day) => day.toJson()).toList(),
        if (comment != null && comment.trim().isNotEmpty) 'comment': comment.trim(),
      });

  Future<void> withdrawAmendment(String id) =>
      _dio.patch<dynamic>('/tour-plan/amendments/$id/withdraw');

  Future<void> approveAmendment(String id, {String? comment}) =>
      _dio.patch<dynamic>('/tour-plan/amendments/$id/approve',
          data: {if (comment != null && comment.isNotEmpty) 'comment': comment});

  Future<void> returnAmendment(String id, {String? comment}) =>
      _dio.patch<dynamic>('/tour-plan/amendments/$id/return',
          data: {if (comment != null && comment.isNotEmpty) 'comment': comment});

  // The API has offered these since the approval workflow shipped, but mobile
  // only ever wired create + submit — so a rep could not take back a plan they
  // had just sent, and a manager could not decide one away from a desk.

  /// Pull back a submitted plan (409 unless it is still `submitted`).
  Future<TourPlan> withdraw(String id) async {
    final r = await _dio.patch<dynamic>('/tour-plan/$id/withdraw');
    return TourPlan.fromJson(r.data as Map<String, dynamic>);
  }

  /// Ask to reopen an already-approved plan.
  Future<TourPlan> requestRevision(String id, {String? comment}) async {
    final r = await _dio.patch<dynamic>(
      '/tour-plan/$id/request-revision',
      data: {if (comment != null && comment.isNotEmpty) 'comment': comment},
    );
    return TourPlan.fromJson(r.data as Map<String, dynamic>);
  }

  /// Manager decision. `comment` becomes `approverComment` on the plan.
  ///
  /// On a `revision_requested` plan the server reads this as *granting* the
  /// rep's request (→ `revising`) rather than a fresh approval.
  Future<TourPlan> approve(String id, {String? comment}) async {
    final r = await _dio.patch<dynamic>(
      '/tour-plan/$id/approve',
      data: {if (comment != null && comment.isNotEmpty) 'comment': comment},
    );
    return TourPlan.fromJson(r.data as Map<String, dynamic>);
  }

  /// Manager decision. On a `revision_requested` plan this *denies* the request
  /// and the plan stays approved; on a submitted plan it sends it back.
  Future<TourPlan> reject(String id, {String? comment}) async {
    final r = await _dio.patch<dynamic>(
      '/tour-plan/$id/reject',
      data: {if (comment != null && comment.isNotEmpty) 'comment': comment},
    );
    return TourPlan.fromJson(r.data as Map<String, dynamic>);
  }

  /// Clients with saved coordinates within [radiusKm] of a centre point.
  Future<List<NearbyStop>> nearby({
    required double lat,
    required double lng,
    double radiusKm = 10,
    String? types,
    String? territoryId,
  }) async {
    final r = await _dio.get<dynamic>('/tour-plan/nearby', queryParameters: {
      'lat': lat,
      'lng': lng,
      'radiusKm': radiusKm,
      if (types != null) 'types': types,
      if (territoryId != null && territoryId.isNotEmpty) 'territoryId': territoryId,
    });
    final raw = r.data is Map ? r.data['stops'] : null;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(NearbyStop.fromJson).toList();
  }

  Future<List<TourPlanOrgRoute>> orgRoutes(String territoryId) async {
    final r = await _dio.get<dynamic>('/tour-plan/org-routes', queryParameters: {
      'territoryId': territoryId,
    });
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => TourPlanOrgRoute.fromJson(Map<String, dynamic>.from(row)))
        .where((route) => route.id.isNotEmpty)
        .toList();
  }

  Future<List<TourPlanRouteClient>> orgRouteClients(
      String territoryId, String routeId) async {
    final r = await _dio.get<dynamic>('/tour-plan/org-routes/$routeId/clients',
        queryParameters: {'territoryId': territoryId});
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((row) => TourPlanRouteClient.fromJson(Map<String, dynamic>.from(row)))
        .where((client) => client.id.isNotEmpty && client.routeId.isNotEmpty)
        .toList();
  }

  /// Persist a day's visiting order without reopening the plan.
  ///
  /// `PATCH /tour-plan/days/:date/order` is a deliberate exception to the
  /// approval lock: *what* was planned still needs a revision request, but the
  /// order a rep works it in is theirs, and a route optimised from where they
  /// actually started is the normal case.
  ///
  /// [date] is `YYYY-MM-DD`. Every id must already be planned for that day —
  /// the server rejects anything else, so this cannot move a stop between days.
  Future<List<String>> saveDayOrder(String date, List<String> order) async {
    final r = await _dio.patch<dynamic>(
      '/tour-plan/days/$date/order',
      data: {'order': order},
    );
    final data = r.data;
    final saved = data is Map ? data['order'] : null;
    return saved is List ? saved.map((e) => e.toString()).toList() : order;
  }

  /// Forward-geocode a place name (OpenStreetMap / Nominatim, server-side).
  Future<List<GeocodeResult>> geocode(String query) async {
    final r = await _dio.get<dynamic>('/tour-plan/geocode', queryParameters: {'q': query});
    final raw = r.data is Map ? r.data['results'] : null;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(GeocodeResult.fromJson).toList();
  }

  /// Best visiting order for 2–25 stops.
  Future<RouteOptimization> optimize(List<({String id, double lat, double lng})> stops) async {
    final r = await _dio.post<dynamic>('/tour-plan/optimize', data: {
      'stops': stops.map((s) => {'id': s.id, 'lat': s.lat, 'lng': s.lng}).toList(),
    });
    return RouteOptimization.fromJson(r.data as Map<String, dynamic>);
  }
}

final tourPlanApiProvider = Provider<TourPlanApi>((ref) => TourPlanApi(ref.watch(apiClientProvider)));

final myTourPlanProvider = FutureProvider.family<TourPlan?, String>(
  (ref, month) async {
    final plan = await cachedScreenRead<TourPlan?>(ref, preferNetwork: ref.state.hasValue,
        path: '/tour-plan/me',
        module: 'tour_plan',
        query: {'month': month},
        decode: (data) => data is Map && data['plan'] is Map
            ? TourPlan.fromJson(Map<String, dynamic>.from(data['plan'] as Map))
            : null,
        publish: (value) {
          _warmApprovedDetailing(ref, value);
          ref.state = AsyncData(value);
        },
        reject: (e, s) => ref.state = AsyncError(e, s));
    _warmApprovedDetailing(ref, plan);
    return plan;
  },
);

void _warmApprovedDetailing(Ref ref, TourPlan? plan) {
    if (plan?.status == TourPlanStatus.approved) {
      unawaited(reconcileDetailingAssetCache(ref).catchError((_) {}));
      final today = DateTime.now();
      final horizon = today.add(const Duration(days: 14));
      for (final day in plan!.days.where((day) => !day.date.isBefore(DateTime(today.year, today.month, today.day)) && day.date.isBefore(horizon))) {
        for (final item in day.detailingPlans) {
          if (item.assetVersion != null) {
            unawaited(ref.read(detailingAssetBytesProvider((id: item.assetId, version: item.assetVersion!)).future)
              .catchError((_) => Uint8List(0)));
          }
        }
      }
    }
}

/// Manager approval queue. Reps get a 403 here, so only read it behind a
/// permission check.
final pendingTourPlansProvider = FutureProvider<List<TourPlan>>(
  (ref) => ref.watch(tourPlanApiProvider).pending(),
);

final tourPlanAmendmentsProvider =
    FutureProvider.family<TourPlanAmendmentsResult, String>(
  (ref, id) => ref.watch(tourPlanApiProvider).amendments(id),
);

final pendingTourPlanAmendmentsProvider =
    FutureProvider<List<TourPlanAmendment>>(
  (ref) => ref.watch(tourPlanApiProvider).pendingAmendments(),
);

/// Every plan the caller can see for a month — the manager's team view.
final teamTourPlansProvider = FutureProvider.family<List<TourPlan>, String>(
  (ref, month) => ref.watch(tourPlanApiProvider).list(month: month),
);

/// A single plan with its days, for reviewing one from the team list.
final tourPlanByIdProvider = FutureProvider.family<TourPlan, String>(
  (ref, id) => ref.watch(tourPlanApiProvider).byId(id),
);
