import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_mlkit_text_recognition/google_mlkit_text_recognition.dart';
import 'package:image_picker/image_picker.dart';
import 'package:intl/intl.dart';

import '../../core/api/prescription_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
class PrescriptionScreen extends ConsumerWidget {
  const PrescriptionScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final intents = ref.watch(prescriptionListProvider);

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _showCaptureSheet(context, ref),
        icon: const Icon(Icons.medication_outlined),
        label: const Text('Capture Intent'),
        backgroundColor: AppColors.info,
        foregroundColor: Colors.white,
      ),
      body: PrRefreshIndicator(
        onRefresh: () async => ref.invalidate(prescriptionListProvider),
        child: intents.when(
          loading: () => const Column(children: [SkeletonCard(height: 80), SkeletonCard(height: 80)]),
          error: (e, _) => EmptyStateView(icon: Icons.cloud_off_outlined, title: 'Failed to load', description: e.toString()),
          data: (items) => items.isEmpty
              ? const EmptyStateView(
                  icon: Icons.medication_outlined,
                  title: 'No prescription intents',
                  description: 'Capture doctor prescription intent after each visit.',
                )
              : ListView.separated(
                  padding: const EdgeInsets.all(AppSpacing.lg),
                  itemCount: items.length + 1,
                  separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                  itemBuilder: (_, i) => i == 0
                      ? const Padding(
                          padding: EdgeInsets.only(bottom: AppSpacing.md),
                          child: PageHeader(
                            title: 'Prescription intent',
                            subtitle: 'Capture and review product intent from doctor conversations.',
                            eyebrow: 'Field intelligence',
                          ),
                        )
                      : _IntentCard(intent: items[i - 1])
                      .animate(delay: (50 * (i - 1)).ms)
                      .fadeIn(duration: 260.ms)
                      .slideY(begin: 0.05),
                ),
        ),
      ),
    );
  }

  void _showCaptureSheet(BuildContext context, WidgetRef ref) {
    showModalBottomSheet(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => CapturePrescriptionSheet(onSaved: () => ref.invalidate(prescriptionListProvider)),
    );
  }
}

class _IntentCard extends StatelessWidget {
  const _IntentCard({required this.intent});
  final PrescriptionIntent intent;

  PrBadgeTone _tone(IntentLevel l) => switch (l) {
        IntentLevel.definite => PrBadgeTone.success,
        IntentLevel.likely   => PrBadgeTone.brand,
        IntentLevel.maybe    => PrBadgeTone.warning,
      };

  Color _accent(IntentLevel l) => switch (l) {
        IntentLevel.definite => AppColors.success,
        IntentLevel.likely   => AppColors.brand500,
        IntentLevel.maybe    => AppColors.warning,
      };

  @override
  Widget build(BuildContext context) {
    return PrCard(
      accentColor: _accent(intent.level),
      child: ListTile(
        contentPadding: EdgeInsets.zero,
        leading: Container(
          width: 40, height: 40,
          decoration: BoxDecoration(
            color: _accent(intent.level).withValues(alpha: 0.1),
            borderRadius: BorderRadius.circular(AppRadius.md),
          ),
          child: Icon(Icons.medication_outlined, color: _accent(intent.level), size: 20),
        ),
        title: Text(intent.productName, style: AppTextStyles.headingSm),
        subtitle: Text('Dr. ${intent.doctorName}',
            style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        trailing: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            PrBadge(intent.level.label, tone: _tone(intent.level)),
            const SizedBox(height: 4),
            Text(intent.month,
                style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          ],
        ),
      ),
    );
  }
}

// ── Capture sheet ─────────────────────────────────────────────────────────────

class CapturePrescriptionSheet extends ConsumerStatefulWidget {
  const CapturePrescriptionSheet({this.doctorId, this.doctorName, this.visitId, this.onSaved, super.key});

  final String? doctorId;
  final String? doctorName;
  final String? visitId;
  final VoidCallback? onSaved;

  @override
  ConsumerState<CapturePrescriptionSheet> createState() => _CapturePrescriptionSheetState();
}

