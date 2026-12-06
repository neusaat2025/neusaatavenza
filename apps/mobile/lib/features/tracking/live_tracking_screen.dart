import '../../core/api/field_day_api.dart';
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:latlong2/latlong.dart';

import '../../core/api/territories_api.dart';
import '../../core/api/tracking_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/map/safe_map.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/skeleton.dart';
import 'live_team_panel.dart';
import 'rep_day_screen.dart';

/// Live field visibility for managers and admins.
///
/// This used to read `/field-days/manager/live`, which returns only sessions
/// whose status is `active`. A rep who had not started a field day, or whose
/// day had auto-closed, was simply absent — so the screen could not answer
/// "who is out of contact?", which is the question it exists for. Web has
/// always read `/tracking/live`, which returns every rep with a known
/// position plus a presence status. Both platforms now read the same source.
class LiveTrackingScreen extends ConsumerStatefulWidget {
  const LiveTrackingScreen({super.key});

  @override
  ConsumerState<LiveTrackingScreen> createState() => _LiveTrackingScreenState();
}

class _LiveTrackingScreenState extends ConsumerState<LiveTrackingScreen> with WidgetsBindingObserver {
  Timer? _poll;
  String _search = '';
  RepPresence? _presence;
  String? _territoryId;
  String? _selectedId;

  // Poll only the visible foreground route. Capture timestamps remain authoritative.
  int _pollSeconds = 30;
  void _armPoll() {
    _poll?.cancel();
    _poll = Timer.periodic(Duration(seconds: _pollSeconds), (_) {
      if (WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed && (ModalRoute.of(context)?.isCurrent ?? false) && TickerMode.valuesOf(context).enabled) _refresh();
    });
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _armPoll();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _poll?.cancel();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if(state == AppLifecycleState.resumed) { _armPoll(); if (ModalRoute.of(context)?.isCurrent ?? false) _refresh(); }
    else { _poll?.cancel(); }
  }

  void _refresh() {
    if (!mounted) return;
    ref.invalidate(liveRepsProvider(_territoryId));
    ref.invalidate(trackingSummaryProvider(_territoryId));
  }

