import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/api/announcements_api.dart';

/// Which notices this device has already shown to the user.
///
/// The API has no read model — `Announcement` carries no per-user state and
/// there is no read endpoint — so unread is necessarily device-local. It is
/// tracked anyway because a notice board without it forces a rep to re-scan
/// the whole list every morning to find what changed. Nothing here contradicts
/// the server: it is a local "seen" marker, not a delivery receipt, and the UI
/// says so.
///
/// A notice edited after being read counts as unread again, keyed on
/// `updatedAt` — a corrected meeting time is new information.
class NoticeReadStore {
  NoticeReadStore(this._prefs);
  final SharedPreferences? _prefs;

  static const _key = 'notices.read';

  /// Entries are `id@millisecondsSinceEpoch` of the version that was read.
  Set<String> _entries() => (_prefs?.getStringList(_key) ?? const []).toSet();

  static String _stamp(Notice notice) =>
      '${notice.id}@${notice.updatedAt.millisecondsSinceEpoch}';

  bool isRead(Notice notice) => _entries().contains(_stamp(notice));

  Future<void> markRead(Notice notice) async {
    final entries = _entries()..add(_stamp(notice));
    await _write(entries);
  }

  Future<void> markAllRead(Iterable<Notice> notices) async {
    final entries = _entries()..addAll(notices.map(_stamp));
    await _write(entries);
  }

  Future<void> clear() async => _prefs?.remove(_key);

  /// Drop entries for notices that are no longer in the list, so a long-lived
  /// install does not accumulate stamps for deleted notices forever.
  Future<void> prune(Iterable<Notice> current) async {
    final live = current.map((n) => n.id).toSet();
    final kept = _entries()
        .where((e) => live.contains(e.split('@').first))
        .toSet();
    await _write(kept);
  }

  Future<void> _write(Set<String> entries) async {
    // Bound the list: 500 stamps is far more than the route's 200-notice cap
    // and keeps the preference small.
    final list = entries.toList();
    await _prefs?.setStringList(
      _key,
      list.length <= 500 ? list : list.sublist(list.length - 500),
    );
  }
}

final noticePrefsProvider =
    FutureProvider<SharedPreferences>((ref) => SharedPreferences.getInstance());

final noticeReadStoreProvider = Provider<NoticeReadStore>(
  (ref) => NoticeReadStore(ref.watch(noticePrefsProvider).valueOrNull),
);

/// The set of notice ids currently marked read, as reactive state so the
/// badge and the cards update together.
class NoticeReadNotifier extends Notifier<Set<String>> {
  @override
  Set<String> build() => const {};

  /// Seed from disk for the notices actually on screen.
  void hydrate(List<Notice> notices) {
    final store = ref.read(noticeReadStoreProvider);
    final read = notices.where(store.isRead).map((n) => n.id).toSet();
    if (read.length != state.length || !read.containsAll(state)) state = read;
  }

  bool isRead(String id) => state.contains(id);

  Future<void> markRead(Notice notice) async {
    if (state.contains(notice.id)) return;
    state = {...state, notice.id};
    await ref.read(noticeReadStoreProvider).markRead(notice);
  }

  Future<void> markAllRead(List<Notice> notices) async {
    state = notices.map((n) => n.id).toSet();
    await ref.read(noticeReadStoreProvider).markAllRead(notices);
  }
}

final noticeReadProvider =
    NotifierProvider<NoticeReadNotifier, Set<String>>(NoticeReadNotifier.new);

/// Unread count for the badge — published notices only, since a draft is not
/// something the reader is waiting on.
int unreadCount(List<Notice> notices, Set<String> read) =>
    notices.where((n) => n.isPublished && !read.contains(n.id)).length;
