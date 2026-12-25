import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/detailing_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../detailing/detailing_screen.dart' show kDetailingReactions;
import '../detailing/detailing_viewer_screen.dart';

class VisitDetailingDraft {
  VisitDetailingDraft({required this.asset, required this.planned});
  final DetailingAsset asset;
  final bool planned;
  String? status;
  String? skipReason;
  String? reaction;
  int secondsViewed = 0;
  int? slidesViewed;
  DateTime? occurredAt;

  bool get resolved => status == 'presented' || status == 'skipped';
  Map<String, dynamic> toJson() => {
    'assetId': asset.id, 'status': status,
    'occurredAt': (occurredAt ?? DateTime.now()).toUtc().toIso8601String(),
    'secondsViewed': secondsViewed,
    if (slidesViewed != null) 'slidesViewed': slidesViewed,
    if (reaction != null) 'reaction': reaction,
    if (skipReason != null) 'skipReason': skipReason,
  };
  Map<String, dynamic> toStoredJson() => {
    'asset': {'id': asset.id, 'title': asset.title, 'type': asset.type, 'version': asset.version,
      'sessionCount': asset.sessionCount, 'productId': asset.productId,
      'productName': asset.productName, 'principalName': asset.principalName},
    'planned': planned, 'status': status, 'skipReason': skipReason, 'reaction': reaction,
    'secondsViewed': secondsViewed, 'slidesViewed': slidesViewed,
    'occurredAt': occurredAt?.toUtc().toIso8601String(),
  };

  factory VisitDetailingDraft.fromStoredJson(Map<String, dynamic> j) {
    final item = VisitDetailingDraft(asset: DetailingAsset.fromJson(
      Map<String, dynamic>.from(j['asset'] as Map)), planned: j['planned'] == true);
    item.status = j['status']?.toString(); item.skipReason = j['skipReason']?.toString();
    item.reaction = j['reaction']?.toString(); item.secondsViewed = (j['secondsViewed'] as num?)?.toInt() ?? 0;
    item.slidesViewed = (j['slidesViewed'] as num?)?.toInt();
    item.occurredAt = DateTime.tryParse((j['occurredAt'] ?? '').toString())?.toLocal();
    return item;
  }
}

class VisitDetailingStep extends ConsumerStatefulWidget {
  const VisitDetailingStep({required this.targetType, required this.targetId,
    required this.date, required this.items, required this.onChanged, super.key});
  final String targetType;
  final String targetId;
  final DateTime date;
  final List<VisitDetailingDraft> items;
  final VoidCallback onChanged;

  @override
  ConsumerState<VisitDetailingStep> createState() => _VisitDetailingStepState();
}

class _VisitDetailingStepState extends ConsumerState<VisitDetailingStep> {
  bool _seeded = false;

  Future<void> _present(VisitDetailingDraft item) async {
    final result = await Navigator.of(context).push<DetailingViewerResult>(MaterialPageRoute(
      fullscreenDialog: true, builder: (_) => DetailingViewerScreen(asset: item.asset)));
    if (result == null || !mounted) return;
    final reaction = await showDialog<String>(context: context, builder: (context) => SimpleDialog(
      title: const Text('Client reaction (optional)'),
      children: [
        for (final value in kDetailingReactions)
          SimpleDialogOption(onPressed: () => Navigator.pop(context, value), child: Text(value)),
        SimpleDialogOption(onPressed: () => Navigator.pop(context, ''), child: const Text('No reaction')),
      ],
    ));
    setState(() {
      item.status = 'presented'; item.skipReason = null; item.secondsViewed = result.seconds;
      item.slidesViewed = result.slidesViewed; item.reaction = reaction?.isEmpty == true ? null : reaction;
      item.occurredAt = DateTime.now();
    });
    widget.onChanged();
  }

