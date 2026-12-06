// Phase 2: does GBNF actually constrain sampling on a real device?
//
// Everything else about the grammar work is verifiable on the host — the field
// exists, it survives encode/decode, the GBNF text is well-formed. None of that
// answers the only question that matters, which is whether llama.cpp is masking
// logits at generation time. That is native, and this is the only place it can
// be asked.
//
// Run with a device attached:
//
//   flutter test integration_test/grammar_spike_test.dart -d <device-id>
//
// A model must already be installed. Open the app, go to Settings > AI Model
// and download one; the tests skip with an explanation if none is present,
// rather than failing in a way that looks like the grammar is broken.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';
import 'package:pharmarep_mobile/features/agent/tools/tool_grammar.dart';
import 'package:pharmarep_mobile/features/ai/llama_client.dart';

/// The grammar that settles it.
///
/// Not JSON, deliberately. A model asked for JSON sometimes produces JSON on
/// its own, so a passing JSON test proves nothing on its own — it could be the
/// model being cooperative. No model produces this string by accident in
/// response to an unrelated question, so an exact match is proof the sampler
/// masked everything else, and a mismatch is proof it did not.
const sentinelGrammar = 'root ::= "NEUSAAT-GRAMMAR-OK"';
const sentinel = 'NEUSAAT-GRAMMAR-OK';

/// Real phrasings, the same ones the intent router's golden set uses.
const questions = [
  'which doctors have I not visited this month',
  'how many visits did I make today',
  'do I have any CardioMax samples left',
  'is everything synced',
  'what is my plan today',
];

Future<File?> installedModel() async {
  final docs = await getApplicationDocumentsDirectory();
  final dir = Directory(p.join(docs.path, 'models'));
  if (!await dir.exists()) return null;
  final ggufs = await dir
      .list()
      .where((e) => e is File && e.path.endsWith('.gguf'))
      .cast<File>()
      .toList();
  if (ggufs.isEmpty) return null;
  // Largest wins if several are installed: it is the one most likely to be a
  // complete download rather than an abandoned partial.
  ggufs.sort((a, b) => b.lengthSync().compareTo(a.lengthSync()));
  return ggufs.first;
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  late AndroidLlamaClient client;
  File? model;

  setUpAll(() async {
    model = await installedModel();
    if (model == null) return;
    client = AndroidLlamaClient();
    await client.load('spike', model!.path);
    // ignore: avoid_print
    print('SPIKE model=${p.basename(model!.path)} '
        'sizeMB=${(model!.lengthSync() / 1024 / 1024).round()} '
        'gpuLayers=${client.gpuLayersLoaded} cpuOnly=${client.isCpuOnly}');
  });

  tearDownAll(() async {
    if (model != null) await client.unload();
  });

  Future<String> ask(String question, {String? grammar, int maxTokens = 64}) async {
    final buffer = StringBuffer();
    await for (final chunk in client.chatStream(
      [ChatMessage(role: 'user', content: question)],
      maxTokens: maxTokens,
      grammar: grammar,
    )) {
      buffer.write(chunk);
    }
    return stripThinking(buffer.toString());
  }

  group('GBNF on a real device', () {
    test('a model is installed to test with', () {
      expect(
        model,
        isNotNull,
        reason: 'No .gguf found. Open the app, Settings > AI Model, download '
            'one, then run this again.',
      );
    });

    test('the sentinel grammar forces output no model would choose', () async {
      if (model == null) return;
      // The decisive assertion. If this passes, logits are being masked; if it
      // fails, the grammar never reached the sampler and every other result in
      // this file is meaningless.
      final answer = await ask('Tell me about yourself in detail.', grammar: sentinelGrammar);

      // ignore: avoid_print
      print('SPIKE sentinel=${jsonEncode(answer)}');
      expect(answer.trim(), sentinel);
    }, timeout: const Timeout(Duration(minutes: 3)));

    test('the same prompt unconstrained does not produce the sentinel', () async {
      if (model == null) return;
      // The control. Without it, a model that happened to be echoing its prompt
      // could make the test above pass for the wrong reason.
      final answer = await ask('Tell me about yourself in detail.');

      // ignore: avoid_print
      print('SPIKE unconstrained=${jsonEncode(answer)}');
      expect(answer.trim(), isNot(sentinel));
    }, timeout: const Timeout(Duration(minutes: 3)));

    test('every constrained answer is a valid tool call', () async {
      if (model == null) return;
      // The realistic case. Note what is *not* asserted: which tool it picked.
      // Constrained decoding fixes the shape, not the judgement — a 0.6B model
      // will choose badly and that is a Phase 4 problem, measured against the
      // router's golden set. What must hold here is that nothing malformed and
      // no invented tool name can come out at all.
      final grammar = buildToolCallGrammar(ToolRegistry(buildLocalTools()));
      final names = ToolRegistry(buildLocalTools()).all.map((t) => t.name).toSet();

      for (final question in questions) {
        final answer = await ask(question, grammar: grammar, maxTokens: 96);
        // ignore: avoid_print
        print('SPIKE toolcall q=${jsonEncode(question)} a=${jsonEncode(answer)}');

        final decoded = jsonDecode(answer) as Map<String, dynamic>;
        expect(names, contains(decoded['tool']), reason: question);
        expect(decoded['args'], isA<Map<String, dynamic>>(), reason: question);
      }
    }, timeout: const Timeout(Duration(minutes: 10)));

    test('reports decode speed on this device', () async {
      if (model == null) return;
      // Not an assertion — a measurement. Every performance number in the plan
      // for this hardware class is extrapolated from flagship benchmarks, and
      // this is the first real one.
      final result = await client.benchmark(tokens: 64);

      // ignore: avoid_print
      print('SPIKE tokensPerSecond=${result.tokensPerSecond.toStringAsFixed(2)}');
      expect(result.tokensPerSecond, greaterThan(0));
    }, timeout: const Timeout(Duration(minutes: 5)));
  });
}
