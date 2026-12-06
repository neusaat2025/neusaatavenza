import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// The four event kinds `EventBody` accepts.
enum EventType { cme, camp, conference, rcpaMeet }

extension EventTypeX on EventType {
  String get wire => switch (this) {
        EventType.cme => 'cme',
        EventType.camp => 'camp',
        EventType.conference => 'conference',
        EventType.rcpaMeet => 'rcpa_meet',
      };

  String get label => switch (this) {
        EventType.cme => 'CME',
        EventType.camp => 'Camp',
        EventType.conference => 'Conference',
        EventType.rcpaMeet => 'RCPA Meet',
      };

  static EventType fromWire(String? v) => switch (v) {
        'camp' => EventType.camp,
        'conference' => EventType.conference,
        'rcpa_meet' => EventType.rcpaMeet,
        _ => EventType.cme,
      };
}

/// The registration lifecycle `RegBody` accepts.
enum RegStatus { invited, confirmed, attended, noShow }

extension RegStatusX on RegStatus {
  String get wire => this == RegStatus.noShow ? 'no_show' : name;

  String get label => switch (this) {
        RegStatus.invited => 'Invited',
        RegStatus.confirmed => 'Confirmed',
        RegStatus.attended => 'Attended',
        RegStatus.noShow => 'No show',
      };

  static RegStatus fromWire(String? v) => switch (v) {
        'confirmed' => RegStatus.confirmed,
        'attended' => RegStatus.attended,
        'no_show' => RegStatus.noShow,
        _ => RegStatus.invited,
      };
}

class CmeEvent {
  const CmeEvent({
    required this.id,
    required this.title,
    required this.type,
    required this.startsAt,
    this.venue,
    this.principalName,
    this.budget,
    this.registrations = 0,
    this.attended = 0,
    this.visibility = 'territories',
    this.territoryIds = const [],
    this.territoryNames = const [],
  });

  final String id;
  final String title;
  final EventType type;
  final DateTime startsAt;
  final String? venue;

  /// The list DTO has always sent this; the model just never read it.
  final String? principalName;
  final double? budget;
  final int registrations;
  final int attended;
  final String visibility;
  final List<String> territoryIds;
  final List<String> territoryNames;

  int get pct => registrations > 0 ? ((attended / registrations) * 100).round() : 0;

  /// Attendance as a bar fraction, clamped so an over-count cannot overflow.
  double get attendedFraction =>
      registrations > 0 ? (attended / registrations).clamp(0.0, 1.0) : 0.0;

  factory CmeEvent.fromJson(Map<String, dynamic> j) {
    // `registrations` is a count on the list/create/edit DTOs and a list on
    // the detail one. Reading it as one shape and being handed the other is
    // how the create path used to blow up; accept either.
    final raw = j['registrations'];
    final rawAttended = j['attended'];
    return CmeEvent(
      id: (j['id'] ?? '').toString(),
      title: (j['title'] as String?) ?? '',
      type: EventTypeX.fromWire(j['type'] as String?),
      startsAt:
          DateTime.tryParse((j['startsAt'] ?? '').toString())?.toLocal() ?? DateTime.now(),
      venue: j['venue'] as String?,
      principalName: j['principalName'] as String?,
      budget: (j['budget'] as num?)?.toDouble(),
      registrations: raw is List ? raw.length : (raw as num?)?.toInt() ?? 0,
      attended: raw is List
          ? raw
              .whereType<Map<String, dynamic>>()
              .where((r) => r['status'] == 'attended')
              .length
          : (rawAttended as num?)?.toInt() ?? 0,
      visibility: j['visibility']?.toString() ?? 'territories',
      territoryIds: (j['territories'] as List? ?? const []).whereType<Map>().map((row) => row['id']?.toString() ?? '').where((id) => id.isNotEmpty).toList(),
      territoryNames: (j['territories'] as List? ?? const []).whereType<Map>().map((row) => row['name']?.toString() ?? '').where((name) => name.isNotEmpty).toList(),
    );
  }
}

class EventRegistration {
  const EventRegistration({
    required this.id,
    required this.status,
    this.doctorId,
    this.doctorName,
    this.repId,
    this.repName,
    this.feedback,
  });

  final String id;
  final RegStatus status;

  /// Needed to mark a doctor as already invited in the invite search — the
  /// model dropped both ids, so that check was impossible.
  final String? doctorId;
  final String? doctorName;
  final String? repId;
  final String? repName;
  final String? feedback;

  bool get isDoctor => doctorId != null;
  String get displayName => doctorName ?? repName ?? '—';
  bool get hasFeedback => (feedback ?? '').trim().isNotEmpty;

  factory EventRegistration.fromJson(Map<String, dynamic> j) => EventRegistration(
        id: (j['id'] ?? '').toString(),
        status: RegStatusX.fromWire(j['status'] as String?),
        doctorId: j['doctorId'] as String?,
        doctorName: j['doctorName'] as String?,
        repId: j['repId'] as String?,
        repName: j['repName'] as String?,
        feedback: j['feedback'] as String?,
      );
}

