// What the model is told about the tools.
//
// This was missing from the first on-device measurement, and the omission cost
// a wrong conclusion. The grammar constrains which names are *emittable*; it
// says nothing about what any of them mean. A model given only a question and a
// list of legal strings guessed — four of five questions went to the same tool
// — and that was very nearly recorded as proof the model cannot select tools.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';
import 'package:pharmarep_mobile/features/agent/tools/tool_prompt.dart';

final registry = ToolRegistry(buildLocalTools());
final prompt = buildToolSelectionPrompt(registry);

void main() {
  group('the tool selection prompt', () {
    test('names every tool the grammar can emit', () {
      // A tool present in the grammar but absent from the prompt is selectable
      // and unexplained: the model can name it and has no idea when to.
      for (final tool in registry.all) {
        expect(prompt, contains(tool.name), reason: tool.name);
      }
    });

    test('explains each one in the words a rep would use', () {
      // The descriptions are product copy, not code comments, precisely so a
      // model can match a question against them.
      for (final tool in registry.all) {
        expect(prompt, contains(tool.description), reason: tool.name);
      }
    });

    test('names the arguments each tool takes', () {
      for (final tool in registry.all) {
        for (final param in tool.params) {
          expect(prompt, contains(param.name), reason: '${tool.name}.${param.name}');
        }
      }
    });

    test('marks optional arguments so they are not invented', () {
      // A model told an argument exists will supply one. The `?` is what stops
      // a coverage question arriving with a fabricated product filter.
      final optional = registry.all
          .expand((tool) => tool.params)
          .where((param) => !param.required)
          .toList();

      expect(optional, isNotEmpty, reason: 'no optional params to check');
      for (final param in optional) {
        expect(prompt, contains('${param.name}?'), reason: param.name);
      }
    });

    test('stays short enough to be worth prefilling', () {
      // Every byte is prefill the rep waits through, and a 0.6B model has a
      // small effective attention span — a schema dump makes selection worse,
      // not better, as well as slower.
      //
      // Budgeted per tool rather than as one number. A flat cap was right while
      // the list held eight tools and became a bad guard at eleven: it fails on
      // the honest act of adding a needed tool, which invites raising it, while
      // saying nothing about the thing that actually degrades selection — one
      // tool explaining itself at paragraph length. Per-tool, a verbose entry
      // fails the test no matter how many tools there are, and adding a terse
      // one never does.
      const budgetPerTool = 140;
      final allowed = 320 + registry.all.length * budgetPerTool;
      expect(
        prompt.length,
        lessThan(allowed),
        reason: 'prompt is ${prompt.length} bytes for ${registry.all.length} '
            'tools — ${(prompt.length / registry.all.length).round()} each, '
            'budget $budgetPerTool',
      );

      // The ceiling the per-tool budget must never talk its way past. Roughly
      // 500 tokens: past this the prompt competes with the question itself for
      // a 0.6B model's attention, and the answer is a shorter tool list rather
      // than a larger number here.
      expect(prompt.length, lessThan(2400), reason: 'prompt is ${prompt.length} bytes');
    });

    test('permits declining a lookup, not only a writing task', () {
      // The prompt used to offer "none" for questions that asked you to write,
      // draft, explain, advise or chat — every example a non-lookup. A model
      // asked to look up something the list does not cover had no stated way
      // out, so it picked the nearest tool. That is how "how many MRs do we
      // have" was answered with today's visit count.
      expect(prompt, contains('look up something no tool here covers'));
    });

    test('says a near miss is worse than declining', () {
      // Without this the model optimises for having chosen, which is exactly
      // the behaviour that produced a confident wrong answer.
      expect(prompt.toLowerCase(), contains('worst'));
      expect(prompt.toLowerCase(), contains('near miss'));
    });

    test('is stable between runs', () {
      // An unstable prompt makes two measurements incomparable, and defeats any
      // prompt caching the runtime does.
      expect(buildToolSelectionPrompt(ToolRegistry(buildLocalTools())), prompt);
    });

    test('asks for JSON even though the grammar already enforces it', () {
      // The grammar makes anything else unemittable, but a model that believes
      // it is writing prose spends its tokens fighting the mask rather than
      // choosing well.
      expect(prompt, contains('JSON'));
    });

    test('refuses to build with no tools', () {
      expect(() => buildToolSelectionPrompt(ToolRegistry(const [])), throwsArgumentError);
    });
  });
}
