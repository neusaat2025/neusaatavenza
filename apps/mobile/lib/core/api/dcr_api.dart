import 'dart:async';
import '../location/field_day_tracking_service.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';
import '../models/product_units.dart';
import 'json_num.dart';

enum DcrStatus { draft, pending, approved, rejected }

extension DcrStatusX on DcrStatus {
  // "pending" in the UI maps to "submitted" in the API.
  String get apiValue => switch (this) {
        DcrStatus.draft => 'draft',
        DcrStatus.pending => 'submitted',
        DcrStatus.approved => 'approved',
        DcrStatus.rejected => 'rejected',
      };

  String get label => switch (this) {
        DcrStatus.draft => 'Ready to submit',
        DcrStatus.pending => 'Awaiting manager review',
        DcrStatus.approved => 'Approved',
        DcrStatus.rejected => 'Returned for correction',
      };

  /// Only a submitted report can be decided on, and only a draft can be
  /// edited or submitted — the API enforces both.
  bool get isPending => this == DcrStatus.pending;

  static DcrStatus fromApi(String v) => switch (v) {
        'approved' => DcrStatus.approved,
        'rejected' => DcrStatus.rejected,
        'draft' || 'hold' => DcrStatus.draft,
        'submitted' => DcrStatus.pending,
        _ => DcrStatus.draft,
      };
}

class DcrEntry {
  const DcrEntry({
    required this.id,
    required this.date,
    required this.status,
    required this.repName,
    required this.visitsCount,
    this.repId,
    this.doctorName,
    this.specialty,
    this.isJointWork = false,
    this.jointWithIds = const [],
    this.hasDeviation = false,
    this.deviationReason,
    this.currentApproverId,
    this.approverComment,
    this.approvedAt,
    this.submissionDueAt,
    this.submissionSource,
    this.workflowVersion = 0,
    this.integrityReviewRequired = false,
    this.currentReviewerName,
    this.allowedActions = const [],
  });

  final String id;
  final DateTime date;
  final DcrStatus status;
  final String repName;
  final int visitsCount;

  /// Needed to tell a rep's own draft from a teammate's — the API scopes
  /// submit and edit to `repId == sub`, so offering them on someone else's
  /// draft only ever produced a 404.
  final String? repId;

  final String? doctorName;
  final String? specialty;
  final bool isJointWork;
  final List<String> jointWithIds;
  final bool hasDeviation;
  final String? deviationReason;

  /// Who this report is waiting on, or null once it has been decided.
  ///
  /// The decide buttons are shown to that person and nobody else. Holding the
  /// manager role is not the test: a report is addressed to the submitter's
  /// immediate manager and stays with them until they decide it or hand it up,
  /// so a manager two rungs above can see it and still not be its approver.
  final String? currentApproverId;
  final String? approverComment;
  final DateTime? approvedAt;
  final DateTime? submissionDueAt;
  final String? submissionSource;
  final int workflowVersion;
  final bool integrityReviewRequired;
  final String? currentReviewerName;
  final List<String> allowedActions;

  factory DcrEntry.fromJson(Map<String, dynamic> j) => DcrEntry(
        id: (j['id'] ?? '').toString(),
        date: DateTime.tryParse((j['date'] ?? j['createdAt'] ?? '').toString())
                ?.toLocal() ??
            DateTime.now(),
        status: DcrStatusX.fromApi((j['status'] ?? 'submitted').toString()),
        repId: (j['repId'] ?? (j['rep'] is Map ? j['rep']['id'] : null))
            ?.toString(),
        repName: (j['rep'] is Map ? j['rep']['name'] : null) as String? ??
            (j['repName'] as String? ?? 'Rep'),
        visitsCount: (j['visitsCount'] as num?)?.toInt() ?? 0,
        doctorName: j['doctorName'] as String?,
        specialty: j['specialty'] as String?,
        isJointWork: j['isJointWork'] == true,
        jointWithIds: ((j['jointWithIds'] as List?) ?? const [])
            .whereType<String>()
            .toList(),
        hasDeviation: j['hasDeviation'] == true,
        deviationReason: j['deviationReason'] as String?,
        currentApproverId: j['currentApproverId'] as String?,
        approverComment: j['approverComment'] as String?,
        approvedAt:
            DateTime.tryParse((j['approvedAt'] ?? '').toString())?.toLocal(),
        submissionDueAt:
            DateTime.tryParse((j['submissionDueAt'] ?? '').toString())
                ?.toLocal(),
        submissionSource: j['submissionSource'] as String?,
        workflowVersion: (j['workflowVersion'] as num?)?.toInt() ?? 0,
        integrityReviewRequired: j['integrityReviewRequired'] == true,
        currentReviewerName: j['currentReviewer'] is Map
            ? (j['currentReviewer']['name'] as String?)
            : null,
        allowedActions: (j['allowedActions'] as List?)
                ?.map((value) => value.toString())
                .toList() ??
            const [],
      );
}

