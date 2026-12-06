/// Phase 2 on-device spike, as a standalone entrypoint.
///
/// This exists because `flutter test integration_test/` needs a Dart VM service
/// WebSocket back to the host, and that connection does not survive wireless
/// ADB — the APK builds, installs and launches, then the harness fails with
/// "Connection closed before full header was received" before a single test
/// runs. Over USB the integration test is the better tool; this is the one that
/// works without a cable.
///
/// It answers the only question a host test cannot: does a GBNF grammar
/// actually constrain sampling? Results go to logcat under the `flutter` tag,
/// each line prefixed `SPIKE`, and to the screen.
///
///   flutter build apk --debug -t lib/main_grammar_spike.dart
///   adb install -r build/app/outputs/flutter-apk/app-debug.apk
///   adb shell am start -n com.neusaat.avenza/.MainActivity
///   adb logcat -s flutter:V | grep SPIKE
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import 'features/agent/tools/agent_tool.dart';
import 'features/agent/tools/local_tools.dart';
import 'features/agent/tools/tool_grammar.dart';
import 'features/agent/tools/tool_prompt.dart';
import 'features/ai/llama_client.dart';

/// The grammar that settles it.
///
/// Not JSON, deliberately. A model asked for JSON often produces JSON on its
/// own, so a passing JSON test could just be the model being cooperative. No
/// model emits this string in response to an unrelated question, so an exact
/// match proves the sampler masked everything else — and a mismatch proves it
/// did not.
const sentinelGrammar = 'root ::= "NEUSAAT-GRAMMAR-OK"';
const sentinel = 'NEUSAAT-GRAMMAR-OK';

/// The same phrasings the intent router's golden set uses.
const questions = [
  'which doctors have I not visited this month',
  'how many visits did I make today',
  'do I have any CardioMax samples left',
  'is everything synced',
  'what is my plan today',
];

final _log = <String>[];

void say(String line) {
  _log.add(line);
  debugPrint('SPIKE $line');
}

Future<File?> installedModel() async {
  final docs = await getApplicationDocumentsDirectory();
  final dir = Directory(p.join(docs.path, 'models'));
  if (!await dir.exists()) return null;
  final ggufs =
      await dir.list().where((e) => e is File && e.path.endsWith('.gguf')).cast<File>().toList();
  if (ggufs.isEmpty) return null;
  // Largest wins if several are present: most likely to be a complete download
  // rather than an abandoned partial.
  ggufs.sort((a, b) => b.lengthSync().compareTo(a.lengthSync()));
  return ggufs.first;
}