  Future<void> _skip(VisitDetailingDraft item) async {
    final controller = TextEditingController();
    final reason = await showDialog<String>(context: context, builder: (context) => AlertDialog(
      title: const Text('Why was this material skipped?'),
      content: TextField(controller: controller, autofocus: true, maxLength: 240, minLines: 2, maxLines: 4,
        decoration: const InputDecoration(hintText: 'Example: Client had limited time')),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: () {
          final value = controller.text.trim();
          if (value.length >= 3) Navigator.pop(context, value);
        }, child: const Text('Save reason')),
      ],
    ));
    controller.dispose();
    if (reason == null || !mounted) return;
    setState(() { item.status = 'skipped'; item.skipReason = reason; item.occurredAt = DateTime.now(); });
    widget.onChanged();
  }

  Future<void> _addMaterial() async {
    final picked = await showModalBottomSheet<DetailingAsset>(context: context, useRootNavigator: true, useSafeArea: true,
      isScrollControlled: true, builder: (_) => const _MaterialPicker());
    if (picked == null || !mounted || widget.items.any((item) => item.asset.id == picked.id)) return;
    setState(() => widget.items.add(VisitDetailingDraft(asset: picked, planned: false)));
    widget.onChanged();
  }

  @override
  Widget build(BuildContext context) {
    final query = (date: widget.date, targetType: widget.targetType, targetId: widget.targetId);
    final planned = ref.watch(plannedDetailingsProvider(query));
    if (!_seeded && planned.hasValue) {
      _seeded = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        setState(() {
          for (final row in planned.value ?? const []) {
            if (widget.items.any((item) => item.asset.id == row.assetId)) continue;
            final draft = VisitDetailingDraft(asset: row.asAsset(), planned: true);
            widget.items.add(draft);
            if (row.isActive) {
              unawaited(ref.read(detailingAssetBytesProvider(
                (id: row.assetId, version: row.assetVersion)).future).catchError((_) => Uint8List(0)));
            }
          }
        });
        widget.onChanged();
      });
    }
    return ListView(padding: const EdgeInsets.all(AppSpacing.lg), children: [
      const Text('E-detailing', style: AppTextStyles.headingLg),
      const SizedBox(height: AppSpacing.xs),
      Text('Present each planned material, or skip it with a reason. You can also add an unplanned material.',
        style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
      const SizedBox(height: AppSpacing.md),
      if (planned.isLoading) const LinearProgressIndicator(),
      if (planned.hasError) const Text('Planned materials could not be refreshed. Cached materials remain available.'),
      if (widget.items.isEmpty && !planned.isLoading)
        const Padding(padding: EdgeInsets.symmetric(vertical: AppSpacing.xl),
          child: Center(child: Text('No materials planned. Add one if needed.'))),
      for (final item in widget.items) _MaterialCard(item: item,
        onPresent: () => _present(item), onSkip: item.planned ? () => _skip(item) : null,
        onRemove: item.planned ? null : () { setState(() => widget.items.remove(item)); widget.onChanged(); }),
      const SizedBox(height: AppSpacing.sm),
      OutlinedButton.icon(onPressed: _addMaterial, icon: const Icon(Icons.add_rounded), label: const Text('Add material')),
    ]);
  }
}

class _MaterialCard extends ConsumerWidget {
  const _MaterialCard({required this.item, required this.onPresent, this.onSkip, this.onRemove});
  final VisitDetailingDraft item;
  final VoidCallback onPresent;
  final VoidCallback? onSkip;
  final VoidCallback? onRemove;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cache = ref.watch(detailingAssetBytesProvider((id: item.asset.id, version: item.asset.version)));
    final readiness = cache.isLoading ? 'Downloading' : cache.hasValue ? 'Ready offline' : 'Online required';
    return Card(margin: const EdgeInsets.only(bottom: AppSpacing.sm), child: Padding(
      padding: const EdgeInsets.all(AppSpacing.md), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [Expanded(child: Text(item.asset.title, style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w700))),
          if (item.planned) const Chip(label: Text('Planned')) else IconButton(onPressed: onRemove, icon: const Icon(Icons.close_rounded))]),
        Text([item.asset.productName, readiness].whereType<String>().join(' · '), style: AppTextStyles.labelSm),
        if (item.status != null) Padding(padding: const EdgeInsets.only(top: AppSpacing.xs),
          child: Text(item.status == 'presented' ? 'Presented · ${item.secondsViewed}s'
            : 'Skipped · ${item.skipReason}', style: AppTextStyles.labelMd.copyWith(color: AppColors.medicalGreen))),
        const SizedBox(height: AppSpacing.sm),
        Row(children: [Expanded(child: FilledButton.tonalIcon(onPressed: onPresent,
          icon: const Icon(Icons.play_arrow_rounded), label: Text(item.status == 'presented' ? 'Present again' : 'Present'))),
          if (onSkip != null) ...[const SizedBox(width: AppSpacing.sm), Expanded(child: OutlinedButton(onPressed: onSkip, child: const Text('Skip')))]]),
      ]),
    ));
  }
}

class _MaterialPicker extends ConsumerStatefulWidget {
  const _MaterialPicker();
  @override
  ConsumerState<_MaterialPicker> createState() => _MaterialPickerState();
}

class _MaterialPickerState extends ConsumerState<_MaterialPicker> {
  String _query = '';
  @override
  Widget build(BuildContext context) {
    final assets = ref.watch(detailingAssetsProvider((q: _query, productId: '', principalId: '', type: null,
      unusedOnly: false, sort: 'title', page: 1)));
    return Padding(padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
      AppSpacing.lg + sheetBottomInset(context)), child: SizedBox(height: MediaQuery.sizeOf(context).height * .72,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const Text('Add e-detailing material', style: AppTextStyles.headingLg),
        const SizedBox(height: AppSpacing.md),
        TextField(onChanged: (value) => setState(() => _query = value.trim()),
          decoration: const InputDecoration(prefixIcon: Icon(Icons.search_rounded), hintText: 'Search materials')),
        const SizedBox(height: AppSpacing.sm),
        Expanded(child: assets.when(loading: () => const Center(child: CircularProgressIndicator()),
          error: (_, __) => const Center(child: Text('Could not load materials.')),
          data: (page) => ListView(children: [for (final asset in page.items) ListTile(
            leading: const Icon(Icons.slideshow_outlined), title: Text(asset.title),
            subtitle: Text([asset.productName, asset.principalName].whereType<String>().join(' · ')),
            onTap: () => Navigator.pop(context, asset))]))),
      ])));
  }
}
