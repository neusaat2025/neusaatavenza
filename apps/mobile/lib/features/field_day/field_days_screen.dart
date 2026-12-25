import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/field_day_api.dart';
import '../../core/api/territories_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/format/ist_time.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';
import '../notifications/notifications_screen.dart';

class FieldDaysScreen extends ConsumerStatefulWidget {
  const FieldDaysScreen({this.initialSessionId, this.initialAlertId, super.key});
  final String? initialSessionId;
  final String? initialAlertId;

  @override
  ConsumerState<FieldDaysScreen> createState() => _FieldDaysScreenState();
}

class _FieldDaysScreenState extends ConsumerState<FieldDaysScreen> {
  String? _territoryId;
  bool _openedInitial = false;
  String? _actionError;

  Future<void> _refresh() async {
    ref.invalidate(managerFieldDaysProvider(_territoryId));
    ref.invalidate(managerFieldDayAlertsProvider(_territoryId));
    await Future.wait([
      ref.read(managerFieldDaysProvider(_territoryId).future),
      ref.read(managerFieldDayAlertsProvider(_territoryId).future),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final days = ref.watch(managerFieldDaysProvider(_territoryId));
    final alerts = ref.watch(managerFieldDayAlertsProvider(_territoryId));
    final territories = ref.watch(operationalTerritoriesProvider).valueOrNull ?? const <OperationalTerritory>[];

    final initialSession = widget.initialSessionId;
    if (!_openedInitial && initialSession != null) {
      _openedInitial = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _openDay(initialSession, alertId: widget.initialAlertId);
      });
    }

    return Scaffold(
      // Inside AppShell, which already resizes for the keyboard.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(title: const Text('Field Days')),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: CustomScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          slivers: [
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
              sliver: SliverToBoxAdapter(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                _Kpis(days: days.valueOrNull ?? const [], alerts: alerts.valueOrNull ?? const []),
                if (_actionError != null) ...[
                  const SizedBox(height: AppSpacing.sm),
                  MaterialBanner(
                    content: Text(_actionError!),
                    actions: [TextButton(onPressed: () => setState(() => _actionError = null), child: const Text('Dismiss'))],
                  ),
                ],
                if (territories.isNotEmpty) ...[
                  const SizedBox(height: AppSpacing.md),
                  DropdownButtonFormField<String?>(
                    key: ValueKey(_territoryId),
                    initialValue: _territoryId,
                    decoration: const InputDecoration(labelText: 'Operational Headquarter'),
                    items: [
                      const DropdownMenuItem(value: null, child: Text('All Headquarters')),
                      ...territories.map((t) => DropdownMenuItem(value: t.id, child: Text(t.name))),
                    ],
                    onChanged: (value) => setState(() => _territoryId = value),
                  ),
                ],
                const SizedBox(height: AppSpacing.lg),
                const Text('Needs a decision', style: AppTextStyles.headingSm),
                const SizedBox(height: AppSpacing.sm),
                _alerts(alerts),
                const SizedBox(height: AppSpacing.xl),
                const Text('Open today', style: AppTextStyles.headingSm),
                const SizedBox(height: AppSpacing.sm),
                _days(days),
                const SizedBox(height: AppSpacing.xxl),
              ])),
            ),
          ],
        ),
      ),
    );
  }

  Widget _alerts(AsyncValue<List<FieldDayAlertModel>> value) => value.when(
    loading: () => const Column(children: [SkeletonCard(height: 112), SizedBox(height: 8), SkeletonCard(height: 112)]),
    error: (error, _) => _InlineError(message: '$error', onRetry: _refresh),
    data: (items) => items.isEmpty
        ? const _CompactEmpty(icon: Icons.verified_outlined, text: 'No open Field Day alerts.')
        : Column(children: [for (final alert in items) Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: _AlertCard(alert: alert, highlighted: alert.id == widget.initialAlertId,
              onOpen: () => _openDay(alert.sessionId, alertId: alert.id),
              onAcknowledge: () => _acknowledge(alert), onResolve: () => _resolve(alert)),
          )]),
  );

  Widget _days(AsyncValue<List<ManagerFieldDayModel>> value) => value.when(
    loading: () => const Column(children: [SkeletonCard(height: 104), SizedBox(height: 8), SkeletonCard(height: 104)]),
    error: (error, _) => _InlineError(message: '$error', onRetry: _refresh),
    data: (items) => items.isEmpty
        ? const _CompactEmpty(icon: Icons.location_off_outlined, text: 'No open Field Days in this Headquarter.')
        : Column(children: [for (final day in items) Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm), child: PrCard(onTap: () => _openDay(day.id), child: Column(
              crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [Expanded(child: Text(day.name, style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w700))),
                  PrBadge(day.status == 'active' ? 'Tracking now' : 'On break', tone: day.status == 'active' ? PrBadgeTone.success : PrBadgeTone.info)]),
                const SizedBox(height: 4),
                Text('${day.territoryName ?? 'No Headquarter'} · ${formatIst(day.startedAt)}', style: AppTextStyles.labelSm),
                const SizedBox(height: 6),
                Text('${day.completedStops}/${day.stops.length} stops · ${day.distanceKm.toStringAsFixed(1)} km · ${day.alertCount} alerts', style: AppTextStyles.labelSm),
              ],
            )),
          )]),
  );

  Future<void> _acknowledge(FieldDayAlertModel alert) async {
    try {
      await ref.read(fieldDayApiProvider).acknowledgeAlert(alert.id);
      ref.invalidate(notificationsProvider);
      await _refresh();
    } catch (error) {
      if (mounted) setState(() => _actionError = 'Could not acknowledge this alert. $error');
    }
  }

  Future<void> _resolve(FieldDayAlertModel alert) async {
    final controller = TextEditingController();
    final reason = await showModalBottomSheet<String>(context: context, useRootNavigator: true, isScrollControlled: true, builder: (context) => Padding(
      padding: EdgeInsets.fromLTRB(20, 20, 20, MediaQuery.viewInsetsOf(context).bottom + 20),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('Resolve alert', style: Theme.of(context).textTheme.titleLarge), const SizedBox(height: 12),
        TextField(controller: controller, autofocus: true, minLines: 3, maxLines: 5, decoration: const InputDecoration(labelText: 'Audit comment *')),
        const SizedBox(height: 12), FilledButton(onPressed: () {
          final value = controller.text.trim(); if (value.length >= 3) Navigator.pop(context, value);
        }, child: const Text('Resolve')),
      ]),
    ));
    controller.dispose();
    if (reason == null || !mounted) return;
    try {
      await ref.read(fieldDayApiProvider).resolveAlert(alert.id, reason);
      ref.invalidate(notificationsProvider);
      await _refresh();
    } catch (error) {
      if (mounted) setState(() => _actionError = 'Could not resolve this alert. $error');
    }
  }

  void _openDay(String sessionId, {String? alertId}) {
    ref.invalidate(managerFieldDayDetailProvider(sessionId));
    showModalBottomSheet<void>(context: context, useRootNavigator: true, isScrollControlled: true, useSafeArea: true,
      builder: (_) => _FieldDayDetail(sessionId: sessionId, alertId: alertId));
  }
}

