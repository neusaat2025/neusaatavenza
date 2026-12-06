// The grammar that makes an invalid tool call unrepresentable.
//
// Host-side, so this checks the grammar *text*, not that llama.cpp accepts it —
// compilation is native and needs a device. What it does catch is the class of
// mistake that compiles to a null sampler: llama.cpp answers a malformed
// grammar by generating completely unconstrained and saying so only in a log
// line nobody is reading, which looks exactly like success.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';
import 'package:pharmarep_mobile/features/agent/tools/tool_grammar.dart';
import 'package:pharmarep_mobile/features/agent/tools/tool_prompt.dart';

final registry = ToolRegistry(buildLocalTools());
final grammar = buildToolCallGrammar(registry);

void main() {
  group('the tool-call grammar', () {
    test('names every registered tool as a quoted JSON string', () {
      // The assertion that was too weak the first time. Checking for
      // `"coverage_gaps"` passes for a rule that emits the *bare* characters
      // `coverage_gaps`, which is what the first device run produced: output
      // that matched the grammar exactly and was not JSON.
      //
      // The quotes have to be part of what the model emits, so they must be
      // escaped inside the GBNF literal.
      for (final tool in registry.all) {
        expect(grammar, contains(r'"\"' '${tool.name}' r'\""'), reason: tool.name);
      }
    });

    test('the tool rule cannot produce an unquoted name', () {
      // The specific regression. A bare alternative here is invisible in review
      // and produces confident, well-formed, unparseable output on a device.
      final rule = RegExp(r'tool\s+::=\s+(.+)').firstMatch(grammar)!.group(1)!;

      for (final alternative in rule.split('|').map((a) => a.trim())) {
        expect(alternative, startsWith(r'"\"'), reason: alternative);
        expect(alternative, endsWith(r'\""'), reason: alternative);
      }
    });

    test('offers no way to name a tool that does not exist', () {
      final alternatives = RegExp(r'tool\s+::=\s+(.+)').firstMatch(grammar)!.group(1)!;
      final quoted = RegExp(r'\\"([a-z0-9_]+)\\"')
          .allMatches(alternatives)
          .map((m) => m.group(1))
          .toSet();

      expect(quoted, {...registry.all.map((t) => t.name), kNoToolSelected});
    });

    test('lets the model decline', () {
      // The defect this fixes, reported from the field: asked to "draft a
      // message to manager", the agent answered with sample stock. The model
      // was not wrong — the grammar gave it seven tools and no way to say none
      // of them fit, so it was cornered into choosing one.
      final alternatives = RegExp(r'tool\s+::=\s+(.+)').firstMatch(grammar)!.group(1)!;

      expect(alternatives, contains(kNoToolSelected));
    });

    test('the prompt tells the model that option exists', () {
      // An alternative the model is never told about is one it never uses.
      final prompt = buildToolSelectionPrompt(registry);

      expect(prompt, contains(kNoToolSelected));
      expect(prompt.toLowerCase(), contains('draft'));
    });

    test('the agent treats declining as a normal outcome', () {
      // Not an error, not a retry — it falls through to prose, which is the
      // right answer for anything asking to write rather than look up.
      final source =
          File('lib/features/agent/local_role_agent.dart').readAsStringSync();

      expect(source, contains('name == kNoToolSelected'));
    });

    test('declares every rule it references', () {
      // An undefined rule is the likeliest way this compiles to null.
      //
      // Character classes and string literals are stripped before identifiers
      // are collected: without that, `[0-9a-fA-F]` contributes "fA" and the
      // escaped key for args contributes "args", and the test fails on things
      // that are not rule references at all.
      final stripped = grammar
          .replaceAll(RegExp(r'\[(?:[^\]\\]|\\.)*\]'), ' ')
          .replaceAll(RegExp(r'"(?:[^"\\]|\\.)*"'), ' ')
          .replaceAll(RegExp(r'\{\d+,\d+\}'), ' ');

      final defined = RegExp(r'^(\w+)\s+::=', multiLine: true)
          .allMatches(grammar)
          .map((m) => m.group(1)!)
          .toSet();
      final identifiers = RegExp(r'[a-zA-Z_]\w*')
          .allMatches(stripped)
          .map((m) => m.group(0)!)
          .where((word) => !const {'true', 'false', 'null'}.contains(word))
          .toSet();

      expect(defined, contains('root'));
      expect(identifiers, isNotEmpty, reason: 'the strip removed everything');
      expect(
        identifiers.difference(defined),
        isEmpty,
        reason: 'undefined rules: ${identifiers.difference(defined)}',
      );
    });

    test('bounds whitespace so a model cannot satisfy it forever', () {
      // An unbounded whitespace rule lets a model emit spaces until the budget
      // runs out. On a phone that reads as a hang, and no tool call ever
      // arrives — a failure that looks like the model thinking.
      final ws = RegExp(r'ws\s+::=\s+(.+)').firstMatch(grammar)!.group(1)!;

      expect(ws, contains('{0,'), reason: 'ws is unbounded: $ws');
      expect(ws, isNot(contains('*')), reason: 'ws is unbounded: $ws');
    });

    test('requires both keys, in the order the parser expects', () {
      expect(grammar, contains(r'"\"tool\""'));
      expect(grammar, contains(r'"\"args\""'));
      expect(grammar.indexOf(r'"\"tool\""'), lessThan(grammar.indexOf(r'"\"args\""')));
    });

    test('refuses to build with no tools rather than compiling to nothing', () {
      // An empty alternation is invalid GBNF, and llama.cpp answers that with a
      // null sampler and an unconstrained generation — the one outcome this
      // file exists to prevent, and the one that looks like success.
      expect(() => buildToolCallGrammar(ToolRegistry(const [])), throwsArgumentError);
    });

    test('is stable across builds, so a cached compile stays valid', () {
      // Sorted, not registry order. A grammar that changed shape between two
      // identical registries would recompile for no reason on every turn, and
      // compilation is not free.
      expect(buildToolCallGrammar(ToolRegistry(buildLocalTools())), grammar);
    });
  });

  group('escaping a literal', () {
    test('leaves an ordinary tool name alone', () {
      expect(gbnfLiteral('coverage_gaps'), '"coverage_gaps"');
    });

    test('escapes a quote rather than ending the literal early', () {
      expect(gbnfLiteral('a"b'), r'"a\"b"');
    });

    test('escapes a backslash before anything else can consume it', () {
      // Doubled, because GBNF reads a lone backslash as opening an escape.
      expect(gbnfLiteral(r'a\b'), r'"a\\b"');
    });

    test('escapes the backslash first, so an escaped quote is not re-escaped', () {
      // Order matters: escaping quotes first would turn `"` into `\"`, and the
      // backslash pass would then double that backslash into `\\"`, ending the
      // literal early and silently changing the grammar.
      expect(gbnfLiteral(r'a\"b'), r'"a\\\"b"');
    });
  });
}
