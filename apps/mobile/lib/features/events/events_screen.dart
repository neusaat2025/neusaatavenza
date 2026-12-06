import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/events_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import '../../core/rbac/permissions.dart';
import 'event_detail_sheet.dart';
import 'event_form_sheet.dart';

final _inr = NumberFormat('#,##,###', 'en_IN');

class EventsScreen extends ConsumerStatefulWidget {
  const EventsScreen({super.key});

  @override
  ConsumerState<EventsScreen> createState() => _EventsScreenState();
}

class _EventsScreenState extends ConsumerState<EventsScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 2, vsync: this);

  /// Null means "All types" — web's default chip.
  EventType? _typeFilter;

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  /// `POST /events` is `requireRole(["manager","admin","super_admin"])`. The
  /// default matrix grants `mr` write on events, so a permission check here
  /// would show reps a button that always 403s.
  bool get _canManageEvent =>
      ref.watch(permissionsProvider).valueOrNull?.can('events', AccessLevel.write) ?? false;

  Future<void> _newEvent() async {
    // showAdaptiveSheet, not a hand-rolled showModalBottomSheet. The helper
    // adds the 92%-height constraint this call was missing, and switches to a
    // centred dialog at >=600px — without it a form sheet stretched edge to
    // edge across a tablet, which is what "not displayed properly" meant.
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => const EventFormSheet(),
    );
    if (saved == true) {
      ref.invalidate(eventsListProvider('upcoming'));
      ref.invalidate(eventsListProvider('past'));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      // The title bar comes from AppShell for module routes; only tabs here.
      body: Column(
        children: [
          TabBar(
            controller: _tabs,
            tabs: const [Tab(text: 'Upcoming'), Tab(text: 'Past')],
          ),
          _typeFilterBar(),
          Expanded(
            child: TabBarView(
              controller: _tabs,
              children: [
                _EventList(
                  scope: 'upcoming',
                  typeFilter: _typeFilter,
                  onClearFilter: () => setState(() => _typeFilter = null),
                  canManage: _canManageEvent,
                  onCreate: _newEvent,
                ),
                _EventList(
                  scope: 'past',
                  typeFilter: _typeFilter,
                  onClearFilter: () => setState(() => _typeFilter = null),
                  canManage: _canManageEvent,
                  onCreate: _newEvent,
                ),
              ],
            ),
          ),
        ],
      ),
      floatingActionButton: _canManageEvent
          ? FloatingActionButton.extended(
              onPressed: _newEvent,
              icon: const Icon(Icons.add),
              label: const Text('New event'),
            )
          : null,
    );
  }

  /// The type chips web puts above its grid. Mobile had no type filter at all.
  Widget _typeFilterBar() => SizedBox(
        height: 44,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
          children: [
            _chip('All types', _typeFilter == null,
                () => setState(() => _typeFilter = null)),
            for (final t in EventType.values)
              _chip(t.label, _typeFilter == t,
                  () => setState(() => _typeFilter = _typeFilter == t ? null : t)),
          ],
        ),
      );

  Widget _chip(String label, bool selected, VoidCallback onTap) => Padding(
        padding: const EdgeInsets.only(right: 6, top: 6, bottom: 6),
        child: ChoiceChip(
          label: Text(label),
          selected: selected,
          showCheckmark: false,
          selectedColor: AppColors.brand500,
          labelStyle: AppTextStyles.labelSm.copyWith(
            fontWeight: FontWeight.w600,
            color: selected ? Colors.white : null,
          ),
          onSelected: (_) => onTap(),
        ),
      );
}

class _EventList extends ConsumerWidget {
  const _EventList({
    required this.scope,
    required this.typeFilter,
    required this.onClearFilter,
    required this.canManage,
    required this.onCreate,
  });

  final String scope;
  final EventType? typeFilter;
  final VoidCallback onClearFilter;
  final bool canManage;
  final VoidCallback onCreate;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final events = ref.watch(eventsListProvider(scope));