/// One server page of reports.
/// Today's report and the day behind it, from `GET /dcr/day/:date`.
///
/// The report is created at check-in, so on a working day this normally exists.
/// It can still be null — an offline check-in that has not synced, or a day the
/// rep never started — and the day is real either way, so the banner shows the
/// work rather than an empty box.
class DcrDayReport {
  const DcrDayReport({
    required this.date,
    required this.day,
    this.dcrId,
    this.status,
    this.canSubmit = false,
    this.approverComment,
    this.blockingReason,
    this.activeVisitId,
    this.activeSessionId,
    this.currentReviewerName,
  });

  final String date;
  final DcrDay day;
  final String? dcrId;
  final DcrStatus? status;

  /// Server-decided, so the button and the endpoint cannot disagree.
  final bool canSubmit;

  /// Present when the last decision was a rejection — the reason to fix.
  final String? approverComment;
  final String? blockingReason;
  final String? activeVisitId;
  final String? activeSessionId;
  final String? currentReviewerName;

  bool get isRejected => status == DcrStatus.rejected;

  factory DcrDayReport.fromJson(Map<String, dynamic> j) {
    final dcr = (j['dcr'] as Map?)?.cast<String, dynamic>();
    return DcrDayReport(
      date: (j['date'] ?? '').toString(),
      day: j['day'] is Map
          ? DcrDay.fromJson(Map<String, dynamic>.from(j['day'] as Map))
          : const DcrDay(date: ''),
      dcrId: dcr?['id']?.toString(),
      status: dcr == null
          ? null
          : DcrStatusX.fromApi((dcr['status'] ?? 'draft').toString()),
      canSubmit: j['canSubmit'] == true,
      approverComment: dcr?['approverComment'] as String?,
      blockingReason: j['blockingReason'] as String?,
      activeVisitId: j['activeVisitId'] as String?,
      activeSessionId: j['activeSession'] is Map
          ? j['activeSession']['sessionId']?.toString()
          : null,
      currentReviewerName: j['currentReviewer'] is Map
          ? j['currentReviewer']['name']?.toString()
          : null,
    );
  }
}

class DcrPage {
  const DcrPage({
    required this.items,
    required this.page,
    required this.total,
    required this.totalPages,
  });

  final List<DcrEntry> items;
  final int page;
  final int total;
  final int totalPages;

  bool get hasMore => page < totalPages;

  static const empty = DcrPage(items: [], page: 1, total: 0, totalPages: 1);
}

class DcrSample {
  const DcrSample({
    required this.productName,
    required this.quantity,
    this.visitId,
    this.units = const ProductUnits(),
  });
  final String productName;
  final int quantity;
  final String? visitId;
  final ProductUnits units;

  factory DcrSample.fromJson(Map<String, dynamic> j) => DcrSample(
        productName:
            (j['product'] is Map ? j['product']['name'] : null) as String? ??
                '—',
        quantity: (j['quantity'] as num?)?.toInt() ?? 1,
        visitId: j['visitId']?.toString(),
        units: ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
      );
}

/// One product where what was planned and what was handed over differ.
///
/// A read-model. Under "a plan is only a plan" the units never left the
/// territory shelf, so approving the report returns nothing — the value here is
/// letting a reviewer see the difference before they approve.
class DcrSampleVariance {
  const DcrSampleVariance({
    this.units = const ProductUnits(),
    required this.doctorName,
    required this.productName,
    required this.planned,
    required this.given,
  });

