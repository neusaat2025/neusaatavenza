import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/detailing_api.dart';
import '../../core/api/visits_api.dart'
    show VisitTarget, VisitTargetQuery, VisitTargetType, VisitTargetTypeX, visitTargetsProvider;
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import 'detailing_screen.dart' show kDetailingReactions, detailingReactionColor;
import 'detailing_viewer_screen.dart';

/// Runs one detailing session: pick the doctor, present full-screen, capture
/// the reaction, record it.
///
/// The old flow started a timer in this sheet and then tried to hand the asset
/// to an external app — which never opened anything, because the asset URL it
/// looked for does not exist. The timer now runs inside the viewer, so the
/// recorded duration is the time the doctor actually spent looking at the
/// content rather than the time the sheet was open.
class PresentSheet extends ConsumerStatefulWidget {
  const PresentSheet({required this.asset, super.key});
  final DetailingAsset asset;

  @override
  ConsumerState<PresentSheet> createState() => _PresentSheetState();
}

class _PresentSheetState extends ConsumerState<PresentSheet> {
  String _search = '';
  VisitTarget? _doctor;
  /// Which client table the picker is searching.
  VisitTargetType _targetType = VisitTargetType.doctor;
  String? _reaction;
  bool _saving = false;
  String? _saveError;

  /// Set once the viewer has been through a session.
  DetailingViewerResult? _result;
  List<DetailingSession> _previous = const [];

  Future<void> _selectDoctor(VisitTarget d) async {
    setState(() {
      _doctor = d;
      _search = '';
    });
    try {
      final sessions =
          await ref.read(detailingApiProvider).listSessions(
            targetType: d.type.wire,
            targetId: d.id,
            limit: 3,
          );
      if (mounted) setState(() => _previous = sessions.items);
    } catch (_) {
      // History is context, not a blocker.
    }
  }

  Future<void> _present() async {
    final result = await Navigator.of(context).push<DetailingViewerResult>(
      MaterialPageRoute(
        fullscreenDialog: true,
        builder: (_) => DetailingViewerScreen(asset: widget.asset),
      ),
    );
    if (result != null && mounted) setState(() => _result = result);
  }

