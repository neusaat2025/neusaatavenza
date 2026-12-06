import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/ai/ai_messages.dart';
import 'package:pharmarep_mobile/features/ai/model_manager/device_profiler.dart';
import 'package:pharmarep_mobile/features/ai/model_manager/model_catalog.dart';

/// Reps see "Avenza AI Plus", never the engine underneath.
///
/// The app used to put the engine's model names, RAM figures, "4096 ctx",
/// tokens per second and raw exception text ("The selected GGUF model is
/// missing") on screen. That confused non-technical users and told competitors
/// exactly what the app runs. These checks keep it from creeping back.
void main() {
  group('no engine terminology in any string the app can show', () {
    final banned = RegExp(
      r'qwen|gguf|\bllm|llama|tok/s|\bctx\b|inference|on-device model|\bai model|local model|local ai\b|local agent',
      caseSensitive: false,
    );
    final literal = RegExp(r"'(?:[^'\\]|\\.)*'|" r'"(?:[^"\\]|\\.)*"');

    // Internal data that never reaches the screen: file ids and names, the
    // pinned download links, a debug log line and a developer-only tool.
    bool allowed(String path, String line) =>
        path.endsWith('main_grammar_spike.dart') ||
        line.contains('id: ') ||
        line.contains('downloadUrl:') ||
        line.contains("'\$id.gguf'") ||
        line.contains(".endsWith('.gguf')") ||
        line.contains('kTranslationMeasuredAt') ||
        line.contains('ctx=\$contextSize');

    test('holds for every Dart file under lib/', () {
      final offenders = <String>[];
      for (final file in Directory('lib').listSync(recursive: true).whereType<File>()) {
        if (!file.path.endsWith('.dart')) continue;
        final lines = file.readAsLinesSync();
        for (var i = 0; i < lines.length; i++) {
          final line = lines[i];
          final trimmed = line.trimLeft();
          if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('import ')) continue;
          if (allowed(file.path, line)) continue;
          for (final m in literal.allMatches(line)) {
            if (banned.hasMatch(m.group(0)!)) offenders.add('${file.path}:${i + 1}: ${m.group(0)}');
          }
        }
      }
      expect(offenders, isEmpty, reason: offenders.join('\n'));
    });
  });

  group('the packs', () {
    test('are named Avenza AI, by tier', () {
      for (final entry in kModelCatalog) {
        expect(entry.name, 'Avenza AI ${entry.tier.label}', reason: entry.id);
      }
    });

    test('tiers read Lite, Plus and Pro', () {
      expect(ModelTier.values.map((t) => t.label), ['Lite', 'Plus', 'Pro']);
    });

    test('keep their internal ids, so downloaded files are not swept away', () {
      // `model_manager` deletes any downloaded file whose id is not in the
      // catalogue. Renaming an id would wipe every rep's download.
      expect(kModelCatalog.map((e) => e.id), ['qwen3-1.7b-q4', 'qwen3-0.6b-q4']);
    });
  });

  group('what a phone can take', () {
    const small = DeviceProfile(
      totalRamGb: 4, availableRamGb: 2, cpuCores: 4,
      freeStorageGb: 10, batteryPercent: 80, thermalStatus: 0,
    );
    const big = DeviceProfile(
      totalRamGb: 8, availableRamGb: 6, cpuCores: 8,
      freeStorageGb: 12, batteryPercent: 80, thermalStatus: 0,
    );
    final plus = kModelCatalog.firstWhere((e) => e.tier == ModelTier.balanced);
    final lite = kModelCatalog.firstWhere((e) => e.tier == ModelTier.light);

    test('a small phone is told Plus needs more memory, and gets Lite', () {
      expect(DeviceProfiler.fitOf(small, plus), PackFit.needsMoreMemory);
      expect(DeviceProfiler.fitOf(small, lite), PackFit.fits);
      expect(DeviceProfiler.recommendModel(small), lite);
    });

    test('a phone short of space is told to free some, not that it is too weak', () {
      const full = DeviceProfile(
        totalRamGb: 8, availableRamGb: 6, cpuCores: 8,
        freeStorageGb: 1, batteryPercent: 80, thermalStatus: 0,
      );
      expect(DeviceProfiler.fitOf(full, plus), PackFit.needsSpace);
    });

    test('never recommends a pack it would call unfit', () {
      for (final p in [small, big]) {
        expect(DeviceProfiler.canRun(p, DeviceProfiler.recommendModel(p)), isTrue);
      }
    });
  });

  group('errors on screen', () {
    test('never carry the raw exception', () {
      final text = friendlyAiError(StateError('The selected GGUF model is missing or incomplete.'));
      expect(text.toLowerCase(), isNot(contains('gguf')));
      expect(text.toLowerCase(), isNot(contains('bad state')));
      expect(text, 'Avenza AI needs to be downloaded again.');
    });

    test('fall back to a plain sentence for anything unexpected', () {
      expect(friendlyAiError(Exception('JNI NullPointer at llama.cpp:412')),
          "Avenza AI couldn't do that just now. Please try again.");
    });
  });
}