  /// A full screen, not a sheet.
  ///
  /// Reviewing a day means reading a route, and a 220px map inside a bottom
  /// sheet could only show that one existed. The dedicated screen also owns the
  /// playback ticker, which must be disposed with the route rather than left
  /// running behind a dismissed sheet.
  void _openDay(LiveRep rep) {
    Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => RepDayScreen(repId: rep.mrId, repName: rep.name),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final seconds = ref.watch(fieldDayConfigProvider).valueOrNull?.managerPollSeconds ?? 30;
    if (seconds != _pollSeconds) { _pollSeconds = seconds; _armPoll(); }
    final async = ref.watch(liveRepsProvider(_territoryId));

    return Scaffold(
      body: async.when(
        loading: () => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [
            SkeletonCard(height: 100),
            SizedBox(height: AppSpacing.sm),
            SkeletonCard(height: 96),
            SkeletonCard(height: 96),
          ],
        ),
        error: (e, _) => EmptyStateView(
          icon: Icons.wifi_off_rounded,
          title: "Couldn't load live tracking",
          description: 'Check your connection and try again.',
          action: OutlinedButton.icon(
            onPressed: _refresh,
            icon: const Icon(Icons.refresh_rounded),
            label: const Text('Retry'),
          ),
        ),
        data: (all) {
          if (all.isEmpty && _territoryId == null) {
            return EmptyStateView(
              icon: Icons.location_off_outlined,
              title: 'No field team tracked',
              description:
                  'Team members appear here once they start a field day from the mobile app.',
              action: OutlinedButton.icon(
                onPressed: _refresh,
                icon: const Icon(Icons.refresh_rounded),
                label: const Text('Refresh'),
              ),
            );
          }

          final items = visibleReps(all, search: _search, presence: _presence);
          final selected = items.where((r) => r.mrId == _selectedId).firstOrNull;

          return MapWorkspace(
            map: _map(items, selected),
            panel: LiveTeamPanel(
              reps: items,
              totalCount: all.length,
              summary: ref.watch(trackingSummaryProvider(_territoryId)).valueOrNull ??
                  TrackingSummary.empty,
              territories: ref.watch(operationalTerritoriesProvider).valueOrNull ?? const [],
              search: _search,
              presence: _presence,
              territoryId: _territoryId,
              selectedId: _selectedId,
              onSearch: (v) => setState(() => _search = v),
              onPresence: (p) => setState(() => _presence = p),
              onTerritory: (id) => setState(() {
                _territoryId = id;
                // The selection came from the previous territory's result set.
                _selectedId = null;
              }),
              onClear: () => setState(() {
                _search = '';
                _presence = null;
                _territoryId = null;
              }),
              onSelect: (rep) => setState(
                  () => _selectedId = _selectedId == rep.mrId ? null : rep.mrId),
              onViewDay: _openDay,
              onViewAlerts: (rep) {
                final alertId = rep.fieldDay?.firstAlertId;
                final sessionId = rep.fieldDay?.id;
                if (alertId != null && sessionId != null) {
                  context.push('/field-days?session=${Uri.encodeQueryComponent(sessionId)}&alert=${Uri.encodeQueryComponent(alertId)}');
                }
              },
            ),
          );
        },
      ),
    );
  }

  Widget _map(List<LiveRep> items, LiveRep? selected) {
    // A rep row with no fix at all reports 0,0, and a corrupt row can report
    // NaN — `safeLatLng` rejects both. Plotting either drags the camera into
    // the Atlantic at best, and at worst collapses the bounds so flutter_map
    // asks for an infinite zoom.
    final placed = <(LiveRep, LatLng)>[
      for (final rep in items)
        if (safeLatLng(rep.lat, rep.lng) case final point?) (rep, point),
    ];
    if (placed.isEmpty) {
      return const EmptyStateView(
        icon: Icons.gps_off_rounded,
        title: 'Waiting for GPS',
        description: 'No location samples have arrived for the current filter.',
      );
    }

    // One rep on screen is the common case for a small team, and a single
    // point has no span to fit — `SafeCamera` centres on it instead.
    final camera = SafeCamera.forPoints(
      placed.map((entry) => entry.$2),
      padding: const EdgeInsets.all(64),
      singlePointZoom: 14,
    );
    return FlutterMap(
      options: camera.toOptions(),
      children: [
        TileLayer(
          urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
          userAgentPackageName: 'com.neusaat.avenza',
        ),
        MarkerLayer(
          markers: [
            for (final (r, point) in placed)
              Marker(
                point: point,
                width: 54,
                height: 54,
                child: Semantics(
                  button: true,
                  label: '${r.name}, ${r.statusLabel}, '
                      '${r.todayVisits} visits today',
                  child: GestureDetector(
                    onTap: () => setState(() =>
                        _selectedId = _selectedId == r.mrId ? null : r.mrId),
                    child: Container(
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: presenceColor(r.status),
                        shape: BoxShape.circle,
                        border: Border.all(
                          color: selected?.mrId == r.mrId
                              ? AppColors.brand500
                              : Colors.white,
                          width: selected?.mrId == r.mrId ? 4 : 3,
                        ),
                        boxShadow:
                            AppElevation.level2(Theme.of(context).brightness),
                      ),
                      child: Text(
                        _initials(r.name),
                        style: const TextStyle(
                            color: Colors.white, fontWeight: FontWeight.w700),
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ],
    );
  }

  static String _initials(String name) => name
      .trim()
      .split(RegExp(r'\s+'))
      .where((p) => p.isNotEmpty)
      .map((p) => p[0])
      .take(2)
      .join()
      .toUpperCase();
}
