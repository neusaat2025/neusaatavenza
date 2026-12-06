import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';

import 'dio_client.dart';
import '../../features/auth/auth_notifier.dart';

/// The four asset kinds the API accepts.
enum DetailingAssetType { pdf, image, video, deck }

extension DetailingAssetTypeX on DetailingAssetType {
  String get wire => name;
  String get label => switch (this) {
        DetailingAssetType.pdf => 'PDF',
        DetailingAssetType.image => 'Image',
        DetailingAssetType.video => 'Video',
        DetailingAssetType.deck => 'Deck',
      };

  static DetailingAssetType? tryParse(String? v) => switch (v) {
        'pdf' => DetailingAssetType.pdf,
        'image' => DetailingAssetType.image,
        'video' => DetailingAssetType.video,
        'deck' => DetailingAssetType.deck,
        _ => null,
      };
}

class DetailingAsset {
  const DetailingAsset({
    required this.id,
    required this.title,
    required this.type,
    required this.version,
    required this.sessionCount,
    this.productId,
    this.productName,
    this.principalName,
  });

  final String id;
  final String title;

  /// Raw wire value; unknown kinds are kept so the row still renders.
  final String type;
  final int version;
  final int sessionCount;
  final String? productId;
  final String? productName;
  final String? principalName;

  DetailingAssetType? get kind => DetailingAssetTypeX.tryParse(type);

  /// Whether the in-app viewer can render this asset.
  ///
  /// `deck` has no mobile renderer — it is an arbitrary presentation file, and
  /// the API does not convert it. Saying so beats a viewer that opens blank.
  bool get isViewable =>
      kind == DetailingAssetType.pdf ||
      kind == DetailingAssetType.image ||
      kind == DetailingAssetType.video;

  factory DetailingAsset.fromJson(Map<String, dynamic> j) => DetailingAsset(
        id: (j['id'] ?? '').toString(),
        title: (j['title'] as String?) ?? '',
        type: (j['type'] as String?) ?? 'pdf',
        version: (j['version'] as num?)?.toInt() ?? 1,
        sessionCount: (j['sessionCount'] as num?)?.toInt() ?? 0,
        productId: j['productId'] as String?,
        productName: j['productName'] as String?,
        principalName: j['principalName'] as String?,
      );
}

class PlannedDetailing {
  const PlannedDetailing({required this.assetId, required this.assetVersion,
    required this.assetTitle, required this.isActive, this.productName, this.type});
  final String assetId;
  final int assetVersion;
  final String assetTitle;
  final String? productName;
  final String? type;
  final bool isActive;

  factory PlannedDetailing.fromJson(Map<String, dynamic> j) => PlannedDetailing(
    assetId: (j['assetId'] ?? '').toString(), assetVersion: (j['assetVersion'] as num?)?.toInt() ?? 1,
    assetTitle: (j['assetTitle'] ?? '').toString(), productName: j['productName']?.toString(),
    type: j['type']?.toString(), isActive: j['isActive'] == true,
  );

  DetailingAsset asAsset() => DetailingAsset(id: assetId, title: assetTitle,
    type: type ?? 'pdf', version: assetVersion, sessionCount: 0, productName: productName);
}

class DetailingSession {
  const DetailingSession({
    required this.id,
    required this.assetId,
    required this.assetTitle,
    required this.assetType,
    required this.doctorId,
    required this.doctorName,
    required this.secondsViewed,
    required this.createdAt,
    this.repId,
    this.repName,
    this.reaction,
  });

  final String id;
  final String assetId;
  final String assetTitle;
  final String assetType;
  final String doctorId;
  final String doctorName;
  final String? repId;
  final String? repName;
  final int secondsViewed;
  final DateTime createdAt;
  final String? reaction;

  factory DetailingSession.fromJson(Map<String, dynamic> j) => DetailingSession(
        id: (j['id'] ?? '').toString(),
        assetId: (j['assetId'] ?? '').toString(),
        assetTitle: (j['assetTitle'] as String?) ?? '',
        assetType: (j['assetType'] as String?) ?? 'pdf',
        doctorId: (j['doctorId'] ?? '').toString(),
        doctorName: (j['doctorName'] as String?) ?? '',
        repId: j['repId'] as String?,
        repName: j['repName'] as String?,
        secondsViewed: (j['secondsViewed'] as num?)?.toInt() ?? 0,
        createdAt: DateTime.tryParse((j['createdAt'] ?? '').toString())?.toLocal() ?? DateTime.now(),
        reaction: j['reaction'] as String?,
      );