  factory DcrSampleVariance.fromJson(Map<String, dynamic> j) =>
      DcrSampleVariance(
        units: ProductUnits.fromJson(Map<String,dynamic>.from(j['unitSnapshot'] as Map? ?? {})),
        doctorName: j['doctorName']?.toString(),
        productName: j['productName']?.toString() ?? '—',
        planned: (j['planned'] as num?)?.toInt() ?? 0,
        given: (j['given'] as num?)?.toInt() ?? 0,
      );

  final String? doctorName;
  final String productName;
  final int planned;
  final int given;
  final ProductUnits units;

  /// Negative is short of plan; positive is extra or unplanned.
  int get difference => given - planned;
  bool get isShort => difference < 0;
}

class DcrExpense {
  const DcrExpense(
      {required this.id,
      required this.category,
      required this.amount,
      required this.status});
  final String id;
  final String category;
  final double amount;
  final String status;

  factory DcrExpense.fromJson(Map<String, dynamic> j) => DcrExpense(
        id: (j['id'] ?? '').toString(),
        category: (j['category'] as String?) ?? 'other',
        amount: jsonDouble(j['amount']),
        status: (j['status'] as String?) ?? 'pending',
      );
}

/// A teammate credited on a joint-work report.
class DcrTeammate {
  const DcrTeammate({required this.id, required this.name});
  final String id;
  final String name;

  factory DcrTeammate.fromJson(Map<String, dynamic> j) => DcrTeammate(
        id: (j['id'] ?? '').toString(),
        name: (j['name'] as String?) ?? 'Teammate',
      );
}

/// One visit as the day view reports it — any entity type, not just doctors.
class DcrDayVisit {
  const DcrDayVisit({
    required this.id,
    required this.targetType,
    required this.targetName,
    required this.status,
    required this.isPlanned,
    required this.scheduledAt,
    this.targetCode,
    this.city,
    this.completedAt,
    this.durationMinutes,
    this.hasLocation = false,
    this.notes,
    this.sampleCount = 0,
    this.detailings = const [],
  });

  final String id;
  final String targetType;
  final String targetName;
  final String? targetCode;
  final String? city;
  final String status;
  final bool isPlanned;
  final DateTime scheduledAt;
  final DateTime? completedAt;
  final int? durationMinutes;
  final bool hasLocation;
  final String? notes;
  final int sampleCount;
  final List<DcrDetailing> detailings;

  bool get isCompleted => status == 'completed';
  bool get isMissed => status == 'missed';

  factory DcrDayVisit.fromJson(Map<String, dynamic> j) => DcrDayVisit(
        id: (j['id'] ?? '').toString(),
        targetType: (j['targetType'] as String?) ?? 'doctor',
        targetName: (j['targetName'] as String?) ?? '—',
        targetCode: j['targetCode'] as String?,
        city: j['city'] as String?,
        status: (j['status'] as String?) ?? 'planned',
        isPlanned: j['isPlanned'] == true,
        scheduledAt:
            DateTime.tryParse((j['scheduledAt'] ?? '').toString())?.toLocal() ??
                DateTime.now(),
        completedAt:
            DateTime.tryParse((j['completedAt'] ?? '').toString())?.toLocal(),
        durationMinutes: (j['durationMinutes'] as num?)?.toInt(),
        hasLocation: j['hasLocation'] == true,
        notes: j['notes'] as String?,
        sampleCount: (j['sampleCount'] as num?)?.toInt() ?? 0,
        detailings: ((j['detailings'] as List?) ?? const []).whereType<Map>()
          .map((row) => DcrDetailing.fromJson(Map<String, dynamic>.from(row))).toList(),
      );
}

class DcrDetailing {
  const DcrDetailing({required this.id, required this.assetTitle, required this.targetName,
    required this.status, required this.source, required this.classification, required this.occurredAt,
    this.visitId, this.productName, this.secondsViewed = 0, this.slidesViewed,
    this.reaction, this.skipReason});
  final String id;
  final String? visitId;
  final String assetTitle;
  final String? productName;
  final String targetName;
  final String status;
  final String source;
  final String classification;
  final DateTime occurredAt;
  final int secondsViewed;
  final int? slidesViewed;
  final String? reaction;
  final String? skipReason;