class _CapturePrescriptionSheetState extends ConsumerState<CapturePrescriptionSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_level]);


  final _productCtrl = TextEditingController();
  IntentLevel _level = IntentLevel.likely;
  bool _scanning = false;
  bool _saving = false;
  List<String> _ocrSuggestions = [];

  @override
  void dispose() {
    _productCtrl.dispose();
    super.dispose();
  }

  Future<void> _scanRx() async {
    setState(() => _scanning = true);
    try {
      final img = await ImagePicker().pickImage(source: ImageSource.camera);
      if (img == null) { setState(() => _scanning = false); return; }

      final recognizer = TextRecognizer(script: TextRecognitionScript.latin);
      final result = await recognizer.processImage(InputImage.fromFilePath(img.path));
      await recognizer.close();

      // Extract capitalized words 4+ chars as likely brand names
      final words = result.text.split(RegExp(r'[\s\n,.]'));
      final brands = words
          .where((w) => w.length >= 4 && w[0] == w[0].toUpperCase() && RegExp(r'^[A-Za-z]+$').hasMatch(w))
          .toSet()
          .toList()
        ..sort();

      setState(() {
        _ocrSuggestions = brands.take(8).toList();
        _scanning = false;
      });
    } catch (_) {
      setState(() => _scanning = false);
    }
  }

  Future<void> _save() async {
    if (_productCtrl.text.isEmpty || widget.doctorId == null) return;
    setState(() => _saving = true);
    final month = DateFormat('yyyy-MM').format(DateTime.now());
    final ok = await ref.read(prescriptionApiProvider).create(
      doctorId: widget.doctorId!,
      productName: _productCtrl.text.trim(),
      level: _level,
      month: month,
      capturedVia: _ocrSuggestions.isNotEmpty ? 'ocr' : 'manual',
      visitId: widget.visitId,
    );
    if (mounted) {
      setState(() => _saving = false);
      if (ok) {
        widget.onSaved?.call();
        Navigator.of(context).pop();
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Failed to save intent')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = sheetBottomInset(context);
    return UnsavedChangesGuard(
        controllers: [_productCtrl],
        alsoDirty: () => _extras.isDirty,
        child: Padding(
        padding: EdgeInsets.fromLTRB(20, 16, 20, 20 + bottomInset),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40, height: 4,
                margin: const EdgeInsets.only(bottom: 12),
                decoration: BoxDecoration(color: Theme.of(context).dividerColor, borderRadius: BorderRadius.circular(AppRadius.full)),
              ),
            ),
            const Text('Prescription Intent', style: AppTextStyles.headingLg),
            if (widget.doctorName != null)
              Text('For Dr. ${widget.doctorName}',
                  style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
            const SizedBox(height: AppSpacing.lg),
  
            // OCR scan button
            OutlinedButton.icon(
              onPressed: _scanning ? null : _scanRx,
              icon: _scanning
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.camera_alt_outlined),
              label: Text(_scanning ? 'Scanning…' : 'Scan prescription (OCR)'),
            ),
  
            // OCR suggestions
            if (_ocrSuggestions.isNotEmpty) ...[
              const SizedBox(height: AppSpacing.md),
              Text('Detected drugs — tap to use:', style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
              const SizedBox(height: AppSpacing.sm),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: _ocrSuggestions.map((s) => ActionChip(
                  label: Text(s),
                  onPressed: () => setState(() => _productCtrl.text = s),
                )).toList(),
              ),
            ],
  
            const SizedBox(height: AppSpacing.md),
            TextField(
              controller: _productCtrl,
              decoration: const InputDecoration(labelText: 'Product / brand name'),
              textCapitalization: TextCapitalization.words,
            ),
            const SizedBox(height: AppSpacing.md),
            const Text('Intent level', style: AppTextStyles.headingSm),
            const SizedBox(height: AppSpacing.sm),
            SegmentedButton<IntentLevel>(
              segments: const [
                ButtonSegment(value: IntentLevel.maybe,    label: Text('Maybe')),
                ButtonSegment(value: IntentLevel.likely,   label: Text('Likely')),
                ButtonSegment(value: IntentLevel.definite, label: Text('Definite')),
              ],
              selected: {_level},
              onSelectionChanged: (s) => setState(() => _level = s.first),
            ),
            const SizedBox(height: AppSpacing.xl),
            PrButton('Save Intent', loading: _saving, fullWidth: true, onPressed: _save),
          ],
        ),
      ),
      );
  }
}