class _Kpis extends StatelessWidget {
  const _Kpis({required this.days, required this.alerts});
  final List<ManagerFieldDayModel> days;
  final List<FieldDayAlertModel> alerts;
  @override Widget build(BuildContext context) => Row(children: [
    _kpi('Tracking', days.where((d) => d.status == 'active').length, AppColors.success),
    _kpi('On break', days.where((d) => d.status == 'paused').length, AppColors.brand500),
    _kpi('Alerts', alerts.length, alerts.isEmpty ? AppColors.textMutedLight : AppColors.danger),
  ]);
  Widget _kpi(String label, int value, Color color) => Expanded(child: Card(child: Padding(padding: const EdgeInsets.all(10), child: Column(children: [Text('$value', style: TextStyle(color: color, fontWeight: FontWeight.w800, fontSize: 20)), Text(label)]))));
}

class _AlertCard extends StatelessWidget {
  const _AlertCard({required this.alert, required this.highlighted, required this.onOpen, required this.onAcknowledge, required this.onResolve});
  final FieldDayAlertModel alert; final bool highlighted; final VoidCallback onOpen; final VoidCallback onAcknowledge; final VoidCallback onResolve;
  @override Widget build(BuildContext context) => PrCard(accentColor: highlighted ? AppColors.danger : null, child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
    Row(children: [PrBadge(alert.severity.toUpperCase(), tone: alert.severity == 'high' || alert.severity == 'critical' ? PrBadgeTone.danger : PrBadgeTone.warning), const SizedBox(width: 8), Expanded(child: Text(alert.title, style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w700)))]),
    const SizedBox(height: 5), Text(alert.body), const SizedBox(height: 5),
    Text('${alert.repName} · ${alert.territoryName ?? 'No Headquarter'} · ${formatIst(alert.createdAt)}', style: AppTextStyles.labelSm),
    if (alert.evidence.isNotEmpty) ...[const SizedBox(height: 6), Text(_evidenceText(alert.evidence), style: AppTextStyles.labelSm)],
    const SizedBox(height: 8), Wrap(spacing: 8, children: [if (alert.status == 'open') OutlinedButton(onPressed: onAcknowledge, child: const Text('Acknowledge')), OutlinedButton(onPressed: onResolve, child: const Text('Resolve')), TextButton(onPressed: onOpen, child: const Text('View Field Day'))]),
  ]));
  static String _evidenceText(Map<String, dynamic> e) {
    final parts = <String>[];
    if (e['stopName'] != null) parts.add('Stop: ${e['stopName']}');
    if (e['measuredDistanceMeters'] is num) parts.add('Distance: ${(e['measuredDistanceMeters'] as num).round()} m');
    if (e['effectiveDistanceMeters'] is num) parts.add('Effective: ${(e['effectiveDistanceMeters'] as num).round()} m');
    if (e['radiusMeters'] is num) parts.add('Radius: ${(e['radiusMeters'] as num).round()} m');
    if (e['accuracyMeters'] is num) parts.add('Accuracy: ±${(e['accuracyMeters'] as num).round()} m');
    if (e['deviationReason'] != null) parts.add('Reason: ${e['deviationReason']}');
    if (e['photoVerificationId'] != null) parts.add('Photo available');
    return parts.join(' · ');
  }
}