  factory DcrDetailing.fromJson(Map<String, dynamic> j) => DcrDetailing(
    id: (j['id'] ?? '').toString(), visitId: j['visitId']?.toString(),
    assetTitle: (j['assetTitle'] ?? 'Material').toString(), productName: j['productName']?.toString(),
    targetName: (j['targetName'] ?? 'Client').toString(), status: (j['status'] ?? 'presented').toString(),
    source: (j['source'] ?? 'standalone').toString(), classification: (j['classification'] ?? 'additional').toString(),
    occurredAt: DateTime.tryParse((j['occurredAt'] ?? '').toString())?.toLocal() ?? DateTime.now(),
    secondsViewed: (j['secondsViewed'] as num?)?.toInt() ?? 0,
    slidesViewed: (j['slidesViewed'] as num?)?.toInt(), reaction: j['reaction']?.toString(),
    skipReason: j['skipReason']?.toString(),
  );
}

class DcrDetailingSummary {
  const DcrDetailingSummary({this.planned = 0, this.plannedPresented = 0, this.plannedSkipped = 0,
    this.plannedUnresolved = 0, this.additionalPresented = 0, this.repeatedPresented = 0,
    this.standalonePresented = 0});
  final int planned, plannedPresented, plannedSkipped, plannedUnresolved,
    additionalPresented, repeatedPresented, standalonePresented;
  factory DcrDetailingSummary.fromJson(Map<String, dynamic> j) => DcrDetailingSummary(
    planned: (j['planned'] as num?)?.toInt() ?? 0,
    plannedPresented: (j['plannedPresented'] as num?)?.toInt() ?? 0,
    plannedSkipped: (j['plannedSkipped'] as num?)?.toInt() ?? 0,
    plannedUnresolved: (j['plannedUnresolved'] as num?)?.toInt() ?? 0,
    additionalPresented: (j['additionalPresented'] as num?)?.toInt() ?? 0,
    repeatedPresented: (j['repeatedPresented'] as num?)?.toInt() ?? 0,
    standalonePresented: (j['standalonePresented'] as num?)?.toInt() ?? 0,
  );
}

/// Check-in, check-out and travel for the day.
class DcrSession {
  const DcrSession({
    required this.checkInAt,
    this.checkOutAt,
    this.distanceKm = 0,
    this.minutesWorked = 0,
  });

  final DateTime checkInAt;
  final DateTime? checkOutAt;
  final double distanceKm;
  final int minutesWorked;

  bool get isOpen => checkOutAt == null;

  factory DcrSession.fromJson(Map<String, dynamic> j) => DcrSession(
        checkInAt:
            DateTime.tryParse((j['checkInAt'] ?? '').toString())?.toLocal() ??
                DateTime.now(),
        checkOutAt:
            DateTime.tryParse((j['checkOutAt'] ?? '').toString())?.toLocal(),
        distanceKm: (j['distanceKm'] as num?)?.toDouble() ?? 0,
        minutesWorked: (j['minutesWorked'] as num?)?.toInt() ?? 0,
      );
}

/// The day a report describes, derived server-side from the source records.
///
/// The detail endpoint used to return counts plus `visit` — the legacy
/// per-visit link, which is null on every day-level report. Samples and
/// expenses were read off that null, which is why the screen was empty.
class DcrDay {
  const DcrDay({
    required this.date,
    this.session,
    this.plannedStops = 0,
    this.completedPlanned = 0,
    this.completed = 0,
    this.missed = 0,
    this.additional = 0,
    this.completedAdditional = 0,
    this.notAttempted = 0,
    this.visits = const [],
    this.samples = const [],
    this.sampleVariance = const [],
    this.detailings = const [],
    this.detailingSummary = const DcrDetailingSummary(),
    this.expenses = const [],
    this.orderCount = 0,
    this.orders = const [],
    this.rcpaCount = 0,
    this.eventCount = 0,
    this.expenseTotal = 0,
    this.gaps = const [],
  });

  final String date;
  final DcrSession? session;
  final int plannedStops;
  final int completedPlanned;
  final int completed;
  final int missed;
  final int additional;
  final int completedAdditional;
  final int notAttempted;
  final List<DcrDayVisit> visits;
  final List<DcrSample> samples;

  /// Only the products where planned and given differ.
  final List<DcrSampleVariance> sampleVariance;
  final List<DcrDetailing> detailings;
  final DcrDetailingSummary detailingSummary;
  final List<DcrExpense> expenses;
  final int orderCount;
  final List<Map<String, dynamic>> orders;
  final int rcpaCount;
  final int eventCount;
  final double expenseTotal;

