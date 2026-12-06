/// A GBNF grammar that makes an invalid tool call impossible to emit.
///
/// This is the point of the whole Tier 1 design. A 270M model asked politely
/// for JSON produces JSON most of the time; asked under a grammar, it cannot
/// produce anything else, because the runtime masks every forbidden token
/// before sampling. Malformed output stops being a failure mode and only
/// *semantic* errors remain — the model can still pick the wrong tool, but it
/// can no longer pick a tool that does not exist, or trail off mid-brace.
///
/// The tool names are baked in as literal alternatives rather than left as a
/// free string. That is the difference between validating a name after the fact
/// and making an invented one unrepresentable, and invented names are the most
/// common failure at this size.
library;

import 'agent_tool.dart';

/// Escape a string for use as a GBNF literal.
///
/// Tool names are `[a-z][a-z0-9_]*` today and a test pins that, so this cannot
/// currently be reached with anything interesting. It exists because the day a
/// name contains a quote, the grammar would silently compile to something else
/// — and llama.cpp answers a malformed grammar with a null sampler and an
/// unconstrained generation, which is exactly the failure this file prevents.
String gbnfLiteral(String value) =>
    '"${value.replaceAll(r'\', r'\\').replaceAll('"', r'\"')}"';

/// What the model emits when no tool fits the question.
///
/// A real answer, not a failure: most of what a rep types is a request for
/// prose, and forcing those through a tool produces confident nonsense.
const String kNoToolSelected = 'none';

/// The JSON value rules, shared by every grammar in this file.
///
/// One copy, because two would drift and the drift would be invisible: a
/// grammar that is subtly wrong still compiles, still constrains, and produces
/// confident output that fails to parse.
const String _jsonRules = '''
object ::= "{" ws ( pair ( ws "," ws pair )* )? ws "}"
pair   ::= string ws ":" ws value
value  ::= object | array | string | number | "true" | "false" | "null"
array  ::= "[" ws ( value ( ws "," ws value )* )? ws "]"
string ::= "\\"" char* "\\""
char   ::= [^"\\\\] | "\\\\" ( ["\\\\/bfnrt] | "u" hex hex hex hex )
hex    ::= [0-9a-fA-F]
number ::= "-"? ( "0" | [1-9] [0-9]* ) ( "." [0-9]+ )? ( [eE] [-+]? [0-9]+ )?
ws     ::= [ \\t\\n]{0,4}
''';

/// A grammar admitting any single JSON object.
///
/// This is what `requestJson` needs. Six features asked for JSON in prose and
/// then scraped braces out of whatever prose came back — which works until it
/// does not, and when it does not each caller silently serves a hand-written
/// default that a rep cannot tell apart from a real answer.
///
/// Under this grammar the runtime cannot emit anything that is not a JSON
/// object, so parsing stops being a failure mode. What the object *contains* is
/// still the model's judgement, and still has to be read defensively.
String buildJsonObjectGrammar() => 'root ::= ws object ws\n$_jsonRules';

/// A grammar admitting exactly `{"tool": <one of these>, "args": {...}}`.
///
/// Arguments stay a general JSON object. Constraining them per-tool would need
/// a grammar per tool and a recompile on every selection, and the value is
/// small: a wrong argument *type* is already handled by `tool_args.dart`, which
/// has to survive a model's output regardless of how it was sampled.
String buildToolCallGrammar(ToolRegistry registry) {
  final names = registry.all.map((tool) => tool.name).toList()..sort();
  if (names.isEmpty) {
    // An empty alternation is not valid GBNF and would compile to null, which
    // llama.cpp reports by generating unconstrained — the one outcome this must
    // never produce silently.
    throw ArgumentError('Cannot build a tool grammar with no tools');
  }

  // The JSON quotes go *inside* the GBNF literal.
  //
  // This was wrong on the first device run and the failure was invisible in
  // review: `gbnfLiteral('coverage_gaps')` produces the GBNF literal
  // `"coverage_gaps"`, which means the bare characters `coverage_gaps`, so the
  // model emitted `{"tool": coverage_gaps, ...}` — grammatically perfect
  // against the rule it was given, and not JSON. The grammar was enforced
  // exactly; the grammar was simply wrong.
  // `none` is an alternative, not an afterthought.
  //
  // Without it the grammar makes declining impossible: every question must map
  // to one of the tools, so "draft a message to my manager" was answered with
  // sample stock — the model was not wrong, it was cornered. A constrained
  // vocabulary has to include a way of saying the vocabulary does not fit.
  final toolNames = [
    ...names.map((name) => gbnfLiteral('"$name"')),
    gbnfLiteral('"$kNoToolSelected"'),
  ].join(' | ');

  // Whitespace is bounded rather than free. An unbounded `ws ::= [ \t\n]*` lets
  // a model satisfy the grammar forever by emitting spaces, which reads on a
  // phone as a hang and burns the whole token budget without producing a call.
  // Only the two rules that are specific to a tool call live here; everything
  // below `tool` is the shared JSON grammar, so the two grammars in this file
  // cannot drift apart.
  return '''
root   ::= "{" ws "\\"tool\\"" ws ":" ws tool ws "," ws "\\"args\\"" ws ":" ws object ws "}"
tool   ::= $toolNames
$_jsonRules''';
}
