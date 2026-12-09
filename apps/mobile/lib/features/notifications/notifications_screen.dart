import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/dio_client.dart';
import '../../core/api/daily_plan_api.dart';
import '../../core/api/dcr_api.dart';
import '../../core/api/samples_api.dart';
import '../../core/api/tour_plan_api.dart';
import '../../core/api/field_day_api.dart';
import '../../core/notifications/notification_routes.dart';
import '../../core/rbac/permissions.dart';
import '../../core/router/app_router.dart';
import '../../core/theme/tokens.dart';
import '../../shared/haptics.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/app_snack.dart';
import 'notification_models.dart';
import '../notices/company_updates_api.dart';

Future<void> refreshNotificationDestination(WidgetRef ref, String route) async {
  final uri = Uri.tryParse(route);
  if (uri?.path == AppRoutes.dailyPlan) {
    ref.invalidate(dailyPlanProvider);
    return;
  }
  if (uri?.path == '/notices') {
    ref.invalidate(companyUpdatesProvider);
    ref.invalidate(companyUpdatesUnreadProvider);
    return;
  }
  if (uri?.path == '/order-fulfilment' &&
      uri?.queryParameters['order'] != null) {
    await ref
        .read(apiClientProvider)
        .get<dynamic>('/orders/${uri!.queryParameters['order']}/workflow');
    return;
  }
  if (uri?.path == '/stock-requests' &&
      uri?.queryParameters['request'] != null) {
    await ref
        .read(apiClientProvider)
        .get<dynamic>('/stock-requests/${uri!.queryParameters['request']}');
    return;
  }
  if (uri?.path == '/field-days') {
    ref.invalidate(managerFieldDaysProvider(null));
    ref.invalidate(managerFieldDayAlertsProvider(null));
    final sessionId = uri?.queryParameters['session'];
    if (sessionId != null) {
      ref.invalidate(managerFieldDayDetailProvider(sessionId));
      await ref.read(managerFieldDayDetailProvider(sessionId).future);
    }
    return;
  }
  if (uri?.path == '/dcr') {
    final reportId = uri?.queryParameters['report'];
    ref.invalidate(dcrPageProvider);
    ref.invalidate(dcrPendingCountProvider);
    ref.invalidate(dcrTodayProvider);
    if (reportId != null) {
      ref.invalidate(dcrDetailProvider(reportId));
      await ref.read(dcrDetailProvider(reportId).future);
    }
    return;
  }
  if (uri?.path != '/tour-plan') return;
  final month = uri?.queryParameters['month'];
  final planId = uri?.queryParameters['plan'];
  ref.invalidate(pendingTourPlansProvider);
  ref.invalidate(sampleAvailabilityProvider);
  if (month != null) {
    ref.invalidate(myTourPlanProvider(month));
    ref.invalidate(teamTourPlansProvider(month));
    ref.invalidate(samplePlansForMonthProvider(month));
  }
  if (planId != null) {
    ref.invalidate(tourPlanByIdProvider(planId));
    await ref.read(tourPlanByIdProvider(planId).future);
  } else if (month != null) {
    await ref.read(myTourPlanProvider(month).future);
  }
}

final notificationsProvider =
    AsyncNotifierProvider<NotificationsNotifier, List<AppNotification>>(
        NotificationsNotifier.new);

/// How often the inbox is refreshed while the app is open. Only some
/// notifications arrive with a push (which refreshes it at once); the rest —
/// an auto-submitted DCR, a payroll notice — would otherwise wait for a restart.
const notificationsRefreshInterval = Duration(seconds: 60);

class NotificationsNotifier extends AsyncNotifier<List<AppNotification>> {
  @override
  Future<List<AppNotification>> build() async {
    final timer = Timer.periodic(notificationsRefreshInterval, (_) {
      final lifecycle = WidgetsBinding.instance.lifecycleState;
      if (lifecycle == null || lifecycle == AppLifecycleState.resumed) ref.invalidateSelf();
    });
    ref.onDispose(timer.cancel);
    // Coming back to the app is when someone looks at the bell.
    AppLifecycleListener? lifecycle;
    try {
      lifecycle = AppLifecycleListener(onResume: ref.invalidateSelf);
    } catch (_) {
      // No widgets binding (plain unit tests): the timer still refreshes.
    }
    ref.onDispose(() => lifecycle?.dispose());
    final r = await ref.watch(apiClientProvider).get<dynamic>('/notifications');
    final list = r.data is Map ? r.data['rows'] : r.data;
    if (list is! List) throw StateError('Invalid notifications response');
    return list
        .whereType<Map>()
        .map(
            (item) => AppNotification.fromJson(Map<String, dynamic>.from(item)))
        .toList();
  }

