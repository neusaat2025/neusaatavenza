import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/api/elearning_api.dart';

/// What a learner has worked through, cached on this device.
///
/// The server now owns this — `LearningProgress` and
/// `PUT /elearning/courses/:id/progress` — so a reinstall no longer wipes it and
/// web and mobile can no longer disagree about the same course. This stays as a
/// local mirror for two reasons: the resume position must survive a cold start
/// with no network, and a failed sync must never stop somebody reading. Every
/// write here is pushed to the server as well; the server is the source of
/// truth on the next fetch.
class LearningProgress {
  const LearningProgress({
    this.viewedContentIds = const {},
    this.lastContentId,
    this.videoPositions = const {},
    this.lastOpenedAt,
  });

  /// Materials the learner has opened at least once.
  final Set<String> viewedContentIds;

  /// The material to resume on, for the Continue button.
  final String? lastContentId;

  /// Playback position in whole seconds, keyed by content id.
  final Map<String, int> videoPositions;

  final DateTime? lastOpenedAt;

  bool hasViewed(String contentId) => viewedContentIds.contains(contentId);

  int positionFor(String contentId) => videoPositions[contentId] ?? 0;

  /// Fraction of a course's material opened, for the card's progress ring.
  double fractionOf(int totalContents) {
    if (totalContents <= 0) return 0;
    return (viewedContentIds.length / totalContents).clamp(0.0, 1.0);
  }

  LearningProgress copyWith({
    Set<String>? viewedContentIds,
    String? lastContentId,
    Map<String, int>? videoPositions,
    DateTime? lastOpenedAt,
  }) =>
      LearningProgress(
        viewedContentIds: viewedContentIds ?? this.viewedContentIds,
        lastContentId: lastContentId ?? this.lastContentId,
        videoPositions: videoPositions ?? this.videoPositions,
        lastOpenedAt: lastOpenedAt ?? this.lastOpenedAt,
      );

  Map<String, dynamic> toJson() => {
        'viewed': viewedContentIds.toList(),
        'last': lastContentId,
        'positions': videoPositions,
        'at': lastOpenedAt?.toIso8601String(),
      };

  factory LearningProgress.fromJson(Map<String, dynamic> j) => LearningProgress(
        viewedContentIds: (j['viewed'] is List)
            ? (j['viewed'] as List).map((e) => e.toString()).toSet()
            : const {},
        lastContentId: j['last'] as String?,
        videoPositions: (j['positions'] is Map)
            ? (j['positions'] as Map).map(
                (k, v) => MapEntry(k.toString(), (v as num?)?.toInt() ?? 0))
            : const {},
        lastOpenedAt: DateTime.tryParse((j['at'] ?? '').toString()),
      );

  static const empty = LearningProgress();
}

/// Reads and writes [LearningProgress] per course.
class LearningProgressStore {
  LearningProgressStore(this._prefs);
  final SharedPreferences? _prefs;

  static String _key(String courseId) => 'elearning.progress.$courseId';

  LearningProgress read(String courseId) {
    final raw = _prefs?.getString(_key(courseId));
    if (raw == null || raw.isEmpty) return LearningProgress.empty;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) return LearningProgress.fromJson(decoded);
    } catch (_) {
      // A corrupt entry must not break the course screen; start over.
    }
    return LearningProgress.empty;
  }

  Future<void> write(String courseId, LearningProgress progress) async {
    await _prefs?.setString(_key(courseId), jsonEncode(progress.toJson()));
  }

  Future<void> clear(String courseId) async {
    await _prefs?.remove(_key(courseId));
  }
}

/// Resolved once at startup so the store can be read synchronously afterwards.
final sharedPreferencesProvider = FutureProvider<SharedPreferences>(
  (ref) => SharedPreferences.getInstance(),
);

final learningProgressStoreProvider = Provider<LearningProgressStore>(
  (ref) => LearningProgressStore(ref.watch(sharedPreferencesProvider).valueOrNull),
);

/// Per-course progress, exposed as state so the detail screen and the library
/// card stay in step without either re-reading disk on every rebuild.
class LearningProgressNotifier
    extends AutoDisposeFamilyNotifier<LearningProgress, String> {
  @override
  LearningProgress build(String courseId) =>
      ref.watch(learningProgressStoreProvider).read(courseId);

  Future<void> markViewed(String contentId) async {
    final next = state.copyWith(
      viewedContentIds: {...state.viewedContentIds, contentId},
      lastContentId: contentId,
      lastOpenedAt: DateTime.now(),
    );
    state = next;
    await ref.read(learningProgressStoreProvider).write(arg, next);
    await _push(contentId, position: state.positionFor(contentId));
  }

  /// Remember where a video was paused so it can resume there.
  ///
  /// A position within the first few seconds is not worth resuming to — it
  /// would send the learner back to a black frame — so it is dropped.
  Future<void> rememberPosition(
    String contentId,
    Duration position, {
    bool completed = false,
  }) async {
    final seconds = position.inSeconds;
    final positions = {...state.videoPositions};
    if (seconds < 5) {
      positions.remove(contentId);
    } else {
      positions[contentId] = seconds;
    }
    final next = state.copyWith(videoPositions: positions);
    state = next;
    await ref.read(learningProgressStoreProvider).write(arg, next);
    await _push(contentId, position: seconds, completed: completed);
  }

  /// Mirror one material's progress to the server.
  ///
  /// Deliberately swallows failures. A rep reading a PDF on a train has no use
  /// for an error about bookkeeping, and the server upserts — so the next
  /// successful write carries the same information. The local copy above is
  /// already durable.
  Future<void> _push(
    String contentId, {
    int position = 0,
    bool completed = false,
  }) async {
    try {
      await ref.read(elearningApiProvider).saveProgress(
            arg,
            contentId: contentId,
            position: position,
            completed: completed,
          );
    } catch (_) {
      // Best effort — see above.
    }
  }

  Future<void> reset() async {
    state = LearningProgress.empty;
    await ref.read(learningProgressStoreProvider).clear(arg);
  }
}

final learningProgressProvider = NotifierProvider.autoDispose
    .family<LearningProgressNotifier, LearningProgress, String>(
  LearningProgressNotifier.new,
);