  /// What still needs attention. Shown, never used to block submission.
  final List<String> gaps;

  factory DcrDay.fromJson(Map<String, dynamic> j) {
    final counts = (j['counts'] as Map?)?.cast<String, dynamic>() ?? const {};
    List<T> listOf<T>(Object? raw, T Function(Map<String, dynamic>) build) {
      if (raw is! List) return const [];
      return raw
          .whereType<Map>()
          .map((m) => build(Map<String, dynamic>.from(m)))
          .toList();
    }

    return DcrDay(
      date: (j['date'] ?? '').toString(),
      session: j['session'] is Map
          ? DcrSession.fromJson(Map<String, dynamic>.from(j['session'] as Map))
          : null,
      plannedStops: (counts['plannedStops'] as num?)?.toInt() ?? 0,
      completedPlanned: (counts['completedPlanned'] as num?)?.toInt() ??
          ((counts['completed'] as num?)?.toInt() ?? 0) -
              ((counts['completedAdditional'] as num?)?.toInt() ?? 0),
      completed: (counts['completed'] as num?)?.toInt() ?? 0,
      missed: (counts['missed'] as num?)?.toInt() ?? 0,
      additional: (counts['additional'] as num?)?.toInt() ?? 0,
      completedAdditional:
          (counts['completedAdditional'] as num?)?.toInt() ?? 0,
      notAttempted: (counts['notAttempted'] as num?)?.toInt() ?? 0,
      visits: listOf(j['visits'], DcrDayVisit.fromJson),
      samples: listOf(j['samples'], DcrSample.fromJson),
      sampleVariance: listOf(j['sampleVariance'], DcrSampleVariance.fromJson),
      detailings: listOf(j['detailings'], DcrDetailing.fromJson),
      detailingSummary: j['detailingSummary'] is Map
        ? DcrDetailingSummary.fromJson(Map<String, dynamic>.from(j['detailingSummary'] as Map))
        : const DcrDetailingSummary(),
      expenses: listOf(j['expenses'], DcrExpense.fromJson),
      orderCount: (j['orders'] as List?)?.length ?? 0,
      orders: (j['orders'] as List?)?.whereType<Map>().map((row) => Map<String, dynamic>.from(row)).toList() ?? const [],
      rcpaCount: (j['rcpa'] as List?)?.length ?? 0,
      eventCount: (j['events'] as List?)?.length ?? 0,
      expenseTotal: (j['expenseTotal'] as num?)?.toDouble() ?? 0,
      gaps: (j['gaps'] as List?)?.whereType<String>().toList() ?? const [],
    );
  }
}

class DcrAmendment {
  const DcrAmendment(
      {required this.id,
      required this.revision,
      required this.status,
      required this.visitIds,
      this.currentApproverId,
      this.decisionComment});
  final String id;
  final int revision;
  final String status;
  final List<String> visitIds;
  final String? currentApproverId;
  final String? decisionComment;

  factory DcrAmendment.fromJson(Map<String, dynamic> j) => DcrAmendment(
        id: (j['id'] ?? '').toString(),
        revision: (j['revision'] as num?)?.toInt() ?? 0,
        status: (j['status'] ?? 'draft').toString(),
        visitIds:
            (j['visitIds'] as List?)?.map((id) => id.toString()).toList() ??
                const [],
        currentApproverId: j['currentApproverId'] as String?,
        decisionComment: j['decisionComment'] as String?,
      );
}

class DcrDetailModel {
  const DcrDetailModel({
    this.day,
    this.plannedCount = 0,
    this.missedCount = 0,
    required this.id,
    required this.date,
    required this.status,
    required this.repName,
    required this.visitsCount,
    required this.samples,
    required this.expenses,
    required this.jointWith,
    this.repId,
    this.createdAt,
    this.isJointWork = false,
    this.hasDeviation = false,
    this.deviationReason,
    this.currentApproverId,
    this.approverComment,
    this.approvedAt,
    this.doctorName,
    this.specialty,
    this.city,
    this.notes,
    this.scheduledAt,
    this.completedAt,
    this.latitude,
    this.longitude,
    this.amendments = const [],
    this.postSubmissionActivity = const [],
    this.submissionDueAt,
    this.submissionSource,
    this.workflowVersion = 0,
    this.integrityReviewRequired = false,
    this.currentReviewerName,
    this.allowedActions = const [],
    this.blockingReason,
    this.activeVisitId,
    this.activeSessionId,
  });

