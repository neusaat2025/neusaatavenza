import 'dart:async';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart' show mapEquals;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/api/dio_client.dart';
import '../../core/db/sync_notifier.dart';
import '../../core/rbac/permissions.dart';
import '../auth/auth_notifier.dart';
import 'avi_header.dart';
import 'avi_live_model.dart';
import 'avi_model.dart';
import 'avi_preferences.dart';
import 'avi_settings_sheet.dart';
import 'avi_speech.dart';

/// Existing dashboards keep their header when an older API or the pilot flag
/// disables Avi. No fixture data is ever used in the live app.
final aviRefreshProvider = StateProvider<int>((ref) => 0);
final aviSyncProvider =
    Provider<SyncState>((ref) => ref.watch(syncNotifierProvider));
final _greetedProvider = Provider<Set<String>>((ref) => <String>{});

class AviDashboardHeader extends ConsumerWidget {
  const AviDashboardHeader(
      {super.key,
      required this.fallback,
      this.companionFooter,
      this.rich = false,
      this.identity = '',
      this.date = ''});
  final Widget fallback;
  final Widget? companionFooter;
  final bool rich;
  final String identity, date;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    if (!const bool.fromEnvironment('AVI_COMPANION', defaultValue: true) ||
        user == null) {
      return fallback;
    }
    return _LiveAvi(
        key: ValueKey('${user.tenantId}/${user.id}'),
        tenantId: user.tenantId,
        userId: user.id,
        name: user.name,
        fallback: fallback,
        rich: rich,
        identity: identity,
        date: date,
        footer: companionFooter);
  }
}

class _LiveAvi extends ConsumerStatefulWidget {
  const _LiveAvi(
      {super.key,
      required this.tenantId,
      required this.userId,
      required this.name,
      required this.fallback,
      this.footer,
      this.rich = false,
      this.identity = '',
      this.date = ''});
  final String tenantId, userId, name;
  final Widget fallback;
  final Widget? footer;
  final bool rich;
  final String identity, date;
  @override
  ConsumerState<_LiveAvi> createState() => _LiveAviState();
}