class MyRegistration {
  const MyRegistration({required this.id, required this.status});
  final String id;
  final RegStatus status;

  factory MyRegistration.fromJson(Map<String, dynamic> j) => MyRegistration(
        id: (j['id'] ?? '').toString(),
        status: RegStatusX.fromWire(j['status'] as String?),
      );
}

class EventDoctorOption {
  const EventDoctorOption({required this.id, required this.name, required this.city, required this.specialty, required this.alreadyInvited, this.registrationStatus});
  final String id;
  final String name;
  final String city;
  final String specialty;
  final bool alreadyInvited;
  final String? registrationStatus;

  factory EventDoctorOption.fromJson(Map<String, dynamic> json) => EventDoctorOption(
    id: json['id']?.toString() ?? '',
    name: json['name']?.toString() ?? '',
    city: json['city']?.toString() ?? '',
    specialty: json['specialty']?.toString() ?? '',
    alreadyInvited: json['alreadyInvited'] == true,
    registrationStatus: json['registrationStatus']?.toString(),
  );
}

class EventDoctorPage {
  const EventDoctorPage({required this.items, this.nextCursor});
  final List<EventDoctorOption> items;
  final String? nextCursor;
}

class CmeEventDetail {
  const CmeEventDetail({
    required this.id,
    required this.title,
    required this.type,
    required this.startsAt,
    this.venue,
    this.principalName,
    this.budget,
    this.myRegistration,
    this.registrations = const [],
    this.visibility = 'territories',
    this.territoryIds = const [],
    this.territoryNames = const [],
  });

  final String id;
  final String title;
  final EventType type;
  final DateTime startsAt;
  final String? venue;
  final String? principalName;
  final double? budget;
  final MyRegistration? myRegistration;
  final List<EventRegistration> registrations;
  final String visibility;
  final List<String> territoryIds;
  final List<String> territoryNames;

  int get attendedCount =>
      registrations.where((r) => r.status == RegStatus.attended).length;

  int get pct => registrations.isNotEmpty
      ? ((attendedCount / registrations.length) * 100).round()
      : 0;

  double get attendedFraction => registrations.isEmpty
      ? 0.0
      : (attendedCount / registrations.length).clamp(0.0, 1.0);

  /// Doctors already on the invite list, so the search can show "Invited"
  /// instead of offering a duplicate — the register route upserts, but the
  /// button would silently reset a confirmed doctor back to invited.
  Set<String> get invitedDoctorIds =>
      registrations.map((r) => r.doctorId).whereType<String>().toSet();

  factory CmeEventDetail.fromJson(Map<String, dynamic> j) {
    final raw = j['registrations'];
    return CmeEventDetail(
      id: (j['id'] ?? '').toString(),
      title: (j['title'] as String?) ?? '',
      type: EventTypeX.fromWire(j['type'] as String?),
      startsAt:
          DateTime.tryParse((j['startsAt'] ?? '').toString())?.toLocal() ?? DateTime.now(),
      venue: j['venue'] as String?,
      principalName: j['principalName'] as String?,
      budget: (j['budget'] as num?)?.toDouble(),
      myRegistration: j['myRegistration'] is Map<String, dynamic>
          ? MyRegistration.fromJson(j['myRegistration'] as Map<String, dynamic>)
          : null,
      // `POST /events` and `PATCH /events/:id` answer with the *list* shape,
      // where `registrations` is a count. Casting that to a List threw, so a
      // successful create blew up after the 201 and the sheet never closed.
      registrations: raw is List
          ? raw.whereType<Map<String, dynamic>>().map(EventRegistration.fromJson).toList()
          : const [],
      visibility: j['visibility']?.toString() ?? 'territories',
      territoryIds: (j['territories'] as List? ?? const []).whereType<Map>().map((row) => row['id']?.toString() ?? '').where((id) => id.isNotEmpty).toList(),
      territoryNames: (j['territories'] as List? ?? const []).whereType<Map>().map((row) => row['name']?.toString() ?? '').where((name) => name.isNotEmpty).toList(),
    );
  }
}

class EventsApi {
  EventsApi(this._dio);
  final Dio _dio;

  /// `title` is capped at 160 and `venue` at 200 by `EventBody`.
  static const maxTitleLength = 160;
  static const maxVenueLength = 200;

  /// `PATCH /events/registrations/:regId` caps feedback at 2000.
  static const maxFeedbackLength = 2000;

  Future<List<CmeEvent>> list(String scope) async {
    final r = await _dio.get<dynamic>('/events', queryParameters: {'scope': scope});
    final raw = r.data is Map ? r.data['items'] : r.data;
    if (raw is List) {
      return raw.whereType<Map<String, dynamic>>().map(CmeEvent.fromJson).toList();
    }
    return const [];
  }

  Future<CmeEventDetail> detail(String id) async {
    final r = await _dio.get<dynamic>('/events/$id');
    return CmeEventDetail.fromJson(r.data as Map<String, dynamic>);
  }