  String get formattedDuration => formatViewDuration(secondsViewed);
}

String formatViewDuration(int seconds) {
  if (seconds < 60) return '${seconds}s';
  final m = seconds ~/ 60;
  final s = seconds % 60;
  return s > 0 ? '${m}m ${s}s' : '${m}m';
}

// ── CLM analytics (manager) ───────────────────────────────────────────────

class ClmAssetRow {
  const ClmAssetRow({
    required this.assetId,
    required this.title,
    required this.type,
    required this.sessions,
    required this.avgSeconds,
  });
  final String assetId;
  final String title;
  final String type;
  final int sessions;
  final int avgSeconds;

  factory ClmAssetRow.fromJson(Map<String, dynamic> j) => ClmAssetRow(
        assetId: (j['assetId'] ?? '').toString(),
        title: (j['title'] as String?) ?? '',
        type: (j['type'] as String?) ?? 'pdf',
        sessions: (j['sessions'] as num?)?.toInt() ?? 0,
        avgSeconds: (j['avgSeconds'] as num?)?.toInt() ?? 0,
      );
}

class ClmRepRow {
  const ClmRepRow({
    required this.repId,
    required this.repName,
    required this.sessions,
    required this.avgSeconds,
  });
  final String repId;
  final String repName;
  final int sessions;
  final int avgSeconds;

  factory ClmRepRow.fromJson(Map<String, dynamic> j) => ClmRepRow(
        repId: (j['repId'] ?? '').toString(),
        repName: (j['repName'] as String?) ?? 'Unknown',
        sessions: (j['sessions'] as num?)?.toInt() ?? 0,
        avgSeconds: (j['avgSeconds'] as num?)?.toInt() ?? 0,
      );
}

class ClmReactionRow {
  const ClmReactionRow({required this.reaction, required this.count});
  final String reaction;
  final int count;

  factory ClmReactionRow.fromJson(Map<String, dynamic> j) => ClmReactionRow(
        reaction: (j['reaction'] as String?) ?? '—',
        count: (j['count'] as num?)?.toInt() ?? 0,
      );
}

class ClmAnalytics {
  const ClmAnalytics({
    required this.totalSessions,
    required this.doctorsReached,
    required this.assets,
    required this.repBreakdown,
    required this.reactionBreakdown,
  });

  final int totalSessions;
  final int doctorsReached;
  final List<ClmAssetRow> assets;
  final List<ClmRepRow> repBreakdown;
  final List<ClmReactionRow> reactionBreakdown;

  /// Session-weighted mean, matching web's header stat.
  int get avgSeconds {
    if (assets.isEmpty || totalSessions == 0) return 0;
    final weighted =
        assets.fold<int>(0, (sum, a) => sum + a.avgSeconds * a.sessions);
    return (weighted / totalSessions).round();
  }

  static const empty = ClmAnalytics(
    totalSessions: 0,
    doctorsReached: 0,
    assets: [],
    repBreakdown: [],
    reactionBreakdown: [],
  );

  factory ClmAnalytics.fromJson(Map<String, dynamic> j) {
    List<T> listOf<T>(Object? raw, T Function(Map<String, dynamic>) build) {
      if (raw is! List) return const [];
      return raw.whereType<Map>().map((m) => build(Map<String, dynamic>.from(m))).toList();
    }

    return ClmAnalytics(
      totalSessions: (j['totalSessions'] as num?)?.toInt() ?? 0,
      doctorsReached: (j['doctorsReached'] as num?)?.toInt() ?? 0,
      assets: listOf(j['assets'], ClmAssetRow.fromJson),
      repBreakdown: listOf(j['repBreakdown'], ClmRepRow.fromJson),
      reactionBreakdown: listOf(j['reactionBreakdown'], ClmReactionRow.fromJson),
    );
  }
}

/// A page of results plus the metadata a list needs to keep scrolling.
class DetailingAssetPage {
  const DetailingAssetPage({
    required this.items,
    this.page = 1,
    this.total = 0,
    this.totalPages = 1,
  });