  Future<void> _save() async {
    final doctor = _doctor;
    final result = _result;
    if (doctor == null || result == null) return;

    setState(() {
      _saving = true;
      _saveError = null;
    });
    try {
      await ref.read(detailingApiProvider).recordSession(
            assetId: widget.asset.id,
            targetType: doctor.type.wire,
            targetId: doctor.id,
            secondsViewed: result.seconds,
            slidesViewed: result.slidesViewed,
            reaction: _reaction,
          );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) {
        final data = e is DioException && e.response?.data is Map
            ? e.response!.data as Map
            : null;
        setState(() {
          _saveError = data?['message']?.toString() ??
              data?['error']?.toString() ??
              'Could not record this session. Check your connection and retry.';
        });
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(detailingTypeIconFor(widget.asset.type),
                    size: 20, color: AppColors.brand500),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(widget.asset.title,
                          style: AppTextStyles.headingSm,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis),
                      Text(
                        [widget.asset.productName, 'v${widget.asset.version}']
                            .whereType<String>()
                            .join(' · '),
                        style: AppTextStyles.labelSm
                            .copyWith(color: scheme.onSurfaceVariant),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            Flexible(
              child: SingleChildScrollView(
                child: _doctor == null ? _doctorPicker(scheme) : _sessionBody(scheme),
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
            if (_saveError != null) ...[
              Container(
                padding: const EdgeInsets.all(AppSpacing.md),
                decoration: BoxDecoration(
                  color: scheme.errorContainer,
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: Row(
                  children: [
                    Icon(Icons.error_outline, color: scheme.onErrorContainer),
                    const SizedBox(width: AppSpacing.sm),
                    Expanded(
                      child: Text(_saveError!,
                          style: TextStyle(color: scheme.onErrorContainer)),
                    ),
                    TextButton(
                      onPressed: _saving ? null : _save,
                      child: const Text('Retry'),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: AppSpacing.sm),
            ],
            _footer(),
          ],
        ),
      ),
    );
  }

  Widget _doctorPicker(ColorScheme scheme) {
    // Any of the four client types. Detailing was doctor-only because
    // `DetailingSession.doctorId` was a required column, not because a chemist
    // cannot be detailed — the column is nullable now and typed.
    final async = ref.watch(visitTargetsProvider(VisitTargetQuery(_targetType, _search)));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('Who are you detailing to?',
            style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
        const SizedBox(height: AppSpacing.sm),
        // Without this the picker could only ever show doctors, which is the
        // limitation the schema change was made to remove.
        SizedBox(
          height: 36,
          child: ListView(
            scrollDirection: Axis.horizontal,
            children: [
              for (final t in VisitTargetType.values) ...[
                ChoiceChip(
                  label: Text(t.label),
                  selected: _targetType == t,
                  visualDensity: VisualDensity.compact,
                  onSelected: (_) => setState(() {
                    _targetType = t;
                    // The search text belongs to the old table's results.
                    _search = '';
                  }),
                ),
                const SizedBox(width: AppSpacing.sm),
              ],
            ],
          ),
        ),
        const SizedBox(height: AppSpacing.sm),
        TextField(
          decoration: InputDecoration(
            hintText: 'Search ${_targetType.label.toLowerCase()}s…',
            prefixIcon: const Icon(Icons.search),
          ),
          onChanged: (v) => setState(() => _search = v),
        ),
        const SizedBox(height: AppSpacing.sm),
        ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 280),
          child: async.when(
            loading: () => const Center(
              child: Padding(
                padding: EdgeInsets.all(AppSpacing.lg),
                child: SizedBox(
                    width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
              ),
            ),
            error: (e, _) => Padding(
              padding: const EdgeInsets.all(AppSpacing.md),
              child: Text('Could not load ${_targetType.label.toLowerCase()}s',
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
            ),
            data: (doctors) => doctors.isEmpty
                ? Padding(
                    padding: const EdgeInsets.all(AppSpacing.lg),
                    child: Text('No ${_targetType.label.toLowerCase()}s match',
                        textAlign: TextAlign.center,
                        style:
                            AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
                  )
                : ListView.builder(
                    shrinkWrap: true,
                    itemCount: doctors.length,
                    itemBuilder: (context, i) {
                      final d = doctors[i];
                      return ListTile(
                        dense: true,
                        title: Text(d.name, style: AppTextStyles.bodySm),
                        subtitle: Text(
                          [d.type.label, d.subtitle].whereType<String>().join(' · '),
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant),
                        ),
                        onTap: () => _selectDoctor(d),
                      );
                    },
                  ),
          ),
        ),
      ],
    );
  }

  Widget _sessionBody(ColorScheme scheme) {
    final result = _result;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.person_outline),
          title: Text(_doctor!.name, style: AppTextStyles.bodyMd),
          subtitle: Text(
            [_doctor!.type.label, _doctor!.subtitle].whereType<String>().join(' · '),
            style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
          ),
          trailing: TextButton(
            onPressed: _saving
                ? null
                : () => setState(() {
                      _doctor = null;
                      _previous = const [];
                    }),
            child: const Text('Change'),
          ),
        ),
        if (_previous.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.sm),
          Text('RECENT WITH THIS DOCTOR',
              style: AppTextStyles.labelSm.copyWith(
                fontWeight: FontWeight.w800,
                letterSpacing: 1,
                color: scheme.onSurfaceVariant,
              )),
          const SizedBox(height: 4),
          for (final s in _previous)
            Padding(
              padding: const EdgeInsets.only(bottom: 3),
              child: Row(
                children: [
                  Expanded(
                    child: Text(s.assetTitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.labelSm
                            .copyWith(color: scheme.onSurfaceVariant)),
                  ),
                  Text(
                    '${DateFormat('d MMM').format(s.createdAt)} · ${s.formattedDuration}',
                    style:
                        AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                  ),
                  if (s.reaction != null) ...[
                    const SizedBox(width: 5),
                    Text(s.reaction!,
                        style: AppTextStyles.labelSm
                            .copyWith(color: detailingReactionColor(s.reaction))),
                  ],
                ],
              ),
            ),
        ],
        const SizedBox(height: AppSpacing.md),
        if (result == null)
          Container(
            padding: const EdgeInsets.all(AppSpacing.md),
            decoration: BoxDecoration(
              color: AppColors.brand500.withValues(alpha: 0.07),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Row(
              children: [
                const Icon(Icons.info_outline, size: 16, color: AppColors.brand500),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    'The timer starts when the asset opens and stops when you finish.',
                    style:
                        AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                  ),
                ),
              ],
            ),
          )
        else ...[
          Row(
            children: [
              PrBadge(formatViewDuration(result.seconds), tone: PrBadgeTone.brand),
              if (result.slidesViewed != null) ...[
                const SizedBox(width: 6),
                PrBadge('${result.slidesViewed} pages', tone: PrBadgeTone.info),
              ],
              const SizedBox(width: 6),
              TextButton(
                onPressed: _saving ? null : _present,
                child: const Text('Present again'),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Text('Client reaction',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
          const SizedBox(height: 6),
          Wrap(
            spacing: 8,
            children: [
              for (final r in kDetailingReactions)
                ChoiceChip(
                  label: Text(r),
                  selected: _reaction == r,
                  selectedColor: detailingReactionColor(r).withValues(alpha: 0.2),
                  onSelected: (_) =>
                      setState(() => _reaction = _reaction == r ? null : r),
                ),
            ],
          ),
        ],
      ],
    );
  }

  Widget _footer() {
    if (_doctor == null) {
      return PrButton('Cancel',
          variant: PrButtonVariant.ghost,
          fullWidth: true,
          onPressed: () => Navigator.of(context).pop());
    }
    if (_result == null) {
      return PrButton(
        widget.asset.isViewable ? 'Start presenting' : 'Start session',
        icon: const Icon(Icons.play_arrow_rounded, size: 18),
        fullWidth: true,
        onPressed: _present,
      );
    }
    return Row(
      children: [
        Expanded(
          child: PrButton('Discard',
              variant: PrButtonVariant.ghost,
              onPressed: _saving ? null : () => Navigator.of(context).pop()),
        ),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          flex: 2,
          child: PrButton('Record session', loading: _saving, onPressed: _save),
        ),
      ],
    );
  }
}

/// Local alias so this file does not import the screen for one icon helper.
IconData detailingTypeIconFor(String type) => switch (type) {
      'pdf' => Icons.picture_as_pdf_outlined,
      'image' => Icons.image_outlined,
      'video' => Icons.play_circle_outline,
      'deck' => Icons.slideshow_outlined,
      _ => Icons.insert_drive_file_outlined,
    };
