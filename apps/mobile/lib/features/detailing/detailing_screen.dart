import 'dart:async';

import 'package:dio/dio.dart';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/detailing_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/api/visits_api.dart' show VisitTargetType, VisitTargetTypeX;
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import 'detailing_analytics_tab.dart';
import 'detailing_asset_sheet.dart';
import 'present_sheet.dart';

/// Reaction vocabulary shared with web (`REACTION_COLOR`).
const kDetailingReactions = ['Positive', 'Neutral', 'Skeptical'];

Color detailingReactionColor(String? r) => switch (r) {
      'Positive' => AppColors.success,
      'Skeptical' => AppColors.danger,
      _ => AppColors.warning,
    };

IconData detailingTypeIcon(String type) => switch (type) {
      'pdf' => Icons.picture_as_pdf_outlined,
      'image' => Icons.image_outlined,
      'video' => Icons.play_circle_outline,
      'deck' => Icons.slideshow_outlined,
      _ => Icons.insert_drive_file_outlined,
    };

class DetailingScreen extends ConsumerStatefulWidget {
  const DetailingScreen({super.key});

  @override
  ConsumerState<DetailingScreen> createState() => _DetailingScreenState();
}

class _DetailingScreenState extends ConsumerState<DetailingScreen>
    with SingleTickerProviderStateMixin {
  TabController? _tabs;

  bool get _canAnalyze {
    final permissions =
        ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('detailing', AccessLevel.full);
  }

  @override
  void dispose() {
    _tabs?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // Analytics is Full-only. Read and Write users keep the operational tabs
    // without issuing an analytics query that would be rejected.
    final length = _canAnalyze ? 3 : 2;
    if (_tabs == null || _tabs!.length != length) {
      _tabs?.dispose();
      _tabs = TabController(length: length, vsync: this);
    }

    return Scaffold(
      // The shell above already resizes for the keyboard. This tab container
      // used to resize again — and its own inner library-tab Scaffold resized
      // a third time — so a focused search field lost the equivalent of two
      // keyboard heights of content to blank space.
      resizeToAvoidBottomInset: false,
      body: Column(
        children: [
          TabBar(
            controller: _tabs,
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            tabs: [
              const Tab(text: 'Library'),
              const Tab(text: 'My Sessions'),
              if (_canAnalyze) const Tab(text: 'Analytics'),
            ],
          ),
          Expanded(
            child: TabBarView(
              controller: _tabs,
              children: [
                const _LibraryTab(),
                const _SessionsTab(),
                if (_canAnalyze) const DetailingAnalyticsTab(),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ── library ──────────────────────────────────────────────────────────────

/// The library at a glance, above the list.
///
/// Brings this screen in line with My Day, DCR and Samples, which all open on a
/// summary rather than straight into a list.
///
/// Counts come from the assets already loaded, not a second request, so the
/// banner and the list below it cannot disagree. `sessionCount` is the figure
/// worth surfacing: a library is only useful to the extent it is being
/// presented, and an asset nobody has opened is the thing a manager wants to
/// see.
/// A fixed tile for the asset, so every row lines up.
///
/// Images get a real thumbnail; everything else gets a typed icon rather than a
/// download. Fetching a video or a deck in full just to draw a 44px tile would
/// cost a rep their data allowance for no benefit.
class _AssetThumb extends ConsumerWidget {
  const _AssetThumb({required this.asset});

  final DetailingAsset asset;

  static const double size = 44;


  @override
  Widget build(BuildContext context, WidgetRef ref) {
    Widget shell(Widget child) => Container(
          width: size,
          height: size,
          clipBehavior: Clip.antiAlias,
          decoration: BoxDecoration(
            color: AppColors.brand500.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(AppRadius.md),
          ),
          child: child,
        );

    final fallback = shell(Center(
      child: Icon(detailingTypeIcon(asset.type), size: 22, color: AppColors.brand500),
    ));

    if (asset.type != 'image') return fallback;

    return ref.watch(detailingAssetBytesProvider((id: asset.id, version: asset.version))).when(
          // The icon is the placeholder as well as the fallback, so the tile
          // never flashes empty and never leaves a broken-image glyph.
          loading: () => fallback,
          error: (_, __) => fallback,
          data: (bytes) => shell(
            Image.memory(bytes, fit: BoxFit.cover, errorBuilder: (_, __, ___) => fallback),
          ),
        );
  }
}

class _LibrarySummary extends StatelessWidget {
  const _LibrarySummary({required this.assets, required this.total});

  final List<DetailingAsset> assets;

  /// The filtered total from the server, which may exceed what is loaded —
  /// the library pages now, so the banner must not count only this page.
  final int total;

  @override
  Widget build(BuildContext context) {
    final sessions = assets.fold<int>(0, (n, a) => n + a.sessionCount);
    final unused = assets.where((a) => a.sessionCount == 0).length;

    Widget stat(String label, String value) => Expanded(
          child: Column(
            children: [
              Text(value,
                  style: AppTextStyles.headingSm.copyWith(color: Colors.white)),
              Text(label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm
                      .copyWith(color: Colors.white.withValues(alpha: 0.85))),
            ],
          ),
        );

    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: AppGradients.brand,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Detailing library',
              style: AppTextStyles.headingSm.copyWith(color: Colors.white)),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              stat('Assets', '$total'),
              stat('Presentations', '$sessions'),
              // Named for what it prompts — these are the assets to review or
              // retire, which is more useful than a second copy of the total.
              stat('Never used', '$unused'),
            ],
          ),
        ],
      ),
    );
  }
}

class _LibraryTab extends ConsumerStatefulWidget {
  const _LibraryTab();

  @override
  ConsumerState<_LibraryTab> createState() => _LibraryTabState();
}

class _LibraryTabState extends ConsumerState<_LibraryTab> {
  final _searchController = TextEditingController();
  String _search = '';
  Timer? _debounce;
  DetailingAssetType? _type;
  bool _unusedOnly = false;
  String _sort = 'recent';
  int _page = 1;

  /// Pages already loaded, appended as the library is scrolled.
  final List<DetailingAsset> _loaded = [];
  int _loadedThrough = 0;
  bool _loadingMore = false;

  @override
  void initState() {
    super.initState();
    // Permission grants can change while a user is signed in. Refresh before
    // exposing a recordable presentation action.
    Future.microtask(() => ref.read(permissionsProvider.notifier).refresh());
  }

  DetailingAssetQuery get _query => (
        q: _search,
        productId: '',
        principalId: '',
        type: _type,
        unusedOnly: _unusedOnly,
        sort: _sort,
        page: _page,
      );

  @override
  void dispose() {
    _debounce?.cancel();
    _searchController.dispose();
    super.dispose();
  }

  /// Debounced: a request per keystroke would be one per character across the
  /// whole library.
  void _onSearchChanged(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () {
      if (!mounted) return;
      setState(() {
        _search = value.trim();
        _resetPaging();
      });
    });
  }

  /// Any filter change starts the list again — page 3 of an old result set
  /// describes nothing in a new one.
  void _resetPaging() {
    _page = 1;
    _loaded.clear();
    _loadedThrough = 0;
  }

  List<DetailingAsset> _accumulate(DetailingAssetPage page) {
    if (page.page > _loadedThrough) {
      _loaded.addAll(page.items);
      _loadedThrough = page.page;
    } else if (page.page == 1) {
      _loaded
        ..clear()
        ..addAll(page.items);
      _loadedThrough = 1;
    }
    return List.unmodifiable(_loaded);
  }

  void _loadMore(DetailingAssetPage page) {
    if (_loadingMore || !page.hasMore) return;
    _loadingMore = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      setState(() {
        _page = page.page + 1;
        _loadingMore = false;
      });
    });
  }

  /// Read covers presenting and recording; Write adds authoring; Full adds
  /// archive and team analytics. The effective matrix, not a role name, is the
  /// source of truth so tenant permission changes apply without sign-out.
  bool _can(AccessLevel level) {
    final permissions =
        ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('detailing', level);
  }

  bool get _canPresent => _can(AccessLevel.read);
  bool get _canEdit => _can(AccessLevel.write);
  bool get _canArchive => _can(AccessLevel.full);

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }


  Future<void> _addAsset() async {
    final created = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => const DetailingAssetSheet(),
    );
    if (created == true && mounted) {
      setState(_resetPaging);
      ref.invalidate(detailingAssetsProvider(_query));
      showAppSnack(context, 'Asset added to the library');
    }
  }

  Future<void> _editAsset(DetailingAsset asset) async {
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => DetailingAssetSheet(existing: asset),
    );
    if (saved == true && mounted) {
      ref.invalidate(detailingAssetsProvider(_query));
      showAppSnack(context, 'Asset updated');
    }
  }

  Future<void> _archiveAsset(DetailingAsset asset) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Archive asset?'),
        content: Text(
          '"${asset.title}" will be hidden from the library and from reps. '
          'Existing session records are preserved.',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Archive'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await ref.read(detailingApiProvider).archiveAsset(asset.id);
      ref.invalidate(detailingAssetsProvider(_query));
      if (mounted) showAppSnack(context, 'Asset archived');
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not archive that asset'), error: true);
      }
    }
  }

  Future<void> _present(DetailingAsset asset) async {
    final recorded = await showAdaptiveSheet<bool>(
      context: context,
      builder: (_) => PresentSheet(asset: asset),
    );
    if (recorded == true && mounted) {
      ref.invalidate(myDetailingSessionsProvider);
      ref.invalidate(detailingAssetsProvider(_query));
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(detailingAssetsProvider(_query));
    final scheme = Theme.of(context).colorScheme;

    return Scaffold(
      // The shell above already insets for the keyboard. A nested Scaffold that
      // insets again subtracts the keyboard height twice, leaving a blank band
      // that size between the content and the keyboard.
      resizeToAvoidBottomInset: false,
      // The create case is implemented now: `file_picker` supplies the document
      // chooser that `image_picker` could not, so a PDF or a deck can be
      // uploaded from a phone rather than only from the web console.
      floatingActionButton: _canEdit
          ? FloatingActionButton.extended(
              onPressed: _addAsset,
              icon: const Icon(Icons.add),
              label: const Text('Add asset'),
            )
          : null,
      body: Builder(builder: (context) {
        // The header is built once, outside the async branches.
        //
        // It used to live inside `data:`, so every debounced query change put
        // the provider into `loading`, replaced the whole subtree with
        // skeletons, and disposed the TextField — taking focus and the keyboard
        // with it. That is why only one character could be typed.
        final page = async.valueOrNull;
        final items = page == null ? _loaded : _accumulate(page);
        final firstLoad = _loaded.isEmpty && async.isLoading;
        final failed = _loaded.isEmpty && async.hasError;

        return PrRefreshIndicator(
          onRefresh: () async {
            setState(_resetPaging);
            ref.invalidate(detailingAssetsProvider(_query));
          },
          child: NotificationListener<ScrollNotification>(
            onNotification: (n) {
              if (page != null && n.metrics.pixels >= n.metrics.maxScrollExtent - 400) {
                _loadMore(page);
              }
              return false;
            },
            child: ListView(
              // No keyboard inset here. `Scaffold.resizeToAvoidBottomInset` is
              // on by default, so the body is already shrunk by the keyboard
              // height — adding it again as padding produced a second, empty
              // band the size of the keyboard below the content.
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 96),
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              children: [
                _LibrarySummary(assets: items, total: page?.total ?? items.length),
                const SizedBox(height: AppSpacing.md),
                TextField(
                  controller: _searchController,
                  onChanged: _onSearchChanged,
                  textInputAction: TextInputAction.search,
                  decoration: InputDecoration(
                    hintText: 'Search title, product or brand',
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: _searchController.text.isEmpty
                        ? null
                        : IconButton(
                            icon: const Icon(Icons.close, size: 18),
                            onPressed: () {
                              _searchController.clear();
                              _onSearchChanged('');
                            },
                          ),
                  ),
                ),
                const SizedBox(height: AppSpacing.sm),
                SizedBox(
                  height: 36,
                  child: ListView(
                    scrollDirection: Axis.horizontal,
                    children: [
                      _typeChip('All', _type == null, () => setState(() {
                            _type = null;
                            _resetPaging();
                          })),
                      for (final t in DetailingAssetType.values)
                        _typeChip(t.label, _type == t, () => setState(() {
                              _type = _type == t ? null : t;
                              _resetPaging();
                            })),
                      _typeChip('Never used', _unusedOnly, () => setState(() {
                            _unusedOnly = !_unusedOnly;
                            _resetPaging();
                          })),
                      _typeChip('Most used', _sort == 'sessions', () => setState(() {
                            _sort = _sort == 'sessions' ? 'recent' : 'sessions';
                            _resetPaging();
                          })),
                      _typeChip('A–Z', _sort == 'title', () => setState(() {
                            _sort = _sort == 'title' ? 'recent' : 'title';
                            _resetPaging();
                          })),
                    ],
                  ),
                ),
                const SizedBox(height: AppSpacing.sm),
                Text(
                    items.length == (page?.total ?? items.length)
                        ? 'Library · ${page?.total ?? items.length}'
                        : 'Showing ${items.length} of ${page!.total}',
                    style: AppTextStyles.labelSm.copyWith(
                      fontWeight: FontWeight.w800,
                      letterSpacing: 1,
                      color: scheme.onSurfaceVariant,
                    )),
                const SizedBox(height: AppSpacing.sm),

                // Only the results swap between states, so the controls above
                // keep their identity — and the field keeps focus.
                if (firstLoad)
                  const Column(children: [SkeletonCard(), SkeletonCard(), SkeletonCard()])
                else if (failed)
                  EmptyStateView(
                    icon: Icons.cloud_off_outlined,
                    title: "Couldn't load the library",
                    description: _reason(async.error!, 'Pull down to try again.'),
                  )
                else if (items.isEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: AppSpacing.xl),
                    child: EmptyStateView(
                      icon: Icons.folder_open_outlined,
                      title: 'No assets found',
                      description: _search.isNotEmpty || _type != null || _unusedOnly
                          ? 'Nothing matches these filters.'
                          : 'Assets added on the web console appear here.',
                    ),
                  )
                else
                  for (var i = 0; i < items.length; i++)
                    Padding(
                      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                      child: _AssetCard(
                        asset: items[i],
                        canEdit: _canEdit,
                        canArchive: _canArchive,
                        onPresent: _canPresent ? () => _present(items[i]) : null,
                        onEdit: () => _editAsset(items[i]),
                        onArchive: () => _archiveAsset(items[i]),
                      ),
                    ),

                if (page?.hasMore ?? false)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: AppSpacing.lg),
                    child: Center(
                      child: SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        );
      }),
    );
  }

  Widget _typeChip(String label, bool selected, VoidCallback onTap) => Padding(
        padding: const EdgeInsets.only(right: 6),
        child: ChoiceChip(
          label: Text(label),
          selected: selected,
          onSelected: (_) => onTap(),
          showCheckmark: false,
          selectedColor: AppColors.brand500,
          labelStyle: AppTextStyles.labelSm.copyWith(
            fontWeight: FontWeight.w600,
            color: selected ? Colors.white : null,
          ),
        ),
      );
}

class _AssetCard extends StatelessWidget {
  const _AssetCard({
    required this.asset,
    required this.canEdit,
    required this.canArchive,
    required this.onPresent,
    required this.onEdit,
    required this.onArchive,
  });

  final DetailingAsset asset;
  final bool canEdit;
  final bool canArchive;
  final VoidCallback? onPresent;
  final VoidCallback onEdit;
  final VoidCallback onArchive;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      onTap: onPresent,
      child: Row(
        children: [
          _AssetThumb(asset: asset),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(asset.title,
                    style: AppTextStyles.headingSm,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text(
                  [asset.productName, asset.principalName]
                          .whereType<String>()
                          .join(' · ')
                          .trim()
                          .isEmpty
                      ? 'Unassigned'
                      : [asset.productName, asset.principalName]
                          .whereType<String>()
                          .join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                ),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    PrBadge('v${asset.version}', tone: PrBadgeTone.neutral),
                    if (asset.sessionCount > 0)
                      PrBadge('${asset.sessionCount} sessions', tone: PrBadgeTone.info),
                    if (!asset.isViewable)
                      const PrBadge('Web only', tone: PrBadgeTone.warning),
                  ],
                ),
              ],
            ),
          ),
          if (canEdit || canArchive)
            PopupMenuButton<String>(
              tooltip: 'Asset actions',
              onSelected: (v) => v == 'edit' ? onEdit() : onArchive(),
              itemBuilder: (context) => [
                if (canEdit)
                  const PopupMenuItem(value: 'edit', child: Text('Edit')),
                if (canArchive)
                  const PopupMenuItem(value: 'archive', child: Text('Archive')),
              ],
            ),
        ],
      ),
    );
  }
}