  Future<void> markRead(String id) async {
    final previous = state.valueOrNull;
    if (previous == null) return;
    state = AsyncData(
        previous.map((n) => n.id == id ? n.copyWith(read: true) : n).toList());
    try {
      await ref
          .read(apiClientProvider)
          .patch<dynamic>('/notifications/$id/read');
    } catch (_) {
      state = AsyncData(previous);
      rethrow;
    }
  }

  Future<void> markAllRead() async {
    final previous = state.valueOrNull;
    if (previous == null) return;
    state = AsyncData(previous.map((n) => n.copyWith(read: true)).toList());
    try {
      await ref
          .read(apiClientProvider)
          .patch<dynamic>('/notifications/read-all');
    } catch (_) {
      state = AsyncData(previous);
      rethrow;
    }
  }
}

final unreadNotificationCountProvider = Provider<int>((ref) {
  final async = ref.watch(notificationsProvider);
  return async.maybeWhen(
    data: (rows) => rows.where((n) => !n.read).length,
    orElse: () => 0,
  );
});

class NotificationsScreen extends ConsumerStatefulWidget {
  const NotificationsScreen({super.key});

  @override
  ConsumerState<NotificationsScreen> createState() =>
      _NotificationsScreenState();
}

class _NotificationsScreenState extends ConsumerState<NotificationsScreen> {
  @override
  void initState() {
    super.initState();
    // Opening the inbox always shows what is on the server now.
    Future.microtask(() {
      if (mounted) ref.invalidate(notificationsProvider);
    });
  }

  Future<void> _refresh() async {
    ref.invalidate(notificationsProvider);
    try {
      await ref.read(notificationsProvider.future);
    } catch (_) {
      // The error state is shown by the list itself.
    }
  }

  Future<void> _markAllRead(BuildContext context, WidgetRef ref) async {
    AppHaptics.light();
    try {
      await ref.read(notificationsProvider.notifier).markAllRead();
    } catch (_) {
      if (context.mounted) {
        showAppSnack(
            context, 'Could not mark notifications as read. Try again.',
            error: true);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(notificationsProvider);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Notifications'),
        actions: [
          async.maybeWhen(
            data: (rows) => rows.any((n) => !n.read)
                ? TextButton(
                    onPressed: () => _markAllRead(context, ref),
                    child: const Text('Mark all read'),
                  )
                : const SizedBox.shrink(),
            orElse: () => const SizedBox.shrink(),
          ),
        ],
      ),
      body: async.when(
        loading: () => ListView(
          children: const [
            Padding(
                padding: EdgeInsets.all(AppSpacing.lg),
                child: SkeletonBox(height: 64)),
            Padding(
                padding: EdgeInsets.symmetric(
                    horizontal: AppSpacing.lg, vertical: 4),
                child: SkeletonBox(height: 64)),
            Padding(
                padding: EdgeInsets.symmetric(
                    horizontal: AppSpacing.lg, vertical: 4),
                child: SkeletonBox(height: 64)),
          ],
        ),
        error: (e, _) => EmptyStateView(
            icon: Icons.cloud_off_outlined,
            title: 'Failed to load',
            description: e.toString()),
        data: (rows) {
          if (rows.isEmpty) {
            return RefreshIndicator(
              onRefresh: _refresh,
              child: LayoutBuilder(
                builder: (context, constraints) => SingleChildScrollView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  child: SizedBox(
                    height: constraints.maxHeight,
                    child: const EmptyStateView(
                      icon: Icons.notifications_outlined,
                      title: 'No notifications',
                      description: 'You\u2019re all caught up.',
                    ),
                  ),
                ),
              ),
            );
          }
          final groups = _groupByBucket(rows);
          return RefreshIndicator(
            onRefresh: _refresh,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              children: [
                for (final entry in groups.entries) ...[
                  Padding(
                    padding: const EdgeInsets.fromLTRB(
                        AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 6),
                    child: Text(entry.key,
                        style: AppTextStyles.labelMd.copyWith(
                            color:
                                Theme.of(context).colorScheme.onSurfaceVariant,
                            fontWeight: FontWeight.w700)),
                  ),
                  for (var i = 0; i < entry.value.length; i++)
                    _NotificationTile(n: entry.value[i])
                        .animate()
                        .fadeIn(delay: (i * 30).ms),
                ],
                const SizedBox(height: AppSpacing.lg),
              ],
            ),
          );
        },
      ),
    );
  }

  Map<String, List<AppNotification>> _groupByBucket(
      List<AppNotification> rows) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final yesterday = today.subtract(const Duration(days: 1));
    final weekAgo = today.subtract(const Duration(days: 7));
    final out = <String, List<AppNotification>>{
      'Today': [],
      'Yesterday': [],
      'This week': [],
      'Earlier': [],
    };
    for (final n in rows) {
      final d = DateTime(n.createdAt.year, n.createdAt.month, n.createdAt.day);
      if (d == today) {
        out['Today']!.add(n);
      } else if (d == yesterday) {
        out['Yesterday']!.add(n);
      } else if (d.isAfter(weekAgo)) {
        out['This week']!.add(n);
      } else {
        out['Earlier']!.add(n);
      }
    }
    out.removeWhere((_, v) => v.isEmpty);
    return out;
  }
}

