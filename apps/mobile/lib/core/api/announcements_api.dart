import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// Who a notice is targeted at. Mirrors `AnnouncementAudience` in the schema.
enum NoticeAudience { all, managers, mrs }

extension NoticeAudienceX on NoticeAudience {
  String get wire => name;

  /// The label web shows on the badge.
  String get label => switch (this) {
        NoticeAudience.all => 'Everyone',
        NoticeAudience.managers => 'Managers',
        NoticeAudience.mrs => 'Field reps',
      };

  /// The longer wording web uses in the composer's picker.
  String get pickerLabel => switch (this) {
        NoticeAudience.all => 'Everyone',
        NoticeAudience.managers => 'Managers only',
        NoticeAudience.mrs => 'Field reps only',
      };

  static NoticeAudience fromWire(String? v) => switch (v) {
        'managers' => NoticeAudience.managers,
        'mrs' => NoticeAudience.mrs,
        _ => NoticeAudience.all,
      };
}

class Notice {
  const Notice({
    required this.id,
    required this.title,
    required this.body,
    required this.audience,
    required this.pinned,
    required this.isPublished,
    required this.authorName,
    required this.createdAt,
    required this.updatedAt,
  });

  final String id;
  final String title;
  final String body;
  final NoticeAudience audience;
  final bool pinned;
  final bool isPublished;
  final String authorName;
  final DateTime createdAt;
  final DateTime updatedAt;

  /// Web shows "Edited" only when the gap is meaningful — `updatedAt` moves on
  /// every write, including a pin toggle, which is not an edit worth flagging.
  bool get wasEdited =>
      updatedAt.difference(createdAt) > const Duration(seconds: 60);

  /// A one-line preview for the card, with paragraph breaks collapsed so a
  /// multi-line notice does not render as a ragged fragment.
  String get preview => body.replaceAll(RegExp(r'\s+'), ' ').trim();

  factory Notice.fromJson(Map<String, dynamic> j) {
    final created =
        DateTime.tryParse((j['createdAt'] ?? '').toString())?.toLocal() ?? DateTime.now();
    return Notice(
      id: (j['id'] ?? '').toString(),
      title: (j['title'] as String?) ?? 'Untitled notice',
      body: (j['body'] as String?) ?? '',
      audience: NoticeAudienceX.fromWire(j['audience'] as String?),
      pinned: j['pinned'] == true,
      // The column defaults to true, so a missing value is a published notice,
      // not a draft — reading it as false would hide live notices.
      isPublished: j['isPublished'] != false,
      authorName: (j['authorName'] as String?) ?? 'Admin',
      createdAt: created,
      updatedAt:
          DateTime.tryParse((j['updatedAt'] ?? '').toString())?.toLocal() ?? created,
    );
  }
}

class AnnouncementsApi {
  AnnouncementsApi(this._dio);
  final Dio _dio;

  /// `Body` caps these; exceeding either is a 400.
  static const maxTitleLength = 160;
  static const maxBodyLength = 8000;

  /// Notices visible to the caller. The route already returns pinned first,
  /// then newest, and hides drafts and off-audience notices from reps.
  Future<List<Notice>> list() async {
    final r = await _dio.get<dynamic>('/announcements');
    final raw = r.data is Map ? r.data['items'] : r.data;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(Notice.fromJson).toList();
  }

  Future<Notice?> create({
    required String title,
    required String body,
    NoticeAudience audience = NoticeAudience.all,
    bool pinned = false,
    bool isPublished = true,
  }) async {
    final r = await _dio.post<dynamic>('/announcements', data: {
      'title': title,
      'body': body,
      'audience': audience.wire,
      'pinned': pinned,
      'isPublished': isPublished,
    });
    return r.data is Map<String, dynamic>
        ? Notice.fromJson(r.data as Map<String, dynamic>)
        : null;
  }

  /// Partial update. Every field is optional on the wire, so a pin toggle
  /// sends only `pinned` and cannot disturb the text.
  Future<Notice?> update(
    String id, {
    String? title,
    String? body,
    NoticeAudience? audience,
    bool? pinned,
    bool? isPublished,
  }) async {
    final r = await _dio.patch<dynamic>('/announcements/$id', data: {
      if (title != null) 'title': title,
      if (body != null) 'body': body,
      if (audience != null) 'audience': audience.wire,
      if (pinned != null) 'pinned': pinned,
      if (isPublished != null) 'isPublished': isPublished,
    });
    return r.data is Map<String, dynamic>
        ? Notice.fromJson(r.data as Map<String, dynamic>)
        : null;
  }

  Future<void> delete(String id) => _dio.delete<dynamic>('/announcements/$id');
}

final announcementsApiProvider =
    Provider<AnnouncementsApi>((ref) => AnnouncementsApi(ref.watch(apiClientProvider)));

final noticesProvider =
    FutureProvider<List<Notice>>((ref) => ref.watch(announcementsApiProvider).list());
