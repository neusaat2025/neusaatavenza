import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/tokens.dart';
import '../../features/ai/ai_messages.dart';
import '../../features/ai/explain/ai_explain_service.dart';
import '../../features/ai/explain/explain_request.dart';
import '../sheet_insets.dart';
import 'adaptive_layout.dart';

/// The single surface every "explain this" action opens.
///
/// One sheet, reused by Analytics, Leaderboard and Predictions —
/// not six AI screens. It uses the existing sheet chrome and type tokens, so it
/// reads as part of the module it was opened from rather than as a separate AI
/// product.
///
/// Open with [show]; it never blocks the screen underneath.
class AiExplainSheet extends ConsumerStatefulWidget {
  const AiExplainSheet({required this.request, required this.title, super.key});

  final ExplainRequest request;

  /// Names the module, not the technology — "Performance summary", not
  /// "AI output".
  final String title;

  static Future<void> show(
    BuildContext context, {
    required ExplainRequest request,
    required String title,
  }) {
    return showAdaptiveSheet<void>(
      context: context,
      builder: (_) => AiExplainSheet(request: request, title: title),
    );
  }

  @override
  ConsumerState<AiExplainSheet> createState() => _AiExplainSheetState();
}

class _AiExplainSheetState extends ConsumerState<AiExplainSheet> {
  String _answer = '';
  String? _error;
  bool _done = false;

  @override
  void initState() {
    super.initState();
    _run();
  }

  Future<void> _run() async {
    setState(() {
      _answer = '';
      _error = null;
      _done = false;
    });
    try {
      await for (final visible in ref.read(aiExplainServiceProvider).stream(widget.request)) {
        if (!mounted) return;
        // Assign, not append: each event is the whole visible answer so far.
        // Appending was what put the model's raw `<think>` reasoning on screen.
        setState(() => _answer = visible);
      }
      if (mounted) setState(() => _done = true);
    } on ExplainUnavailable catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = friendlyAiError(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final freshness = ExplainResult(
      answer: '',
      facts: widget.request.facts,
      basis: widget.request.basis,
      asOf: widget.request.asOf,
    ).freshnessLabel();

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(widget.title, style: AppTextStyles.headingLg),
            const SizedBox(height: 2),
            // Provenance sits above the answer, not below it: what the figures
            // are and when they were fetched frames everything that follows.
            Text(
              [
                widget.request.basis,
                if (freshness != null) 'data from $freshness',
              ].join(' · '),
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
            ),
            const SizedBox(height: AppSpacing.lg),

            Flexible(
              child: SingleChildScrollView(
                child: _error != null
                    ? _Unavailable(message: _error!, onRetry: _run)
                    : _answer.isEmpty
                        ? Row(
                            children: [
                              const SizedBox.square(
                                dimension: 14,
                                child: CircularProgressIndicator(strokeWidth: 2),
                              ),
                              const SizedBox(width: AppSpacing.sm),
                              Text('Reading the figures…',
                                  style: AppTextStyles.bodyMd
                                      .copyWith(color: scheme.onSurfaceVariant)),
                            ],
                          )
                        : Text(_answer, style: AppTextStyles.bodyLg),
              ),
            ),

            if (_error == null && _done) ...[
              const SizedBox(height: AppSpacing.md),
              // Said plainly, every time. The figures above the sheet are the
              // record; this paragraph is a reading of them, generated on this
              // device, and the rep should treat it as such.
              Text(
                'Generated on this device from the figures above. Check them before acting.',
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _Unavailable extends StatelessWidget {
  const _Unavailable({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(message, style: AppTextStyles.bodyMd.copyWith(color: AppColors.danger)),
        const SizedBox(height: AppSpacing.sm),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton.icon(
            onPressed: onRetry,
            icon: const Icon(Icons.refresh, size: 18),
            label: const Text('Try again'),
          ),
        ),
      ],
    );
  }
}