class _NotificationTile extends ConsumerWidget {
  const _NotificationTile({required this.n});
  final AppNotification n;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final color = _iconColor(n.category);
    return ListTile(
      // Tapping a notification takes you to what it is about.
      //
      // `AppNotification.deepLink` has always been parsed from the API and has
      // always been unused: the tile had no `onTap`, so an approval request
      // could be read but not acted on, and the rep had to find the right
      // screen themselves. Null link means nothing to open, so the tile stays
      // inert rather than navigating somewhere arbitrary.
      onTap: switch (n.deepLink) {
        final String link when link.trim().isNotEmpty => () async {
            final destination = sanitizeNotificationRoute(link);
            AppHaptics.select();
            try {
              await ref.read(permissionsProvider.notifier).refresh();
            } catch (_) {/* Keep the router's authorization check. */}
            try {
              await refreshNotificationDestination(ref, destination);
            } catch (_) {/* The destination renders its own retry state. */}
            if (context.mounted) context.push(destination);
            if (!n.read) {
              try {
                await ref.read(notificationsProvider.notifier).markRead(n.id);
              } catch (_) {
                if (context.mounted) {
                  showAppSnack(context,
                      'Could not mark this notification as read. Try again.',
                      error: true);
                }
              }
            }
          },
        _ => null,
      },
      leading: Container(
        width: 38,
        height: 38,
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.12),
          shape: BoxShape.circle,
        ),
        child: Icon(_iconFor(n.category), color: color, size: 20),
      ),
      title: Text(n.title,
          style: TextStyle(
              fontWeight: n.read ? FontWeight.w500 : FontWeight.w700)),
      subtitle: Text(n.body, maxLines: 2, overflow: TextOverflow.ellipsis),
      trailing: n.read
          ? null
          : Container(
              width: 8,
              height: 8,
              decoration: const BoxDecoration(
                  shape: BoxShape.circle, color: AppColors.brand500)),
    );
  }

  IconData _iconFor(String cat) => switch (cat) {
        'streak' => Icons.local_fire_department,
        'dcr' => Icons.description_outlined,
        'manager' => Icons.groups_outlined,
        'system' => Icons.settings,
        _ => Icons.notifications_outlined,
      };
  Color _iconColor(String cat) => switch (cat) {
        'streak' => AppColors.warning,
        'dcr' => AppColors.info,
        'manager' => AppColors.brand500,
        'system' => AppColors.textMutedLight,
        _ => AppColors.info,
      };
}