  Future<EventDoctorPage> doctorOptions(String eventId, {String search = '', String? cursor, int limit = 25}) async {
    final response = await _dio.get<dynamic>('/events/$eventId/doctor-options', queryParameters: {
      if (search.trim().isNotEmpty) 'search': search.trim(),
      if (cursor != null) 'cursor': cursor,
      'limit': limit,
    });
    final data = response.data is Map ? Map<String, dynamic>.from(response.data as Map) : const <String, dynamic>{};
    return EventDoctorPage(
      items: (data['items'] as List? ?? const []).whereType<Map>().map((row) => EventDoctorOption.fromJson(Map<String, dynamic>.from(row))).toList(),
      nextCursor: data['nextCursor']?.toString(),
    );
  }

  /// Create an event. Manager/admin only — `requireRole` 403s a rep.
  ///
  /// Returns the list-shaped DTO the route actually sends, not a detail.
  Future<CmeEvent?> create({
    required String title,
    required EventType type,
    required DateTime startsAt,
    String? venue,
    String? principalId,
    double? budget,
    String visibility = 'territories',
    List<String> territoryIds = const [],
  }) async {
    final r = await _dio.post<dynamic>('/events', data: {
      'title': title,
      'type': type.wire,
      'startsAt': startsAt.toUtc().toIso8601String(),
      if (venue != null && venue.isNotEmpty) 'venue': venue,
      if (principalId != null) 'principalId': principalId,
      if (budget != null) 'budget': budget,
      'visibility': visibility, 'territoryIds': territoryIds,
    });
    return r.data is Map<String, dynamic>
        ? CmeEvent.fromJson(r.data as Map<String, dynamic>)
        : null;
  }

  /// Edit an event. `venue` and `budget` are nullable on the wire, so passing
  /// an explicit null clears them — which is how web's empty inputs behave.
  Future<CmeEvent?> update(
    String id, {
    String? title,
    EventType? type,
    DateTime? startsAt,
    Object? venue = _unset,
    Object? budget = _unset,
    String? visibility,
    List<String>? territoryIds,
  }) async {
    final r = await _dio.patch<dynamic>('/events/$id', data: {
      if (title != null) 'title': title,
      if (type != null) 'type': type.wire,
      if (startsAt != null) 'startsAt': startsAt.toUtc().toIso8601String(),
      if (!identical(venue, _unset)) 'venue': venue,
      if (!identical(budget, _unset)) 'budget': budget,
      if (visibility != null) 'visibility': visibility,
      if (territoryIds != null) 'territoryIds': territoryIds,
    });
    return r.data is Map<String, dynamic>
        ? CmeEvent.fromJson(r.data as Map<String, dynamic>)
        : null;
  }

  static const _unset = Object();

  Future<bool> delete(String id) async {
    final r = await _dio.delete<dynamic>('/events/$id');
    return (r.statusCode ?? 0) < 300;
  }

  /// RSVP for yourself — the route defaults `repId` to the caller when no
  /// doctor is named.
  Future<EventRegistration?> rsvp(String eventId,
          {RegStatus status = RegStatus.confirmed}) =>
      _register(eventId, status: status);

  /// Invite a doctor. Open to any authenticated user: `/:id/register` is
  /// `app.authenticate`, not `requireRole`.
  Future<EventRegistration?> invite(String eventId, String doctorId) =>
      _register(eventId, doctorId: doctorId, status: RegStatus.invited);

  Future<EventRegistration?> _register(
    String eventId, {
    String? doctorId,
    required RegStatus status,
  }) async {
    final r = await _dio.post<dynamic>('/events/$eventId/register', data: {
      if (doctorId != null) 'doctorId': doctorId,
      'status': status.wire,
    });
    return r.data is Map<String, dynamic>
        ? EventRegistration.fromJson(r.data as Map<String, dynamic>)
        : null;
  }

  /// Change a registration's status and/or its post-event feedback.
  ///
  /// Also `app.authenticate` only — a rep running a camp can mark attendance
  /// and record feedback, exactly as the web drawer allows.
  Future<void> updateRegistration(
    String regId, {
    RegStatus? status,
    String? feedback,
  }) async {
    await _dio.patch<dynamic>('/events/registrations/$regId', data: {
      if (status != null) 'status': status.wire,
      if (feedback != null) 'feedback': feedback.isEmpty ? null : feedback,
    });
  }
}

final eventsApiProvider =
    Provider<EventsApi>((ref) => EventsApi(ref.watch(apiClientProvider)));

final eventsListProvider = FutureProvider.family<List<CmeEvent>, String>(
  (ref, scope) => ref.watch(eventsApiProvider).list(scope),
);

final eventDetailProvider = FutureProvider.family<CmeEventDetail, String>(
  (ref, id) => ref.watch(eventsApiProvider).detail(id),
);

typedef EventDoctorOptionsQuery = ({String eventId, String search, String? cursor});

final eventDoctorOptionsProvider = FutureProvider.family<EventDoctorPage, EventDoctorOptionsQuery>(
  (ref, query) => ref.watch(eventsApiProvider).doctorOptions(
    query.eventId,
    search: query.search,
    cursor: query.cursor,
  ),
);