  final String id;
  final DateTime date;
  final DateTime? createdAt;
  final DcrStatus status;
  final String repName;
  final String? repId;
  final int visitsCount;

  /// Stored on the report and previously never returned, so plan adherence
  /// could not be shown even though it was recorded.
  final int plannedCount;
  final int missedCount;

  /// The day itself. Null only against an API that predates it.
  final DcrDay? day;
  final List<DcrSample> samples;
  final List<DcrExpense> expenses;
  final List<DcrTeammate> jointWith;
  final bool isJointWork;
  final bool hasDeviation;
  final String? deviationReason;

  /// Who this report is waiting on, or null once it has been decided.
  ///
  /// The decide buttons are shown to that person and nobody else. Holding the
  /// manager role is not the test: a report is addressed to the submitter's
  /// immediate manager and stays with them until they decide it or hand it up,
  /// so a manager two rungs above can see it and still not be its approver.
  final String? currentApproverId;
  final String? approverComment;
  final DateTime? approvedAt;
  final String? doctorName;
  final String? specialty;
  final String? city;
  final String? notes;
  final DateTime? scheduledAt;
  final DateTime? completedAt;
  final double? latitude;
  final double? longitude;
  final List<DcrAmendment> amendments;
  final List<DcrDayVisit> postSubmissionActivity;
  final DateTime? submissionDueAt;
  final String? submissionSource;
  final int workflowVersion;
  final bool integrityReviewRequired;
  final String? currentReviewerName;
  final List<String> allowedActions;
  final String? blockingReason;
  final String? activeVisitId;
  final String? activeSessionId;

  bool get hasLocation => latitude != null && longitude != null;

  double get expenseTotal => expenses.fold(0, (sum, e) => sum + e.amount);

  factory DcrDetailModel.fromJson(Map<String, dynamic> j) {
    final visit = (j['visit'] as Map?)?.cast<String, dynamic>();
    final doctor = (visit?['doctor'] as Map?)?.cast<String, dynamic>();
    final rep = (j['rep'] as Map?)?.cast<String, dynamic>();

    List<T> listOf<T>(Object? raw, T Function(Map<String, dynamic>) build) {
      if (raw is! List) return const [];
      return raw
          .whereType<Map>()
          .map((m) => build(Map<String, dynamic>.from(m)))
          .toList();
    }

    return DcrDetailModel(
      id: (j['id'] ?? '').toString(),
      date: DateTime.tryParse((j['date'] ?? '').toString())?.toLocal() ??
          DateTime.now(),
      createdAt:
          DateTime.tryParse((j['createdAt'] ?? '').toString())?.toLocal(),
      status: DcrStatusX.fromApi((j['status'] ?? 'submitted').toString()),
      repId: rep?['id']?.toString(),
      repName: (rep?['name'] as String?) ?? 'Rep',
      visitsCount: (j['visitsCount'] as num?)?.toInt() ?? 0,
      isJointWork: j['isJointWork'] == true,
      plannedCount: (j['plannedCount'] as num?)?.toInt() ?? 0,
      missedCount: (j['missedCount'] as num?)?.toInt() ?? 0,
      day: j['day'] is Map
          ? DcrDay.fromJson(Map<String, dynamic>.from(j['day'] as Map))
          : null,
      jointWith: listOf(j['jointWith'], DcrTeammate.fromJson),
      hasDeviation: j['hasDeviation'] == true,
      deviationReason: j['deviationReason'] as String?,
      currentApproverId: j['currentApproverId'] as String?,
      approverComment: j['approverComment'] as String?,
      approvedAt:
          DateTime.tryParse((j['approvedAt'] ?? '').toString())?.toLocal(),
      doctorName: doctor?['name'] as String?,
      specialty: doctor?['specialty'] as String?,
      city: doctor?['city'] as String?,
      notes: visit?['notes'] as String?,
      scheduledAt: DateTime.tryParse((visit?['scheduledAt'] ?? '').toString())
          ?.toLocal(),
      completedAt: DateTime.tryParse((visit?['completedAt'] ?? '').toString())
          ?.toLocal(),
      latitude: (visit?['latitude'] as num?)?.toDouble(),
      longitude: (visit?['longitude'] as num?)?.toDouble(),
      amendments: listOf(j['amendments'], DcrAmendment.fromJson),
      postSubmissionActivity:
          listOf(j['postSubmissionActivity'], DcrDayVisit.fromJson),
      submissionDueAt:
          DateTime.tryParse((j['submissionDueAt'] ?? '').toString())?.toLocal(),
      submissionSource: j['submissionSource'] as String?,
      workflowVersion: (j['workflowVersion'] as num?)?.toInt() ?? 0,
      integrityReviewRequired: j['integrityReviewRequired'] == true,
      currentReviewerName: j['currentReviewer'] is Map
          ? (j['currentReviewer']['name'] as String?)
          : null,
      allowedActions: (j['allowedActions'] as List?)
              ?.map((value) => value.toString())
              .toList() ??
          const [],
      blockingReason: j['blockingReason'] as String?,
      activeVisitId: j['activeVisitId'] as String?,
      activeSessionId: j['activeSession'] is Map
          ? j['activeSession']['sessionId'] as String?
          : null,
      samples: listOf(visit?['samples'], DcrSample.fromJson),
      expenses: listOf(visit?['expenses'], DcrExpense.fromJson),
    );
  }
}

