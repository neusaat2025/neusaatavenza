/// Asking the model whether the tool it chose actually answered the question.
///
/// The step that separates an agent from a tool-caller. Selection is a guess:
/// the model reads a question, picks from a list, and a grammar guarantees the
/// name is real — but nothing guaranteed it was *right*. An admin asked "how
/// many MRs do we have", the model picked the closest-looking entry, and the
/// screen said "No visits recorded today." Confident, instant, and false.
///
/// So the chosen tool runs, and the model is shown the question next to what
/// came back. It answers two things: does this address the question, and if so
/// what does it say. A wrong pick is caught *after* the data exists, which is
/// the only point at which it can be seen for what it is.
///
/// Three rules make this safe rather than another chance to hallucinate:
///
/// 1. The model sees the tool's output and nothing else — no history, no
///    responsibility board, no coaching cards. It cannot mention a figure that
///    is not in front of it.
/// 2. The rows are rendered underneath from the tool's own data regardless of
///    what the model writes. The prose is a reading of the table, never a
///    replacement for it.
/// 3. Saying "this does not answer it" is an explicitly correct outcome, named
///    as such in the prompt. A model that is only rewarded for answering will
///    always answer.
library;

import 'agent_tool.dart';

/// What the model concluded about its own tool choice.
typedef AnswerCheck = ({bool answers, String reply});

/// The system prompt for the check.
///
/// Written as a reading comprehension task rather than a business one. The model
/// is not being asked what it knows about pharmaceutical field work — it is
/// being asked whether one block of text answers one question, which is a much
/// smaller job and one a 0.6B model can do.
String buildAnswerCheckPrompt() =>
    'You check whether a lookup answered a question.\n'
    'You are given the question and the result of one database lookup.\n'
    'Reply with one JSON object only: {"answers": true, "reply": "..."}.\n'
    '\n'
    'Set "answers" to true only if the result addresses what was asked.\n'
    'Set it to false if the lookup returned something else — a count of the '
    'wrong thing, or data about a different subject. Answering false is correct '
    'and expected; a wrong answer is far worse than none.\n'
    '\n'
    'For "reply": one or two short sentences restating the result in plain '
    'words. Use only numbers and names that appear in the result. Never add a '
    'figure of your own. If "answers" is false, leave "reply" empty.';

/// The question and the tool's result, as the model sees them.
///
/// Row detail is capped hard. The model needs enough to judge relevance, and a
/// long table is prefill the rep waits through for no gain — the full list is on
/// screen underneath either way.
String buildAnswerCheckInput(String question, ToolResult result) {
  final buffer = StringBuffer()
    ..writeln('Question: $question')
    ..writeln()
    ..writeln('Lookup result: ${result.summary}');

  if (result.rows.isNotEmpty) {
    buffer.writeln('Rows:');
    for (final row in result.rows.take(5)) {
      final detail = [row.subtitle, row.trailing].whereType<String>().join(' · ');
      buffer.writeln('- ${row.title}${detail.isEmpty ? '' : ' ($detail)'}');
    }
    if (result.rows.length > 5) {
      buffer.writeln('- …and ${result.rows.length - 5} more');
    }
  }

  return buffer.toString().trimRight();
}

/// Read the model's verdict, or null if it cannot be read.
///
/// Null means "could not check", and the caller treats that as a pass. That is
/// deliberate: the check is a guard against a confidently wrong answer, and a
/// guard that cannot run should not itself become a way to lose a correct one.
/// The tool's own rows are the fallback, which is where this stood before.
AnswerCheck? parseAnswerCheck(Object? decoded) {
  if (decoded is! Map) return null;

  final answers = decoded['answers'];
  if (answers is! bool) return null;

  final reply = decoded['reply'];
  final text = reply is String ? reply.trim() : '';

  // A model that says "yes, this answers it" and then writes nothing has not
  // produced an answer. Falling back to the tool's own summary is better than
  // showing a blank bubble, so this reads as unusable rather than as a refusal.
  if (answers && text.isEmpty) return null;

  return (answers: answers, reply: text);
}

/// What to say when the lookup did not answer the question.
///
/// Names the tool that ran. "I could not answer that" invites the rep to try
/// the same question again in different words; saying what *was* looked at lets
/// them see the misunderstanding and ask for the right thing instead.
String answerCheckRefusal(String toolName) {
  final readable = toolName.replaceAll('_', ' ');
  return 'I looked up "$readable", but that does not answer your question. '
      'I do not have a way to look that up on this device yet — try asking about '
      'your visits, doctors, samples, plan, expenses, approvals or your team.';
}
