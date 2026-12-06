import 'explain_request.dart';

/// Prompts for the explanation actions, in one place.
///
/// Previously every AI feature carried its system prompt as an inline string
/// literal at its call site — eight of them, none named, none versioned, none
/// testable. These are the same idea kept somewhere a change can be reviewed.
class ExplainPrompts {
  const ExplainPrompts._();

  /// Rules every explanation obeys, whatever the module.
  ///
  /// The anti-invention clause is the load-bearing part. A small model asked to
  /// "explain performance" will otherwise reach for plausible causes it has no
  /// evidence for — weather, competitor activity, a rep being on leave — and
  /// state them as fact. It is allowed to say a number is low; it is not allowed
  /// to say *why* unless a supplied fact says so.
  static const _shared = '''
You explain business figures that have already been calculated. You never calculate, estimate or invent them.
Use only the figures given below. Never introduce a number, name, date, place or percentage that is not listed.
You may state what a figure is, compare figures that are both listed, and say which gap is largest.
You may not state a cause unless a listed figure supports it. If a cause is not evidenced, say what would need checking instead.
Do not open with a greeting or restate the question. Write plainly, in third person, no bullet points, no headings, no markdown.''';

  /// The system prompt for one kind of explanation.
  static String systemFor(ExplainKind kind) {
    final specific = switch (kind) {
      ExplainKind.leaderboard =>
        'Summarise the ranking in at most three sentences: who leads, the size of the spread, '
            'and where the largest gap between adjacent positions falls. '
            'Do not speculate about why anyone is placed where they are.',
      ExplainKind.prediction =>
        'Explain, in at most three sentences, which of the listed inputs drove this score. '
            'The score itself was calculated by the system and is not yours to revise or dispute. '
            'End with one thing worth reviewing.',
      ExplainKind.insights =>
        'Turn the listed findings into at most four sentences of plain narrative. '
            'Keep every figure exactly as given. Add no findings of your own.',
    };
    return '$_shared\n$specific';
  }

  /// The user turn: provenance, then facts, then any follow-up question.
  static String userFor(ExplainRequest request) {
    final buffer = StringBuffer()
      ..writeln('Source: ${request.basis}')
      ..writeln()
      ..writeln(request.factsBlock());
    final question = request.question?.trim();
    if (question != null && question.isNotEmpty) {
      buffer
        ..writeln()
        ..writeln('Question: $question');
    }
    return buffer.toString().trim();
  }

  /// Token budget per kind.
  ///
  /// Sized to the sentence count each prompt asks for, plus headroom — not one
  /// large ceiling reused everywhere. A three-sentence summary allowed 320
  /// tokens will drift well past three sentences, and every extra token is
  /// latency the user waits through.
  static int maxTokensFor(ExplainKind kind) => switch (kind) {
        ExplainKind.leaderboard => 120,
        ExplainKind.prediction => 120,
        ExplainKind.insights => 180,
      };
}