class _LiveAviState extends ConsumerState<_LiveAvi>
    with WidgetsBindingObserver, AutomaticKeepAliveClientMixin {
  @override
  bool get wantKeepAlive => true;
  bool _animationVisible = true;
  late final _store =
      AviPreferencesStore(tenantId: widget.tenantId, userId: widget.userId);
  final _speech = AviSpeech();
  final _headerKey = GlobalKey();
  AviPreferences _prefs = const AviPreferences();
  AviSnapshot? _snapshot;
  bool _enabled = false,
      _failed = false,
      _prefsLoaded = false,
      _foreground = true;
  bool _firstSnapshot = true;
  int _generation = 0;
  CancelToken? _request;
  Timer? _timer;
  GoRouter? _router;
  ScrollPosition? _scroll;
  String? _gesture, _spokenText;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _speech.addListener(_redraw);
    unawaited(_init());
    _timer = Timer.periodic(const Duration(seconds: 60), (_) {
      if (_visible) unawaited(_load());
    });
  }

  Future<void> _init() async {
    final prefs = await _store.load();
    if (!mounted) return;
    setState(() {
      _prefs = prefs;
      _prefsLoaded = true;
    });
    await _load();
  }

  void _redraw() {
    if (mounted) setState(() {});
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final router = GoRouter.maybeOf(context);
    if (router != null && _router != router) {
      _router?.routerDelegate.removeListener(_routeChanged);
      _router = router;
      router.routerDelegate.addListener(_routeChanged);
    }
    final scroll = Scrollable.maybeOf(context)?.position;
    if (_scroll != scroll) {
      _scroll?.removeListener(_scrolled);
      _scroll = scroll;
      scroll?.addListener(_scrolled);
    }
  }

  bool get _onDashboard => const {'/dashboard', '/manager'}
      .contains(_router?.routeInformationProvider.value.uri.path);
  bool get _visible {
    if (!mounted || !_foreground || !_onDashboard) return false;
    final box = _headerKey.currentContext?.findRenderObject() ??
        context.findRenderObject();
    if (box is! RenderBox || !box.hasSize || !box.attached) return false;
    final offset = box.localToGlobal(Offset.zero);
    final height = MediaQuery.sizeOf(context).height;
    return offset.dy + box.size.height > 0 && offset.dy < height;
  }

  void _scrolled() {
    final visible = _visible;
    if (visible != _animationVisible && mounted) {
      setState(() => _animationVisible = visible);
    }
    if (!_visible && (_speech.speaking || _speech.busy)) {
      unawaited(_speech.stop());
    }
  }

  void _routeChanged() {
    unawaited(_speech.stop());
    // Router listeners may run while a route is being built.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _onDashboard) unawaited(_load());
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (mounted) setState(() => _animationVisible = _foreground && _visible);
    if (!_foreground) {
      unawaited(_speech.stop());
    } else if (_onDashboard) {
      unawaited(_load());
    }
  }

  Future<void> _load({bool clear = false}) async {
    if (!mounted || !_prefsLoaded) return;
    // Several startup/resume listeners ask for the same snapshot. Share the
    // active request unless an explicit reset needs to cancel it.
    if (!clear && _request != null && !_request!.isCancelled) return;
    final generation = ++_generation;
    _request?.cancel();
    final permissions = ref.read(permissionsProvider).valueOrNull;
    if (permissions?.can('dashboard') != true) {
      if (_enabled) {
        setState(() {
          _enabled = false;
          _snapshot = null;
        });
      }
      return;
    }
    final token = _request = CancelToken();
    if (clear) {
      unawaited(_speech.stop());
      setState(() {
        _snapshot = null;
        _enabled = false;
      });
    }
    try {
      final response = await ref.read(apiClientProvider).get<dynamic>(
          '/dashboard/companion',
          cancelToken: token,
          options: Options(receiveTimeout: const Duration(seconds: 15)));
      if (!mounted || generation != _generation) return;
      final data = response.data;
      if (data is! Map || data['version'] != 1 || data['enabled'] != true) {
        await _speech.stop();
        if (mounted && generation == _generation) {
          setState(() {
            _enabled = false;
            _snapshot = null;
          });
        }
        return;
      }
      final snapshot = AviSnapshot(Map<String, dynamic>.from(data));
      final initial = _firstSnapshot;
      _firstSnapshot = false;
      setState(() {
        _snapshot = snapshot;
        _enabled = true;
        _failed = false;
      });
      final guidance = aviGuidance(
          snapshot: snapshot,
          permissions: permissions!,
          sync: ref.read(aviSyncProvider),
          name: widget.name,
          now: DateTime.now());
      final sync = ref.read(aviSyncProvider);
      // Startup sync may still be busy when the first server read finishes.
      // Establish the historical baseline anyway, without celebrating it later.
      if (initial && snapshot.eventId != null) {
        await _store.claimEvent(snapshot.eventId!).catchError((_) => false);
        if (snapshot.dayComplete) {
          await _store
              .claimEvent('day:${snapshot.effectiveDate}:${snapshot.eventId}')
              .catchError((_) => false);
        }
      }
      final confirmed = !snapshot.stale(DateTime.now()) &&
          !snapshot.partial &&
          sync.pending == 0 &&
          sync.failed == 0 &&
          sync.status == SyncStatus.idle;
      if (confirmed) {
        final event = guidance.presentation.eventId ?? snapshot.eventId;
        if (event != null) {
          final unseen =
              await _store.claimEvent(event).catchError((_) => false);
          if (mounted &&
              generation == _generation &&
              unseen &&
              !initial &&
              _visible &&
              ![AviMood.attention, AviMood.review, AviMood.offline]
                  .contains(guidance.presentation.mood)) {
            setState(() => _gesture = event);
          }
        }
      }
      if (mounted &&
          generation == _generation &&
          _visible &&
          ref.read(_greetedProvider).add(_store.key)) {
        setState(() => _gesture = 'greeting:${_store.key}');
      }
    } on DioException catch (e) {
      if (!mounted || generation != _generation || CancelToken.isCancel(e)) {
        return;
      }
      if ([401, 403, 404].contains(e.response?.statusCode)) {
        await _speech.stop();
        if (mounted && generation == _generation) {
          setState(() {
            _enabled = false;
            _snapshot = null;
          });
        }
      } else {
        setState(() => _failed = true);
      }
    } catch (_) {
      if (mounted && generation == _generation) setState(() => _failed = true);
    } finally {
      if (identical(_request, token)) _request = null;
    }
  }

  Future<void> _navigate(AviDestination? destination) async {
    await _speech.stop();
    if (!mounted) return;
    if (destination == null) {
      await _load();
      return;
    }
    final permissions = ref.read(permissionsProvider).valueOrNull;
    if (permissions == null || !destination.allowed(permissions)) {
      await _load(clear: true);
      return;
    }
    await context.push(destination.path);
    if (mounted) await _load();
  }

  Future<void> _settings() async {
    await _speech.stop();
    if (!mounted) return;
    await showModalBottomSheet<void>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        builder: (_) => FractionallySizedBox(
            heightFactor: .8,
            child: AviSettingsSheet(
                preferences: _prefs,
                speech: _speech,
                onChanged: (value) async {
                  await _store.save(value);
                  if (mounted) setState(() => _prefs = value);
                })));
  }

  @override
  void dispose() {
    ++_generation;
    _request?.cancel();
    _timer?.cancel();
    _router?.routerDelegate.removeListener(_routeChanged);
    _scroll?.removeListener(_scrolled);
    WidgetsBinding.instance.removeObserver(this);
    _speech.removeListener(_redraw);
    _speech.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final permissions =
        ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    final sync = ref.watch(aviSyncProvider);
    ref.listen(aviSyncProvider, (previous, next) {
      if (next.lastSync != previous?.lastSync ||
          (previous?.status == SyncStatus.offline &&
              next.status == SyncStatus.idle)) {
        unawaited(_load());
      }
    });
    ref.listen(aviRefreshProvider, (_, __) => unawaited(_load()));
    ref.listen(permissionsProvider, (previous, next) {
      final before = previous?.valueOrNull;
      final after = next.valueOrNull;
      if (before?.loaded != after?.loaded ||
          before?.workspace != after?.workspace ||
          before?.aiEnabled != after?.aiEnabled ||
          before?.fulfilStock != after?.fulfilStock ||
          !mapEquals(before?.permissions, after?.permissions)) {
        unawaited(_load(clear: true));
      }
    });
    if (!_enabled || !_prefsLoaded || !permissions.can('dashboard')) {
      return widget.fallback;
    }
    final guidance = aviGuidance(
        snapshot: _snapshot,
        permissions: permissions,
        sync: sync,
        name: widget.name,
        now: DateTime.now(),
        fetchFailed: _failed);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      TickerMode(
          enabled: _animationVisible && _foreground,
          child: AviHeader(
              key: _headerKey,
              presentation: guidance.presentation,
              rich: widget.rich,
              identity: widget.identity,
              date: widget.date,
              footer: widget.rich ? widget.footer : null,
              appearance: _prefs.appearance,
              reducedMotion: _prefs.reducedMotion,
              hidden: _prefs.hidden,
              gestureId: _gesture,
              speaking: _speech.speaking,
              speechBusy: _speech.busy,
              onAction: () => _navigate(guidance.destination),
              onSettings: _settings,
              onSpeak: () {
                setState(() => _spokenText = guidance.presentation.brief);
                unawaited(_speech.toggle(guidance.presentation.brief,
                    voice: _prefs.voice));
              })),
      if (_spokenText != null && !_prefs.hidden)
        Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Semantics(liveRegion: false, child: Text(_spokenText!)),
                  if (_speech.error != null)
                    Text(_speech.error!,
                        style: TextStyle(
                            color: Theme.of(context).colorScheme.error)),
                  Row(children: [
                    if (_snapshot?.detailsAction?.allowed(permissions) == true)
                      TextButton(
                          onPressed: () => _navigate(_snapshot!.detailsAction),
                          child: const Text('More details')),
                    TextButton(
                        onPressed: () {
                          unawaited(_speech.stop());
                          setState(() => _spokenText = null);
                        },
                        child: const Text('Close brief')),
                  ]),
                ])),
      if (!widget.rich && widget.footer != null) widget.footer!,
    ]);
  }
}