class DcrApi {
  DcrApi(this._dio, {this.onSubmitted});
  final void Function()? onSubmitted;
  final Dio _dio;

  /// One page of reports.
  ///
  /// `entityType`/`entityId` filter to days on which the rep called on that
  /// client. The old `doctorId` parameter still works, but it was the only
  /// filter offered *and* it never matched anything: the API resolved it
  /// through `visit.doctorId`, the legacy per-visit link, which is null on
  /// every day-level report.
  Future<DcrPage> list({
    DcrStatus? status,
    String? mrId,
    String? entityType,
    String? entityId,
    DateTime? from,
    DateTime? to,
    int page = 1,
    int limit = 50,
    String? scope,
  }) async {
    final r = await _dio.get<dynamic>('/dcr', queryParameters: {
      if (status != null) 'status': status.apiValue,
      if (mrId != null) 'mrId': mrId,
      if (entityType != null && entityId != null) 'entityType': entityType,
      if (entityId != null) 'entityId': entityId,
      if (from != null) 'from': from.toIso8601String(),
      if (to != null) 'to': to.toIso8601String(),
      'page': page,
      'limit': limit,
      if (scope != null) 'scope': scope,
    });
    final data = r.data;
    if (data is Map) {
      final raw = data['items'];
      return DcrPage(
        items: raw is List
            ? raw
                .whereType<Map<String, dynamic>>()
                .map(DcrEntry.fromJson)
                .toList()
            : const [],
        page: (data['page'] as num?)?.toInt() ?? page,
        total: (data['total'] as num?)?.toInt() ?? 0,
        totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
      );
    }
    if (data is List) {
      final items = data
          .whereType<Map<String, dynamic>>()
          .map(DcrEntry.fromJson)
          .toList();
      return DcrPage(items: items, page: 1, total: items.length, totalPages: 1);
    }
    return DcrPage.empty;
  }