    return PrRefreshIndicator(
      onRefresh: () async => ref.invalidate(eventsListProvider(scope)),
      child: events.when(
        loading: () => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [
            SkeletonCard(height: 130),
            SizedBox(height: AppSpacing.sm),
            SkeletonCard(height: 130),
          ],
        ),
        error: (e, _) => ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: [
            EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: "Couldn't load events",
              description: 'Pull down to try again.',
              action: OutlinedButton(
                onPressed: () => ref.invalidate(eventsListProvider(scope)),
                child: const Text('Retry'),
              ),
            ),
          ],
        ),
        data: (all) {
          // Web filters the loaded scope client-side; `/events` takes no type
          // parameter, so this matches it exactly.
          final items = typeFilter == null
              ? all
              : all.where((e) => e.type == typeFilter).toList();

          if (items.isEmpty) {
            return ListView(
              padding: const EdgeInsets.all(AppSpacing.lg),
              children: [
                EmptyStateView(
                  icon: Icons.event_outlined,
                  title: 'No ${typeFilter == null ? '' : '${typeFilter!.label} '}'
                      '$scope events',
                  description: canManage
                      ? 'Create an event, then invite doctors from its detail panel.'
                      : 'Events will appear here when scheduled by your manager.',
                  action: typeFilter != null
                      ? OutlinedButton(
                          onPressed: onClearFilter,
                          child: const Text('Show all types'))
                      : canManage
                          ? FilledButton.icon(
                              onPressed: onCreate,
                              icon: const Icon(Icons.add, size: 18),
                              label: const Text('New event'))
                          : null,
                ),
              ],
            );
          }

          return ListView.separated(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 96),
            itemCount: items.length + 1,
            separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
            itemBuilder: (context, i) {
              if (i == 0) {
                return Padding(
                  padding: const EdgeInsets.only(bottom: 2),
                  child: Text(
                    '${items.length} event${items.length == 1 ? '' : 's'}',
                    style: AppTextStyles.labelSm
                        .copyWith(color: scheme.onSurfaceVariant),
                  ),
                );
              }
              final e = items[i - 1];
              return EventCard(
                event: e,
                onTap: () => showModalBottomSheet<void>(
                  context: context,
                  useRootNavigator: true,
                  isScrollControlled: true,
                  useSafeArea: true,
                  builder: (_) => EventDetailSheet(eventId: e.id),
                ),
              ).animate(delay: ((i - 1).clamp(0, 12) * 35).ms).fadeIn(duration: 220.ms);
            },
          );
        },
      ),
    );
  }
}

class EventCard extends StatelessWidget {
  const EventCard({required this.event, required this.onTap, super.key});

  final CmeEvent event;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      accentColor: AppColors.sales500,
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              PrBadge(event.type.label, tone: PrBadgeTone.sales),
              const Spacer(),
              Text(
                DateFormat('EEE, d MMM · h:mm a').format(event.startsAt),
                style:
                    AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(event.title,
              style: AppTextStyles.headingSm, maxLines: 2, overflow: TextOverflow.ellipsis),
          if (event.venue != null) ...[
            const SizedBox(height: 3),
            Row(
              children: [
                Icon(Icons.place_outlined, size: 13, color: scheme.onSurfaceVariant),
                const SizedBox(width: 4),
                Expanded(
                  child: Text(event.venue!,
                      style: AppTextStyles.bodySm
                          .copyWith(color: scheme.onSurfaceVariant),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis),
                ),
              ],
            ),
          ],
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              Icon(Icons.people_outline, size: 14, color: scheme.onSurfaceVariant),
              const SizedBox(width: 4),
              Text('${event.attended}/${event.registrations} attended',
                  style: AppTextStyles.labelMd
                      .copyWith(color: scheme.onSurfaceVariant)),
              if (event.budget != null) ...[
                const SizedBox(width: AppSpacing.md),
                Icon(Icons.currency_rupee, size: 14, color: scheme.onSurfaceVariant),
                Text(_inr.format(event.budget!.round()),
                    style: AppTextStyles.labelMd
                        .copyWith(color: scheme.onSurfaceVariant)),
              ],
            ],
          ),
          if (event.registrations > 0) ...[
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Expanded(
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(4),
                    child: LinearProgressIndicator(
                      value: event.attendedFraction,
                      minHeight: 4,
                      backgroundColor: Theme.of(context).dividerColor,
                      color: attendanceColor(event.pct),
                    ),
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Text('${event.pct}%',
                    style: AppTextStyles.labelSm
                        .copyWith(color: scheme.onSurfaceVariant)),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