  final List<DetailingAsset> items;
  final int page;
  final int total;
  final int totalPages;

  bool get hasMore => page < totalPages;

  factory DetailingAssetPage.fromJson(dynamic data) {
    if (data is! Map) return const DetailingAssetPage(items: []);
    final raw = data['items'];
    return DetailingAssetPage(
      items: raw is List
          ? raw.whereType<Map<String, dynamic>>().map(DetailingAsset.fromJson).toList()
          : const [],
      page: (data['page'] as num?)?.toInt() ?? 1,
      total: (data['total'] as num?)?.toInt() ?? 0,
      totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
    );
  }
}

class DetailingSessionPage {
  const DetailingSessionPage({
    required this.items,
    this.page = 1,
    this.total = 0,
    this.totalPages = 1,
  });

  final List<DetailingSession> items;
  final int page;
  final int total;
  final int totalPages;

  bool get hasMore => page < totalPages;

  factory DetailingSessionPage.fromJson(dynamic data) {
    if (data is! Map) return const DetailingSessionPage(items: []);
    final raw = data['items'];
    return DetailingSessionPage(
      items: raw is List
          ? raw.whereType<Map<String, dynamic>>().map(DetailingSession.fromJson).toList()
          : const [],
      page: (data['page'] as num?)?.toInt() ?? 1,
      total: (data['total'] as num?)?.toInt() ?? 0,
      totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
    );
  }
}

class DetailingApi {
  DetailingApi(this._dio);
  final Dio _dio;

  /// One page of the library, filtered server-side.
  ///
  /// The screen used to fetch every asset and filter in memory, matching `title`
  /// alone — so searching a product or a brand found nothing even though the
  /// card shows both. `q` covers title, product and principal.
  Future<DetailingAssetPage> assets({
    String? productId,
    String? principalId,
    DetailingAssetType? type,
    String? q,
    bool unusedOnly = false,
    String sort = 'recent',
    int page = 1,
    int limit = 20,
  }) async {
    final r = await _dio.get<dynamic>('/detailing/assets', queryParameters: {
      'page': page,
      'limit': limit,
      'sort': sort,
      if (productId != null && productId.isNotEmpty) 'productId': productId,
      if (principalId != null && principalId.isNotEmpty) 'principalId': principalId,
      if (type != null) 'type': type.wire,
      if (q != null && q.trim().isNotEmpty) 'q': q.trim(),
      if (unusedOnly) 'unusedOnly': true,
    });
    return DetailingAssetPage.fromJson(r.data);
  }

  Future<List<PlannedDetailing>> planned({required DateTime date,
    required String targetType, required String targetId}) async {
    final r = await _dio.get<dynamic>('/detailing/planned', queryParameters: {
      'date': date.toUtc().toIso8601String(), 'targetType': targetType, 'targetId': targetId,
    });
    final raw = r.data is Map ? (r.data as Map)['items'] : null;
    return ((raw as List?) ?? const []).whereType<Map>()
      .map((row) => PlannedDetailing.fromJson(Map<String, dynamic>.from(row))).toList();
  }

  /// The asset's bytes.
  ///
  /// `/detailing/assets/:id/file` streams from tenant-private storage and is
  /// auth-gated, so it has to go through the authenticated client. The old code
  /// looked for a `url` field on the asset that this API has never returned,
  /// then tried to hand it to an external browser — which would have 401'd even
  /// if the field existed.
  Future<Uint8List> assetBytes(String id) async {
    final r = await _dio.get<List<int>>(
      '/detailing/assets/$id/file',
      options: Options(responseType: ResponseType.bytes),
    );
    return Uint8List.fromList(r.data ?? const []);
  }

  Future<Map<String, int>> cacheManifest() async {
    final r = await _dio.get<dynamic>('/detailing/assets/cache-manifest');
    final raw = r.data is Map ? (r.data as Map)['items'] : null;
    return {
      for (final row in ((raw as List?) ?? const []).whereType<Map>())
        if (row['id'] != null) row['id'].toString(): (row['version'] as num?)?.toInt() ?? 1,
    };
  }

