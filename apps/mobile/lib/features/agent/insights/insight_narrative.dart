/// One sentence over the findings.
///
/// The only place a model touches this feature, and it is deliberately the
/// least load-bearing place available: the findings are already on the screen,
/// already ranked, already carrying their numbers. The narrative adds a reading
/// of them — "your day is mostly fine, but two things need you before five" —
/// and if it never arrives the screen is unchanged.
///
/// Three constraints make that safe:
///
///  * The prompt contains **only the findings**. No cache, no knowledge cards,
///    no history. The model cannot mention a doctor it was not handed.
///  * It is asked for one sentence and given a budget that barely fits one.
///  * It is governor-gated, so a hot or nearly-flat phone simply does not run
///    it. Prose is the first thing to give up.
library;

import '../../ai/inference_governor.dart';
import '../../ai/llama_client.dart';
import 'insight.dart';

/// The most findings worth handing to a 0.6B model.
///
/// Three. Beyond that the sentence becomes a list, and a list of things already
/// listed below it is worse than nothing.
const int kNarrativeInputCap = 3;

/// The prompt, built from findings and nothing else.
///
/// Returns null when there is nothing worth narrating — fewer than two findings
/// is not a day that needs summarising, and asking a model to make one sound
/// significant is how a summary becomes spin.
String? buildNarrativePrompt(List<Insight> insights) {
  if (insights.length < 2) return null;

  final lines = insights
      .take(kNarrativeInputCap)
      .map((insight) => '- ${insight.title}')
      .join('\n');

  return 'These are today\'s findings for a pharmaceutical field rep:\n'
      '$lines\n\n'
      // Stated three ways because a 0.6B will drift on any one of them.
      'Write ONE short sentence summarising the situation. '
      'Use only the facts above. Do not add numbers, names or advice. '
      'Do not list the items again.';
}

/// Whether a narrative is worth attempting right now.
///
/// Separate from generating it so a caller can decide without paying for a
/// model load. Reduced allowance counts as no: the budget in that state is for
/// answering questions a rep actually asked.
bool narrativeIsAffordable(InferenceAllowance allowance) =>
    allowance == InferenceAllowance.full;

/// Generate the sentence, or return null.
///
/// Null is a normal outcome and every caller treats it as "show the findings
/// without a headline". Nothing here throws: a narrative that fails must cost
/// nothing, because it is the part of the screen that was already optional.
Future<String?> generateNarrative(
  LlamaClient client,
  List<Insight> insights, {
  InferenceAllowance allowance = InferenceAllowance.full,
}) async {
  if (!narrativeIsAffordable(allowance)) return null;

  final prompt = buildNarrativePrompt(insights);
  if (prompt == null) return null;

  try {
    final raw = await client.chat(
      [ChatMessage(role: 'user', content: prompt)],
      // Barely one sentence. A budget that fits a paragraph gets a paragraph,
      // and the screen has no room for one.
      maxTokens: 60,
    );
    return tidyNarrative(raw);
  } catch (_) {
    return null;
  }
}

/// Trim a model's answer down to the one sentence that was asked for.
///
/// Small models answer a request for one sentence with three, or open with
/// "Sure! Here is a summary:". Rather than trusting the instruction, the first
/// sentence is taken and anything conversational is dropped — the prompt is the
/// intent, this is the enforcement.
String? tidyNarrative(String raw) {
  var text = raw.trim();
  if (text.isEmpty) return null;

  // Drop a leading acknowledgement up to the first colon, but only when it is
  // short — a colon inside a real sentence must survive.
  final colon = text.indexOf(':');
  if (colon > 0 && colon < 30) text = text.substring(colon + 1).trim();

  final end = text.indexOf(RegExp(r'[.!?]'));
  if (end > 0) text = text.substring(0, end + 1);

  text = text.trim();
  // A fragment is worse than no headline at all.
  if (text.length < 12) return null;
  return text;
}
