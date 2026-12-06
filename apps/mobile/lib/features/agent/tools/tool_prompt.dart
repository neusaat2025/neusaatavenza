/// Telling the model what the tools are.
///
/// Obvious in hindsight, and it was missing from the first device measurement:
/// the grammar constrains *which names are emittable* but says nothing about
/// what any of them mean. A model handed only a question and a list of legal
/// strings is guessing, and it guessed — four of five questions went to the
/// same tool. That was measured as evidence the model cannot select tools, and
/// it was really evidence that nobody had told it what it was choosing between.
///
/// Kept short on purpose. A 0.6B model has a small effective attention span and
/// every line here is prefill the rep waits through, so this is one line per
/// tool rather than a schema dump. The descriptions are already written as
/// product copy — the words a rep would use — which is exactly what a model
/// needs to match a question against.
library;

import 'agent_tool.dart';
import 'tool_grammar.dart';

/// A system prompt listing the tools a model may choose from.
///
/// Sorted, so the prompt is stable between runs: an unstable prompt makes two
/// measurements incomparable and defeats any prompt-caching the runtime does.
String buildToolSelectionPrompt(ToolRegistry registry) {
  final tools = registry.all.toList()..sort((a, b) => a.name.compareTo(b.name));
  if (tools.isEmpty) {
    throw ArgumentError('Cannot build a selection prompt with no tools');
  }

  final buffer = StringBuffer()
    ..writeln('You choose which tool answers a pharmaceutical field rep\'s question.')
    // Stated even though the grammar already enforces it. The grammar makes
    // anything else unemittable, but a model that believes it is writing prose
    // spends its tokens fighting the mask instead of choosing well.
    ..writeln('Reply with one JSON object only: {"tool": "<name>", "args": {}}.')
    ..writeln('Choose the single best tool. Leave "args" empty unless a value is given.')
    // Stated before the list, because a model reads the instruction it was
    // given last least reliably and this is the one that prevents a wrong
    // answer rather than merely improving a right one.
    // Two ways for no tool to fit, and only the first was ever stated. A
    // question that asks for writing is obviously not a lookup; a question that
    // asks for a *different* lookup is not obviously anything, and the model
    // faced with one picked the nearest entry and answered it. "How many MRs do
    // we have" came back as "No visits recorded today" — a real tool, a real
    // number, and the wrong question. The permission to decline a lookup has to
    // be given explicitly or the list itself reads as the set of things that
    // must be true of any question.
    ..writeln('If no tool fits, reply with "$kNoToolSelected". That includes:')
    ..writeln('- the question asks you to write, draft, explain, advise or chat')
    ..writeln('- the question asks to look up something no tool here covers')
    ..writeln('Choosing a tool that answers a different question is the worst')
    ..writeln('outcome. "$kNoToolSelected" is always better than a near miss.')
    ..writeln()
    ..writeln('Tools:');

  for (final tool in tools) {
    buffer.writeln('- ${tool.name}: ${tool.description}');
    if (tool.params.isNotEmpty) {
      final params = tool.params
          .map((param) => '${param.name}${param.required ? '' : '?'}')
          .join(', ');
      buffer.writeln('  args: $params');
    }
  }

  return buffer.toString().trimRight();
}