class _FieldDayDetail extends ConsumerWidget {
  const _FieldDayDetail({required this.sessionId, this.alertId});
  final String sessionId; final String? alertId;
  @override Widget build(BuildContext context, WidgetRef ref) {
    final detail = ref.watch(managerFieldDayDetailProvider(sessionId));
    return DraggableScrollableSheet(expand: false, initialChildSize: .86, minChildSize: .55, maxChildSize: .96, builder: (_, controller) => detail.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (error, _) => _InlineError(message: '$error', onRetry: () => ref.invalidate(managerFieldDayDetailProvider(sessionId))),
      data: (session) {
        final mr = session['mr'] is Map ? session['mr'] as Map : const {};
        final stops = (session['stops'] as List?) ?? const [];
        final alerts = (session['alerts'] as List?) ?? const [];
        final completedStops = stops.whereType<Map>().where((stop) => stop['status'] == 'completed').length;
        return ListView(controller: controller, padding: const EdgeInsets.all(AppSpacing.lg), children: [
          Text(mr['name']?.toString() ?? 'Field Day', style: Theme.of(context).textTheme.headlineSmall),
          const SizedBox(height: 6), Text(session['status'] == 'active' ? 'Field day active' : session['status'] == 'paused' ? 'On break' : '${session['status']}'),
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: [
            PrBadge('${session['trackingHealth'] ?? 'unknown'} tracking', tone: session['trackingHealth'] == 'healthy' ? PrBadgeTone.success : PrBadgeTone.warning),
            PrBadge('$completedStops/${stops.length} stops', tone: PrBadgeTone.info),
            PrBadge('${((session['distanceKm'] as num?)?.toDouble() ?? 0).toStringAsFixed(1)} km', tone: PrBadgeTone.neutral),
          ]),
          if (session['startedAt'] != null) ...[const SizedBox(height: 8), Text('Started ${formatIst(DateTime.parse(session['startedAt'].toString()))}', style: AppTextStyles.labelSm)],
          if (session['lastEvidenceAt'] != null) Text('Last evidence ${formatIst(DateTime.parse(session['lastEvidenceAt'].toString()))}', style: AppTextStyles.labelSm),
          const SizedBox(height: 16), const Text('Stops', style: AppTextStyles.headingSm),
          for (final raw in stops.whereType<Map>()) ListTile(contentPadding: EdgeInsets.zero, leading: const Icon(Icons.place_outlined), title: Text(raw['name']?.toString() ?? 'Stop'), subtitle: Text(raw['status']?.toString().replaceAll('_', ' ') ?? 'planned')),
          const SizedBox(height: 12), const Text('Alert history', style: AppTextStyles.headingSm),
          for (final raw in alerts.whereType<Map>())
            Container(
              margin: const EdgeInsets.only(top: 8),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                border: Border.all(color: raw['id']?.toString() == alertId ? AppColors.danger : Theme.of(context).dividerColor),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(raw['title']?.toString() ?? 'Alert', style: const TextStyle(fontWeight: FontWeight.w700)),
                Text(raw['body']?.toString() ?? ''),
                if (raw['createdAt'] != null) Text(formatIst(DateTime.parse(raw['createdAt'].toString())), style: AppTextStyles.labelSm),
                if (raw['evidence'] is Map && (raw['evidence'] as Map).isNotEmpty)
                  Text(_AlertCard._evidenceText(Map<String, dynamic>.from(raw['evidence'] as Map)), style: AppTextStyles.labelSm),
                if (raw['id']?.toString() == alertId && raw['status']?.toString() != 'resolved')
                  Wrap(spacing: 8, children: [
                    if (raw['status']?.toString() == 'open')
                      OutlinedButton(onPressed: () => _acknowledge(ref, raw['id'].toString()), child: const Text('Acknowledge')),
                    OutlinedButton(onPressed: () => _resolve(context, ref, raw['id'].toString()), child: const Text('Resolve')),
                  ]),
              ]),
            ),
        ]);
      },
    ));
  }

  Future<void> _acknowledge(WidgetRef ref, String id) async {
    await ref.read(fieldDayApiProvider).acknowledgeAlert(id);
    ref.invalidate(managerFieldDayDetailProvider(sessionId));
    ref.invalidate(managerFieldDaysProvider(null));
    ref.invalidate(managerFieldDayAlertsProvider(null));
    ref.invalidate(notificationsProvider);
  }

  Future<void> _resolve(BuildContext context, WidgetRef ref, String id) async {
    final controller = TextEditingController();
    // A stray tap outside must not throw away a typed audit comment.
    final reason = await showDialog<String>(context: context, barrierDismissible: false, builder: (dialogContext) => AlertDialog(
      title: const Text('Resolve alert'),
      content: TextField(controller: controller, autofocus: true, minLines: 3, maxLines: 5, decoration: const InputDecoration(labelText: 'Audit comment *')),
      actions: [TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')), FilledButton(onPressed: () {
        final value = controller.text.trim(); if (value.length >= 3) Navigator.pop(dialogContext, value);
      }, child: const Text('Resolve'))],
    ));
    controller.dispose();
    if (reason == null) return;
    await ref.read(fieldDayApiProvider).resolveAlert(id, reason);
    ref.invalidate(managerFieldDayDetailProvider(sessionId));
    ref.invalidate(managerFieldDaysProvider(null));
    ref.invalidate(managerFieldDayAlertsProvider(null));
    ref.invalidate(notificationsProvider);
  }
}

class _InlineError extends StatelessWidget { const _InlineError({required this.message, required this.onRetry}); final String message; final VoidCallback onRetry; @override Widget build(BuildContext context) => Column(children: [Text(message), TextButton(onPressed: onRetry, child: const Text('Retry'))]); }
class _CompactEmpty extends StatelessWidget { const _CompactEmpty({required this.icon, required this.text}); final IconData icon; final String text; @override Widget build(BuildContext context) => Padding(padding: const EdgeInsets.symmetric(vertical: 18), child: Row(children: [Icon(icon), const SizedBox(width: 8), Expanded(child: Text(text))])); }