  Future<DcrDetailModel> fetchDetail(String id) async {
    final r = await _dio.get<dynamic>('/dcr/$id');
    return DcrDetailModel.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  Future<void> approve(String id,
      {String? comment, int? expectedWorkflowVersion}) async {
    await _dio.patch<dynamic>('/dcr/$id/approve', data: {
      if (comment != null && comment.isNotEmpty) 'comment': comment,
      if (expectedWorkflowVersion != null)
        'expectedWorkflowVersion': expectedWorkflowVersion,
    });
  }

  Future<void> reject(String id, String comment,
      {int? expectedWorkflowVersion}) async {
    await _dio.patch<dynamic>('/dcr/$id/reject', data: {
      'comment': comment,
      if (expectedWorkflowVersion != null)
        'expectedWorkflowVersion': expectedWorkflowVersion
    });
  }

  Future<void> submit(String id, {int? expectedWorkflowVersion}) async {
    await _dio.patch<dynamic>('/dcr/$id/submit', data: {
      if (expectedWorkflowVersion != null)
        'expectedWorkflowVersion': expectedWorkflowVersion
    });
    onSubmitted?.call();
  }

  Future<void> submitAmendment(String id, int revision) async {
    await _dio.patch<dynamic>('/dcr/$id/amendments/$revision/submit');
    onSubmitted?.call();
  }

  Future<void> approveAmendment(String id, int revision,
      {String? comment}) async {
    await _dio.patch<dynamic>('/dcr/$id/amendments/$revision/approve', data: {
      if (comment != null && comment.isNotEmpty) 'comment': comment,
    });
  }

  Future<void> rejectAmendment(String id, int revision, String comment) async {
    await _dio.patch<dynamic>('/dcr/$id/amendments/$revision/reject',
        data: {'comment': comment});
  }

  /// The day's report by date. Returns the day even when no report exists yet.
  Future<DcrDayReport> dayReport(String date) async {
    final r = await _dio.get<dynamic>('/dcr/day/$date');
    return DcrDayReport.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// Edit one's own draft. The API accepts only these four fields and 409s
  /// (`not_a_draft`) once the report has been submitted.
  ///
  /// Mobile had no editing at all, so a rep who miscounted their visits or
  /// forgot to credit a teammate had to ask a manager to reject the report.
  Future<void> edit(
    String id, {
    int? visitsCount,
    List<String>? jointWithIds,
    bool? hasDeviation,
    String? deviationReason,
  }) async {
    await _dio.patch<dynamic>('/dcr/$id', data: {
      if (visitsCount != null) 'visitsCount': visitsCount,
      if (jointWithIds != null) 'jointWithIds': jointWithIds,
      if (hasDeviation != null) 'hasDeviation': hasDeviation,
      // Nullable server-side: sending null clears a stale reason when the
      // deviation flag is turned back off.
      if (hasDeviation != null)
        'deviationReason': (hasDeviation && (deviationReason ?? '').isNotEmpty)
            ? deviationReason
            : null,
    });
  }

  /// Approve many at once. Only draft/submitted rows are affected; the API
  /// returns how many it actually changed.
  Future<int> bulkApprove(List<String> ids) async {
    final r =
        await _dio.patch<dynamic>('/dcr/bulk-approve', data: {'dcrIds': ids});
    return (r.data is Map ? (r.data['count'] as num?)?.toInt() : null) ?? 0;
  }

  Future<int> bulkReject(List<String> ids, {String? comment}) async {
    final r = await _dio.patch<dynamic>('/dcr/bulk-reject', data: {
      'dcrIds': ids,
      if (comment != null && comment.isNotEmpty) 'comment': comment,
    });
    return (r.data is Map ? (r.data['count'] as num?)?.toInt() : null) ?? 0;
  }
}

final dcrApiProvider =
    Provider<DcrApi>((ref) => DcrApi(ref.watch(apiClientProvider), onSubmitted: () => unawaited(ref.read(fieldDayTrackingServiceProvider).flush())));

/// Everything the list screen filters on. `null` status means "all".
typedef DcrQuery = ({
  DcrStatus? status,
  String? mrId,
  String? entityType,
  String? entityId,
  DateTime? from,
  DateTime? to,
  int page,
  String? scope,
});

const kDcrQuery = (
  status: null,
  mrId: null,
  entityType: null,
  entityId: null,
  from: null,
  to: null,
  page: 1,
  scope: null,
) as DcrQuery;

final dcrPageProvider = FutureProvider.family<DcrPage, DcrQuery>(
  (ref, q) => ref.watch(dcrApiProvider).list(
        status: q.status,
        mrId: q.mrId,
        entityType: q.entityType,
        entityId: q.entityId,
        from: q.from,
        to: q.to,
        page: q.page,
        scope: q.scope,
      ),
);

/// Count awaiting a decision, for the queue chip in the header.
final dcrPendingCountProvider = FutureProvider<int>((ref) async {
  final page =
      await ref.watch(dcrApiProvider).list(status: DcrStatus.pending, limit: 1);
  return page.total;
});

final dcrDetailProvider = FutureProvider.family<DcrDetailModel, String>(
  (ref, id) => ref.watch(dcrApiProvider).fetchDetail(id),
);

/// Today's report, for the banner on the DCR list.
///
/// Keyed by date so a day boundary crossed mid-session refetches rather than
/// showing yesterday.
final dcrTodayProvider = FutureProvider.family<DcrDayReport, String>(
  (ref, date) => ref.watch(dcrApiProvider).dayReport(date),
);