  /// One page of session history, filtered server-side.
  ///
  /// `targetType`/`targetId` replace the doctor-only filter now that a chemist,
  /// stockist or farm can be detailed. A rep is scoped to their own sessions by
  /// the API whatever is passed here.
  Future<DetailingSessionPage> listSessions({
    String? repId,
    String? assetId,
    String? targetType,
    String? targetId,
    String? reaction,
    String? q,
    int page = 1,
    int limit = 20,
  }) async {
    final r = await _dio.get<dynamic>('/detailing/sessions', queryParameters: {
      'page': page,
      'limit': limit,
      if (repId != null && repId.isNotEmpty) 'repId': repId,
      if (assetId != null && assetId.isNotEmpty) 'assetId': assetId,
      if (targetType != null && targetType.isNotEmpty) 'targetType': targetType,
      if (targetId != null && targetId.isNotEmpty) 'targetId': targetId,
      if (reaction != null && reaction.isNotEmpty) 'reaction': reaction,
      if (q != null && q.trim().isNotEmpty) 'q': q.trim(),
    });
    return DetailingSessionPage.fromJson(r.data);
  }

  Future<void> recordSession({
    required String assetId,
    required String targetId,
    /// doctor | chemist | stockist | farm.
    String targetType = 'doctor',
    String? visitId,
    int secondsViewed = 0,
    int? slidesViewed,
    String? reaction,
    DateTime? occurredAt,
    String? clientMutationId,
  }) async {
    await _dio.post<dynamic>('/detailing/session', data: {
      'assetId': assetId,
      'targetType': targetType,
      'targetId': targetId,
      if (visitId != null) 'visitId': visitId,
      'secondsViewed': secondsViewed,
      // Pages actually turned in the viewer — the API has always accepted this
      // and mobile never sent it.
      if (slidesViewed != null) 'slidesViewed': slidesViewed,
      if (reaction != null) 'reaction': reaction,
      if (occurredAt != null) 'occurredAt': occurredAt.toUtc().toIso8601String(),
      if (clientMutationId != null) 'clientMutationId': clientMutationId,
    });
  }

  // ── library management (manager+) ────────────────────────────────────────

  /// Uploads the file and returns its storage key.
  ///
  /// Not wired to any screen: creating an asset needs a chooser for arbitrary
  /// documents (PDF/deck), and `image_picker` only handles images and video.
  /// Adding `file_picker` would cover it — it declares no Android permissions,
  /// so it would not disturb the Play photo/video work. Until then, uploading
  /// stays on the web console with the other desk-bound workflows.
  Future<String> uploadFile({
    required List<int> bytes,
    required String filename,
    String? contentType,
  }) async {
    final form = FormData.fromMap({
      'file': MultipartFile.fromBytes(bytes, filename: filename),
    });
    final r = await _dio.post<dynamic>('/detailing/upload', data: form);
    return (r.data is Map ? r.data['key']?.toString() : null) ?? '';
  }