// ── my sessions ──────────────────────────────────────────────────────────

class _SessionsTab extends ConsumerStatefulWidget {
  const _SessionsTab();

  @override
  ConsumerState<_SessionsTab> createState() => _SessionsTabState();
}

class _SessionsTabState extends ConsumerState<_SessionsTab> {
  final _searchController = TextEditingController();
  String _search = '';
  Timer? _debounce;

  /// Which client class the history is narrowed to, and optionally which one.
  VisitTargetType? _targetType;
  String _targetId = '';
  int _page = 1;

  final List<DetailingSession> _loaded = [];
  int _loadedThrough = 0;
  bool _loadingMore = false;

  DetailingSessionQuery get _query => (
        q: _search,
        assetId: '',
        targetType: _targetType?.wire ?? '',
        targetId: _targetId,
        reaction: '',
        page: _page,
      );

  @override
  void dispose() {
    _debounce?.cancel();
    _searchController.dispose();
    super.dispose();
  }

  void _onSearchChanged(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () {
      if (!mounted) return;
      setState(() {
        _search = value.trim();
        _resetPaging();
      });
    });
  }

  void _resetPaging() {
    _page = 1;
    _loaded.clear();
    _loadedThrough = 0;
  }

  List<DetailingSession> _accumulate(DetailingSessionPage page) {
    if (page.page > _loadedThrough) {
      _loaded.addAll(page.items);
      _loadedThrough = page.page;
    } else if (page.page == 1) {
      _loaded
        ..clear()
        ..addAll(page.items);
      _loadedThrough = 1;
    }
    return List.unmodifiable(_loaded);
  }

  void _loadMore(DetailingSessionPage page) {
    if (_loadingMore || !page.hasMore) return;
    _loadingMore = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      setState(() {
        _page = page.page + 1;
        _loadingMore = false;
      });
    });
  }

  /// Client-class chips. Tapping the active one clears it, so a filter is never
  /// a trap that needs a second control to undo.
  Widget _typeFilters() {
    return SizedBox(
      height: 36,
      child: ListView(
        scrollDirection: Axis.horizontal,
        children: [
          ChoiceChip(
            label: const Text('All'),
            selected: _targetType == null && _targetId.isEmpty,
            visualDensity: VisualDensity.compact,
            onSelected: (_) => setState(() {
              _targetType = null;
              _targetId = '';
              _resetPaging();
            }),
          ),
          for (final t in VisitTargetType.values) ...[
            const SizedBox(width: AppSpacing.sm),
            ChoiceChip(
              label: Text('${t.label}s'),
              selected: _targetType == t,
              visualDensity: VisualDensity.compact,
              onSelected: (_) => setState(() {
                _targetType = _targetType == t ? null : t;
                // The chosen client belongs to the old type; an id from one
                // table means nothing in another.
                _targetId = '';
                _resetPaging();
              }),
            ),
          ],
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(myDetailingSessionsProvider(_query));
    final scheme = Theme.of(context).colorScheme;

    // Built outside the async branches, for the same reason as the library: a
    // debounced query change puts the provider into `loading`, and rebuilding
    // the field from a different subtree disposes it — focus and keyboard go
    // with it after a single character.
    final page = async.valueOrNull;
    final items = page == null ? _loaded : _accumulate(page);
    final firstLoad = _loaded.isEmpty && async.isLoading;
    final failed = _loaded.isEmpty && async.hasError;

    return PrRefreshIndicator(
      onRefresh: () async {
        setState(_resetPaging);
        ref.invalidate(myDetailingSessionsProvider(_query));
      },
      child: NotificationListener<ScrollNotification>(
        onNotification: (n) {
          if (page != null && n.metrics.pixels >= n.metrics.maxScrollExtent - 400) {
            _loadMore(page);
          }
          return false;
        },
        child: ListView(
          // As above: the Scaffold already accounts for the keyboard.
          padding: const EdgeInsets.all(AppSpacing.lg),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          children: [
            TextField(
              controller: _searchController,
              onChanged: _onSearchChanged,
              textInputAction: TextInputAction.search,
              decoration: InputDecoration(
                hintText: 'Search asset, client or rep',
                prefixIcon: const Icon(Icons.search, size: 20),
                suffixIcon: _searchController.text.isEmpty
                    ? null
                    : IconButton(
                        icon: const Icon(Icons.close, size: 18),
                        onPressed: () {
                          _searchController.clear();
                          _onSearchChanged('');
                        },
                      ),
                isDense: true,
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
            _typeFilters(),
            const SizedBox(height: AppSpacing.md),

            if (firstLoad)
              const Column(children: [SkeletonCard(), SkeletonCard()])
            else if (failed)
              const EmptyStateView(
                icon: Icons.cloud_off_outlined,
                title: "Couldn't load your sessions",
                description: 'Pull down to try again.',
              )
            else if (items.isEmpty)
              Padding(
                padding: const EdgeInsets.only(top: AppSpacing.xl),
                child: EmptyStateView(
                  icon: Icons.history_outlined,
                  title: 'No sessions found',
                  description: _search.isNotEmpty || _targetType != null
                      ? 'Nothing matches these filters.'
                      : 'Present an asset to a client to record your first session.',
                ),
              )
            else
              for (final s in items)
                Padding(
                  padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                  child: PrCard(
                    child: Row(
                      children: [
                        Icon(detailingTypeIcon(s.assetType),
                            size: 20, color: scheme.onSurfaceVariant),
                        const SizedBox(width: AppSpacing.md),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(s.assetTitle,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: AppTextStyles.bodyMd),
                              Text(
                                // The client, when it happened, and who gave
                                // it. The date was on this row before the
                                // rewrite and is what makes history readable.
                                [
                                  s.doctorName,
                                  DateFormat('d MMM, h:mm a').format(s.createdAt),
                                  s.repName,
                                ]
                                    .whereType<String>()
                                    .where((t) => t.isNotEmpty)
                                    .join(' · '),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppTextStyles.labelSm
                                    .copyWith(color: scheme.onSurfaceVariant),
                              ),
                            ],
                          ),
                        ),
                        if ((s.reaction ?? '').isNotEmpty)
                          PrBadge(s.reaction!, tone: PrBadgeTone.neutral),
                      ],
                    ),
                  ),
                ),

            if (page?.hasMore ?? false)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: AppSpacing.lg),
                child: Center(
                  child: SizedBox.square(
                    dimension: 20,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

}

/// Shared by the analytics tab.
class DetailingStatCard extends StatelessWidget {
  const DetailingStatCard({
    required this.label,
    required this.value,
    required this.icon,
    required this.color,
    super.key,
  });

  final String label;
  final String value;
  final IconData icon;
  final Color color;

  @override
  Widget build(BuildContext context) =>
      PrKpiCard(label: label, value: value, icon: icon, color: color);
}