Future<void> runSpike() async {
  final model = await installedModel();
  if (model == null) {
    say('FAIL no .gguf in the app documents models directory');
    say('DONE');
    return;
  }

  final client = AndroidLlamaClient();
  final loadWatch = Stopwatch()..start();
  await client.load('spike', model.path);
  loadWatch.stop();
  say('model=${p.basename(model.path)} '
      'sizeMB=${(model.lengthSync() / 1024 / 1024).round()} '
      'loadMs=${loadWatch.elapsedMilliseconds} '
      'gpuLayers=${client.gpuLayersLoaded} cpuOnly=${client.isCpuOnly}');

  Future<({String text, int ms})> ask(
    String question, {
    String? grammar,
    int maxTokens = 64,
    bool noThink = false,
    String? system,
  }) async {
    final watch = Stopwatch()..start();
    final buffer = StringBuffer();
    await for (final chunk in client.chatStream(
      [
        if (system != null) ChatMessage(role: 'system', content: system),
        ChatMessage(
          role: 'user',
          // Qwen3 reasons by default, and the directive is what production
          // sends on every turn. Without it the model spends the whole budget
          // inside `<think>`, which is measurable here: the unconstrained
          // control below returns an empty string after stripping, having
          // generated for thirteen seconds.
          content: noThink ? '$question\n$kNoThinkDirective' : question,
        ),
      ],
      maxTokens: maxTokens,
      grammar: grammar,
    )) {
      buffer.write(chunk);
    }
    watch.stop();
    return (text: stripThinking(buffer.toString()).trim(), ms: watch.elapsedMilliseconds);
  }

  const openEnded = 'Tell me about yourself in detail.';

  // 1. The decisive one. If this fails, the grammar never reached the sampler
  //    and nothing else below means anything.
  try {
    final r = await ask(openEnded, grammar: sentinelGrammar);
    final ok = r.text == sentinel;
    say('sentinel ${ok ? 'PASS' : 'FAIL'} ms=${r.ms} out=${jsonEncode(r.text)}');
  } catch (error) {
    say('sentinel ERROR $error');
  }

  // 2. The control. Without it, a model echoing its prompt could make the test
  //    above pass for the wrong reason.
  try {
    final r = await ask(openEnded);
    say('control ${r.text == sentinel ? 'FAIL' : 'PASS'} ms=${r.ms} '
        'out=${jsonEncode(r.text.length > 160 ? '${r.text.substring(0, 160)}...' : r.text)}');
  } catch (error) {
    say('control ERROR $error');
  }

  // 2b. The same control with the directive production actually sends. The
  //     difference between this and the line above is the whole reasoning
  //     problem, measured rather than argued.
  try {
    final r = await ask(openEnded, noThink: true);
    say('controlNoThink ms=${r.ms} '
        'out=${jsonEncode(r.text.length > 160 ? '${r.text.substring(0, 160)}...' : r.text)}');
  } catch (error) {
    say('controlNoThink ERROR $error');
  }

  // 3. The realistic case. Note what is *not* checked: which tool it picked.
  //    Constrained decoding fixes the shape, not the judgement — a 0.6B model
  //    choosing badly is a Phase 4 problem, measured against the golden set.
  final registry = ToolRegistry(buildLocalTools());
  final names = registry.all.map((t) => t.name).toSet();
  final grammar = buildToolCallGrammar(registry);
  final selectionPrompt = buildToolSelectionPrompt(registry);
  say('grammarBytes=${grammar.length} promptBytes=${selectionPrompt.length} tools=${names.length}');

  var parsed = 0;
  for (final question in questions) {
    try {
      final r = await ask(
        question,
        grammar: grammar,
        maxTokens: 96,
        noThink: true,
        system: selectionPrompt,
      );
      var verdict = 'FAIL';
      try {
        final decoded = jsonDecode(r.text) as Map<String, dynamic>;
        final known = names.contains(decoded['tool']);
        final hasArgs = decoded['args'] is Map;
        if (known && hasArgs) {
          verdict = 'PASS';
          parsed += 1;
        }
      } catch (_) {
        verdict = 'FAIL-unparseable';
      }
      say('toolcall $verdict ms=${r.ms} q=${jsonEncode(question)} out=${jsonEncode(r.text)}');
    } catch (error) {
      say('toolcall ERROR q=${jsonEncode(question)} $error');
    }
  }
  say('toolcallTotal $parsed/${questions.length}');


  // 5. Can this model translate at all?
  //
  // The open question behind multi-language recording. Speech recognition can
  // hear Tamil once the locale is right; extraction reads English. Whether a
  // 0.6B can bridge that for a clinical note is unknown, and promising it
  // before measuring is how a feature ships broken.
  //
  // The probes are ordinary field sentences, not textbook ones. A model that
  // handles 'the doctor was happy' and fails on stock and dosage has not
  // solved the problem this feature exists for.
  const probes = <String, String>{
    'ta': 'மருத்துவர் மாதிரி கேட்டார். அடுத்த வாரம் வர சொன்னார்.',
    'hi': 'डॉक्टर ने सैंपल मांगा। अगले हफ्ते आने को कहा।',
  };
  for (final probe in probes.entries) {
    try {
      final r = await ask(
        'Translate to English. Reply with the translation only.\n\n'
        '${probe.value}',
        maxTokens: 80,
        noThink: true,
      );
      say('translate ${probe.key} ms=${r.ms} out=${jsonEncode(r.text)}');
    } catch (error) {
      say('translate ${probe.key} ERROR $error');
    }
  }
  // 4. Not an assertion, a measurement. Every performance number in the plan
  //    for this hardware class is extrapolated from flagship benchmarks.
  try {
    final bench = await client.benchmark(tokens: 64);
    say('tokensPerSecond=${bench.tokensPerSecond.toStringAsFixed(2)}');
  } catch (error) {
    say('benchmark ERROR $error');
  }

  await client.unload();
  say('DONE');
}

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const _SpikeApp());
}

class _SpikeApp extends StatefulWidget {
  const _SpikeApp();

  @override
  State<_SpikeApp> createState() => _SpikeAppState();
}

class _SpikeAppState extends State<_SpikeApp> {
  var _running = true;

  @override
  void initState() {
    super.initState();
    runSpike().whenComplete(() {
      if (mounted) setState(() => _running = false);
    });
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      home: Scaffold(
        appBar: AppBar(title: Text(_running ? 'Grammar spike: running' : 'Grammar spike: done')),
        body: ListView.builder(
          padding: const EdgeInsets.all(12),
          itemCount: _log.length,
          itemBuilder: (context, i) => Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: SelectableText(_log[i], style: const TextStyle(fontFamily: 'monospace', fontSize: 11)),
          ),
        ),
      ),
    );
  }
}
