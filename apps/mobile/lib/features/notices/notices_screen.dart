import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'company_updates_api.dart';
import 'company_update_detail.dart';
import 'company_update_likes.dart';
import 'company_update_composer.dart';
import '../notifications/notifications_screen.dart';

String noticeAge(DateTime at) =>
    '${DateFormat('d MMM yyyy, hh:mm a').format(at.toUtc().add(const Duration(hours: 5, minutes: 30)))} IST';
String updateDate(dynamic at) =>
    noticeAge(DateTime.tryParse(at?.toString() ?? '') ?? DateTime.now());
String updateLabel(String s) =>
    s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);

class NoticesScreen extends ConsumerStatefulWidget {
  const NoticesScreen({super.key, this.postId});
  final String? postId;
  @override
  ConsumerState<NoticesScreen> createState() => _NoticesScreenState();
}

class _NoticesScreenState extends ConsumerState<NoticesScreen>
    with WidgetsBindingObserver {
  FeedQuery query = defaultUpdatesQuery;
  List<UpdateJson> extra = [];
  final Map<String, UpdateJson> localUpdates = {};
  final Set<String> actionIds = {};
  final ScrollController scroll = ScrollController();
  String? next;
  bool paging = false, pageFailed = false, busy = false;
  String? error;
  Timer? debounce;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    scroll.addListener(_onScroll);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (widget.postId != null) _open(widget.postId!);
    });
  }

  @override
  void didUpdateWidget(covariant NoticesScreen old) {
    super.didUpdateWidget(old);
    if (widget.postId != null && widget.postId != old.postId) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _open(widget.postId!);
      });
    }
  }

  @override
  void dispose() {
    debounce?.cancel();
    scroll
      ..removeListener(_onScroll)
      ..dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  void _onScroll() {
    if (!pageFailed && scroll.hasClients && scroll.position.extentAfter < 600) {
      _loadMore();
    }
  }

  Future<void> _loadMore() async {
    if (paging || !mounted) return;
    final first = ref.read(companyUpdatesProvider(query)).valueOrNull;
    if (first == null || first.stale) return;
    final cursor = next ?? first.cursor;
    if (cursor == null || cursor.isEmpty) return;
    setState(() {
      paging = true;
      pageFailed = false;
      error = null;
    });
    try {
      final more =
          await ref.read(companyUpdatesApiProvider).feed(query, cursor: cursor);
      if (!mounted) return;
      setState(() {
        final known = {
          ...first.rows.map((p) => p['id']),
          ...extra.map((p) => p['id'])
        };
        extra.addAll(more.rows.where((p) => known.add(p['id'])));
        next = more.cursor ?? '';
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          pageFailed = true;
          error = updateError(e);
        });
      }
    } finally {
      if (mounted) setState(() => paging = false);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    if (s == AppLifecycleState.resumed) _refresh();
  }

  Future<void> _refresh() async {
    if (!mounted) return;
    final selectedQuery = query;
    final loadedCount = extra.length;
    setState(() => error = null);
    ref.invalidate(companyUpdatesProvider);
    ref.invalidate(companyUpdatesUnreadProvider);
    try {
      final first =
          await ref.read(companyUpdatesProvider(selectedQuery).future);
      if (first.stale) return;
      final refreshed = <UpdateJson>[];
      var cursor = first.cursor;
      while (refreshed.length < loadedCount && cursor != null) {
        final page = await ref
            .read(companyUpdatesApiProvider)
            .feed(selectedQuery, cursor: cursor);
        refreshed.addAll(page.rows);
        cursor = page.cursor;
      }
      if (mounted && selectedQuery == query) {
        setState(() {
          extra = refreshed;
          next = refreshed.isEmpty ? null : cursor ?? '';
          localUpdates.clear();
        });
      }
    } catch (e) {
      if (mounted) setState(() => error = updateError(e));
    }
  }

  void _filter(FeedQuery q) {
    setState(() {
      query = q;
      extra = [];
      next = null;
      pageFailed = false;
      error = null;
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (scroll.hasClients) scroll.jumpTo(0);
    });
  }

  Future<void> _open(String id) async {
    final cached = [
      ...?ref.read(companyUpdatesProvider(query)).valueOrNull?.rows,
      ...extra
    ]
        .map((p) => localUpdates[p['id']] ?? p)
        .where((p) => p['id'] == id)
        .firstOrNull;
    final updated = await showModalBottomSheet<UpdateJson>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        useSafeArea: true,
        enableDrag: false,
        isDismissible: false,
        builder: (_) => FractionallySizedBox(
            heightFactor: .94,
            child: CompanyUpdateDetail(id: id, cached: cached)));
    if (mounted && updated != null) {
      setState(() => localUpdates[id] = updated);
    }
  }

  Future<void> _compose([UpdateJson? post]) async {
    final result = await showModalBottomSheet<bool>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        useSafeArea: true,
        enableDrag: false,
        isDismissible: false,
        builder: (_) => FractionallySizedBox(
            heightFactor: .95, child: CompanyUpdateComposer(existing: post)));
    if (result == true && mounted) _refresh();
  }

  Future<void> _markAllRead() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await ref.read(companyUpdatesApiProvider).write('/read-all', 'PATCH');
      if (!mounted) return;
      setState(() {
        for (final p in [
          ...?ref.read(companyUpdatesProvider(query)).valueOrNull?.rows,
          ...extra
        ]) {
          final current = localUpdates[p['id']] ?? p;
          localUpdates[p['id'] as String] = {...current, 'unread': false};
        }
      });
      ref.invalidate(companyUpdatesUnreadProvider);
      ref.invalidate(notificationsProvider);
    } catch (e) {
      if (mounted) setState(() => error = updateError(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _toggleLike(UpdateJson post) async {
    final id = post['id'] as String;
    if (actionIds.contains(id)) return;
    final previous = Map<String, dynamic>.from(post);
    final liked = post['liked'] == true;
    final count = (post['likeCount'] as num?)?.toInt() ?? 0;
    setState(() {
      actionIds.add(id);
      error = null;
      localUpdates[id] = {
        ...post,
        'liked': !liked,
        'likeCount': (count + (liked ? -1 : 1)).clamp(0, 1 << 30),
      };
    });
    try {
      final updated = await ref
          .read(companyUpdatesApiProvider)
          .write('/$id/like', liked ? 'DELETE' : 'PUT');
      if (mounted) setState(() => localUpdates[id] = updated);
    } catch (e) {
      if (mounted) {
        setState(() {
          localUpdates[id] = previous;
          error = updateError(e);
        });
      }
    } finally {
      if (mounted) setState(() => actionIds.remove(id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final result = ref.watch(companyUpdatesProvider(query));
    final page = result.valueOrNull;
    final unread = ref.watch(companyUpdatesUnreadProvider).valueOrNull ??
        page?.unread ??
        0;
    final rows = [...?page?.rows, ...extra]
        .map((p) => localUpdates[p['id']] ?? p)
        .where((p) => query.filter != 'unread' || p['unread'] == true)
        .toList();
    final stale = page?.stale ?? false;
    return RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
            controller: scroll,
            padding: const EdgeInsets.all(16),
            physics: const AlwaysScrollableScrollPhysics(),
            children: [
              if (page?.manage == true)
                Align(
                    alignment: Alignment.centerRight,
                    child: TextButton.icon(
                        onPressed: stale ? null : () => _compose(),
                        icon: const Icon(Icons.add_circle_outline),
                        label: const Text('New update'))),
              SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(children: [
                    for (final f in [
                      'all',
                      'unread',
                      'pinned',
                      'archive',
                      if (page?.manage == true) 'drafts'
                    ])
                      Padding(
                          padding: const EdgeInsets.only(right: 6),
                          child: ChoiceChip(
                              label: Text(
                                  '${updateLabel(f)}${f == 'unread' ? ' ($unread)' : ''}'),
                              selected: query.filter == f,
                              onSelected: (_) => _filter((
                                    filter: f,
                                    search: query.search,
                                    category: query.category
                                  ))))
                  ])),
              TextField(
                  decoration: const InputDecoration(
                      prefixIcon: Icon(Icons.search),
                      hintText: 'Search company updates'),
                  onChanged: (v) {
                    debounce?.cancel();
                    debounce = Timer(
                        const Duration(milliseconds: 350),
                        () => _filter((
                              filter: query.filter,
                              search: v,
                              category: query.category
                            )));
                  }),
              Row(children: [
                Expanded(
                    child: DropdownButton<String>(
                        value: query.category,
                        isExpanded: true,
                        items: [
                          const DropdownMenuItem(
                              value: '', child: Text('All categories')),
                          for (final c in [
                            'news',
                            'offer',
                            'announcement',
                            'circular'
                          ])
                            DropdownMenuItem(
                                value: c, child: Text(updateLabel(c)))
                        ],
                        onChanged: (v) => _filter((
                              filter: query.filter,
                              search: query.search,
                              category: v ?? ''
                            )))),
                TextButton(
                    onPressed: busy || stale ? null : _markAllRead,
                    child: const Text('Mark all read'))
              ]),
              if (stale)
                const ListTile(
                    leading: Icon(Icons.cloud_off),
                    title: Text('Cached updates · reconnect to interact'),
                    subtitle: Text('Unread counts may be out of date.')),
              if (error != null)
                Text(error!,
                    style:
                        TextStyle(color: Theme.of(context).colorScheme.error)),
              if (result.isLoading) const LinearProgressIndicator(),
              if (result.hasError)
                ListTile(
                    title: Text(updateError(result.error!)),
                    trailing: TextButton(
                        onPressed: _refresh, child: const Text('Retry'))),
              if (page != null && rows.isEmpty)
                const Padding(
                    padding: EdgeInsets.all(32),
                    child: Text('No updates here yet.',
                        textAlign: TextAlign.center)),
              for (final p in rows)
                Card(
                    key: ValueKey(p['id']),
                    margin: const EdgeInsets.symmetric(vertical: 8),
                    shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(18),
                        side: BorderSide(
                            color: p['unread'] == true
                                ? Colors.blue.shade200
                                : Theme.of(context)
                                    .dividerColor
                                    .withValues(alpha: .3))),
                    child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Wrap(spacing: 8, runSpacing: 6, children: [
                                Text(p['authorName']?.toString() ?? 'Company',
                                    style: const TextStyle(
                                        fontWeight: FontWeight.w600)),
                                Text(updateLabel(p['category']?.toString() ??
                                    'announcement')),
                                if (p['pinned'] == true &&
                                    p['archived'] != true)
                                  const Icon(Icons.push_pin_outlined, size: 16),
                                if (p['unread'] == true)
                                  Text(
                                      (p['publicationRevision'] as num? ?? 1) >
                                              1
                                          ? 'Updated'
                                          : 'New',
                                      style: const TextStyle(
                                          color: Colors.blue,
                                          fontWeight: FontWeight.bold)),
                                if (p['isPublished'] != true)
                                  const Text('Draft')
                              ]),
                              Text(
                                  updateDate(
                                      p['publishedAt'] ?? p['createdAt']),
                                  style: Theme.of(context).textTheme.bodySmall),
                              const SizedBox(height: 12),
                              InkWell(
                                  onTap: () => _open(p['id'] as String),
                                  child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Text(p['title'] as String,
                                            style: Theme.of(context)
                                                .textTheme
                                                .titleMedium),
                                        const SizedBox(height: 8),
                                        Text(p['body'] as String,
                                            maxLines: 4,
                                            overflow: TextOverflow.ellipsis)
                                      ])),
                              if ((p['attachments'] as List? ?? []).isNotEmpty)
                                Padding(
                                    padding: const EdgeInsets.only(top: 12),
                                    child: UpdateMedia(
                                        file: Map<String, dynamic>.from(
                                            (p['attachments'] as List)
                                                .firstWhere(
                                                    (a) => a['kind'] == 'image',
                                                    orElse: () =>
                                                        (p['attachments']
                                                                as List)
                                                            .first) as Map))),
                              const Divider(),
                              Wrap(spacing: 4, children: [
                                TextButton.icon(
                                    onPressed: actionIds.contains(p['id']) ||
                                            stale ||
                                            p['capabilities']?['like'] != true
                                        ? null
                                        : () => _toggleLike(p),
                                    icon: actionIds.contains(p['id'])
                                        ? const SizedBox.square(
                                            dimension: 18,
                                            child: CircularProgressIndicator(
                                                strokeWidth: 2))
                                        : Icon(
                                            p['liked'] == true
                                                ? Icons.favorite
                                                : Icons.favorite_border,
                                            size: 18),
                                    label: Text(p['liked'] == true
                                        ? 'Liked'
                                        : 'Like')),
                                if ((p['likeCount'] as num? ?? 0) > 0)
                                  TextButton.icon(
                                      onPressed: () =>
                                          showCompanyUpdateLikes(context,
                                              postId: p['id'] as String,
                                              title: p['title'] as String,
                                              count: (p['likeCount'] as num)
                                                  .toInt()),
                                      icon: const Icon(Icons.people_outline,
                                          size: 18),
                                      label: Text(
                                          '${p['likeCount']} ${(p['likeCount'] as num) == 1 ? 'like' : 'likes'}')),
                                TextButton(
                                    onPressed: () => _open(p['id'] as String),
                                    child: Text(
                                        'Comment · ${p['commentCount'] ?? 0}')),
                                TextButton(
                                    onPressed: () => _open(p['id'] as String),
                                    child: const Text('Read update')),
                                if (p['capabilities']?['manage'] == true)
                                  TextButton(
                                      onPressed:
                                          stale ? null : () => _compose(p),
                                      child: const Text('Edit'))
                              ]),
                            ]))),
              if (paging)
                const Padding(
                    padding: EdgeInsets.all(20),
                    child: Center(
                        child: SizedBox.square(
                            dimension: 24,
                            child: CircularProgressIndicator(strokeWidth: 2)))),
              if (!paging && pageFailed)
                TextButton.icon(
                    onPressed: () {
                      setState(() => pageFailed = false);
                      _loadMore();
                    },
                    icon: const Icon(Icons.refresh),
                    label: const Text('Retry loading older updates')),
              if (!paging &&
                  rows.isNotEmpty &&
                  (next ?? page?.cursor)?.isNotEmpty != true)
                const Padding(
                    padding: EdgeInsets.symmetric(vertical: 16),
                    child: Text('You’re all caught up',
                        textAlign: TextAlign.center)),
            ]));
  }
}