  Future<DetailingAsset> createAsset({
    required String title,
    required DetailingAssetType type,
    required String s3Key,
    required String productId,
  }) async {
    final r = await _dio.post<dynamic>('/detailing/assets', data: {
      'title': title,
      'type': type.wire,
      's3Key': s3Key,
      'productId': productId,
    });
    return DetailingAsset.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  Future<void> updateAsset(String id, {String? title, String? productId}) async {
    await _dio.patch<dynamic>('/detailing/assets/$id', data: {
      if (title != null) 'title': title,
      if (productId != null) 'productId': productId,
    });
  }

  /// Soft-delete: hidden from the library, session history preserved.
  Future<void> archiveAsset(String id) => _dio.delete<dynamic>('/detailing/assets/$id');

  Future<ClmAnalytics> analytics({
    DateTime? from,
    DateTime? to,
    String sort = 'sessions',
  }) async {
    final r = await _dio.get<dynamic>('/detailing/analytics', queryParameters: {
      if (from != null) 'from': from.toIso8601String(),
      if (to != null) 'to': to.toIso8601String(),
      'sort': sort,
    });
    return ClmAnalytics.fromJson(Map<String, dynamic>.from(r.data as Map));
  }
}

final detailingApiProvider =
    Provider<DetailingApi>((ref) => DetailingApi(ref.watch(apiClientProvider)));

/// The library slice on screen.
///
/// Keyed on the whole filter set so Riverpod refetches when any of it changes —
/// which is what makes the filters reach the database instead of an in-memory
/// list. The screen used to fetch everything once and filter locally.
typedef DetailingAssetQuery = ({
  String q,
  String productId,
  String principalId,
  DetailingAssetType? type,
  bool unusedOnly,
  String sort,
  int page,
});

const kDetailingAssetQuery = (
  q: '', productId: '', principalId: '',
  type: null, unusedOnly: false, sort: 'recent', page: 1,
);

final detailingAssetsProvider =
    FutureProvider.family<DetailingAssetPage, DetailingAssetQuery>(
  (ref, query) => ref.watch(detailingApiProvider).assets(
        q: query.q,
        productId: query.productId,
        principalId: query.principalId,
        type: query.type,
        unusedOnly: query.unusedOnly,
        sort: query.sort,
        page: query.page,
      ),
);

/// The session history slice on screen.
typedef DetailingSessionQuery = ({
  String q,
  String assetId,
  String targetType,
  String targetId,
  String reaction,
  int page,
});

const kDetailingSessionQuery = (
  q: '', assetId: '', targetType: '', targetId: '', reaction: '', page: 1,
);

final myDetailingSessionsProvider =
    FutureProvider.family<DetailingSessionPage, DetailingSessionQuery>(
  (ref, query) => ref.watch(detailingApiProvider).listSessions(
        q: query.q,
        assetId: query.assetId,
        targetType: query.targetType,
        targetId: query.targetId,
        reaction: query.reaction,
        page: query.page,
      ),
);

/// Bytes for one asset, cached for the life of the provider so paging back
/// through a PDF does not re-download it.
typedef DetailingAssetCacheKey = ({String id, int version});

Future<Directory> _detailingCacheDirectory(String tenantId, String userId) async {
  final root = await getApplicationSupportDirectory();
  return Directory('${root.path}${Platform.pathSeparator}detailing_cache'
      '${Platform.pathSeparator}$tenantId${Platform.pathSeparator}$userId');
}

/// Removes cached versions that are no longer the active catalogue version.
/// The directory is tenant/user-bound, so one account never inspects or
/// deletes another account's offline material.
Future<void> reconcileDetailingAssetCache(Ref ref) async {
  final user = ref.read(authNotifierProvider).valueOrNull?.user;
  if (user == null) return;
  final active = await ref.read(detailingApiProvider).cacheManifest();
  final dir = await _detailingCacheDirectory(user.tenantId, user.id);
  if (!await dir.exists()) return;
  await for (final entity in dir.list()) {
    if (entity is! File) continue;
    final name = entity.uri.pathSegments.last;
    final match = RegExp(r'^(.+)_v(\d+)\.bin$').firstMatch(name);
    if (match == null) continue;
    final id = match.group(1)!;
    final version = int.tryParse(match.group(2)!);
    if (active[id] != version) await entity.delete();
  }
}

final detailingAssetBytesProvider =
    FutureProvider.family<Uint8List, DetailingAssetCacheKey>((ref, key) async {
  final user = ref.watch(authNotifierProvider).valueOrNull?.user;
  if (user == null) throw StateError('Sign in to open detailing material.');
  final dir = await _detailingCacheDirectory(user.tenantId, user.id);
  final safeId = key.id.replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
  final file = File('${dir.path}${Platform.pathSeparator}${safeId}_v${key.version}.bin');
  if (await file.exists()) return file.readAsBytes();
  final bytes = await ref.watch(detailingApiProvider).assetBytes(key.id);
  await dir.create(recursive: true);
  await file.writeAsBytes(bytes, flush: true);
  final link = ref.keepAlive();
  Timer(const Duration(minutes: 5), link.close);
  return bytes;
});

typedef PlannedDetailingQuery = ({DateTime date, String targetType, String targetId});
final plannedDetailingsProvider = FutureProvider.family<List<PlannedDetailing>, PlannedDetailingQuery>(
  (ref, query) => ref.watch(detailingApiProvider).planned(date: query.date,
    targetType: query.targetType, targetId: query.targetId),
);

typedef ClmQuery = ({DateTime? from, DateTime? to, String sort});

final detailingAnalyticsProvider = FutureProvider.family<ClmAnalytics, ClmQuery>(
  (ref, q) => ref.watch(detailingApiProvider).analytics(from: q.from, to: q.to, sort: q.sort),
);
