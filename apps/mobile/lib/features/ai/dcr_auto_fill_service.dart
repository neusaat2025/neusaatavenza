import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/rbac/permissions.dart';
import 'llama_client.dart';

class DcrAutoFillInput {
  const DcrAutoFillInput({
    required this.specialty,
    required this.purpose,
    required this.feedbackScore,
    required this.samples,
    required this.notes,
  });

  final String specialty;
  final String purpose; // Promotion | Follow-up | Emergency
  final int feedbackScore; // 1-5
  final List<String> samples;
  final String notes;
}

class DcrAutoFillResult {
  const DcrAutoFillResult({
    required this.narrative,
    required this.visitOutcome,
    required this.nextStepSuggestion,
  });

  final String narrative;
  final String visitOutcome;
  final String nextStepSuggestion;

  String get bannerHint => 'AI filled this DCR · review before submitting';
}

class DcrAutoFillService {
  DcrAutoFillService(this._ref);
  final Ref _ref;

  Future<DcrAutoFillResult> autoFill(DcrAutoFillInput input) async {
    final outcome = _outcomeFor(input.feedbackScore);
    String narrative = _fallbackNarrative(input);
    String nextStep = _fallbackNextStep(input);
    if (_ref.read(permissionsProvider).valueOrNull?.canAi() != true) {
      return DcrAutoFillResult(narrative: narrative, visitOutcome: outcome, nextStepSuggestion: nextStep);
    }

    try {
      final llama = _ref.read(llamaClientProvider);
      final text = await llama.chat([
        const ChatMessage(
          role: 'system',
          content:
              'Write a professional DCR narrative for an Indian pharma field visit. '
              'Max 60 words. Professional tone. Return plain text only. '
              'Last sentence should be a concise next-step suggestion.',
        ),
        ChatMessage(
          role: 'user',
          content:
              'Doctor specialty: ${input.specialty}. Purpose: ${input.purpose}. '
              'Feedback: ${input.feedbackScore}/5. '
              'Samples given: ${input.samples.isEmpty ? 'none' : input.samples.join(', ')}. '
              'Visit notes: ${input.notes.isEmpty ? 'none' : input.notes}.',
        ),
      ], maxTokens: 200);

      final cleaned = text.trim();
      if (cleaned.isNotEmpty) {
        narrative = cleaned;
        // last sentence as next step
        final parts = cleaned.split(RegExp(r'(?<=[.!?])\s+'));
        if (parts.isNotEmpty) nextStep = parts.last;
      }
    } catch (_) {
      // On-device model unavailable — fall back to deterministic narrative.
    }

    return DcrAutoFillResult(
      narrative: narrative,
      visitOutcome: outcome,
      nextStepSuggestion: nextStep,
    );
  }

  String _outcomeFor(int score) {
    if (score >= 5) return 'Very positive, doctor receptive';
    if (score >= 3) return 'Positive engagement';
    return 'Needs follow-up';
  }

  String _fallbackNarrative(DcrAutoFillInput i) {
    final samples = i.samples.isEmpty ? 'No samples distributed.' : 'Samples shared: ${i.samples.join(', ')}.';
    return 'Met ${i.specialty}. Purpose: ${i.purpose.toLowerCase()}. '
        '$samples Feedback rated ${i.feedbackScore}/5. '
        '${i.notes.isEmpty ? '' : 'Notes: ${i.notes}. '}'
        '${_fallbackNextStep(i)}';
  }

  String _fallbackNextStep(DcrAutoFillInput i) {
    if (i.feedbackScore <= 2) return 'Plan a follow-up visit within 7 days.';
    if (i.feedbackScore >= 4) return 'Continue regular outreach next cycle.';
    return 'Reinforce key messaging in next call.';
  }
}

final dcrAutoFillServiceProvider =
    Provider<DcrAutoFillService>((ref) => DcrAutoFillService(ref));
