// The ceiling on one generation.
//
// This is the two minutes from the original complaint. It was not a slow
// answer — it was a flat `Duration(minutes: 2)` being reached on every turn,
// sized for a world where Qwen3 reasoned by default and spent most of its
// budget inside `<think>` before writing a user-visible word.
//
// Two things changed together, and neither is safe alone: the ceiling now
// derives from the token budget, and hitting it keeps whatever was decoded
// instead of discarding it. Shortening a ceiling that throws away the answer
// would only make the app fail faster.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/ai/llama_client.dart';

void main() {
  group('totalDeadlineFor', () {
    test('a greeting is not given the same ceiling as an essay', () {
      // The old flat ceiling gave "hi" the full two minutes, so a runtime that
      // stalled on a 48-token reply held the screen for as long as one that
      // stalled on a 256-token analysis.
      expect(
        AndroidLlamaClient.totalDeadlineFor(48),
        lessThan(AndroidLlamaClient.totalDeadlineFor(256)),
      );
    });

    test('a full answer is given well under the old two minutes', () {
      final full = AndroidLlamaClient.totalDeadlineFor(256);

      expect(full, lessThan(const Duration(minutes: 2)));
      expect(full, greaterThan(const Duration(seconds: 60)));
    });

    test('leaves room for a decode slower than any device is offered a model at', () {
      // The floor is below the 6 tok/s usability threshold in `device_profiler`
      // on purpose: the ceiling exists for hardware that has stalled, not for
      // hardware that is merely slow. A rep on a weak phone should get a slow
      // answer, not a truncated one.
      const budget = 256;
      final headroom = AndroidLlamaClient.totalDeadlineFor(budget);
      final atUsabilityFloor = Duration(milliseconds: (budget * 1000 / 6).round());

      expect(headroom, greaterThan(atUsabilityFloor));
    });

    test('allows time for prefill, which happens before any token exists', () {
      // A ceiling that fires during prompt ingestion leaves nothing to keep —
      // there are no tokens yet — so it must not be reachable by prefill alone.
      expect(
        AndroidLlamaClient.totalDeadlineFor(0),
        greaterThanOrEqualTo(const Duration(seconds: 10)),
      );
    });

    test('grows with the budget rather than stepping', () {
      final small = AndroidLlamaClient.totalDeadlineFor(64);
      final medium = AndroidLlamaClient.totalDeadlineFor(128);
      final large = AndroidLlamaClient.totalDeadlineFor(256);

      expect(medium - small, greaterThan(Duration.zero));
      expect(large - medium, greaterThan(medium - small));
    });
  });

  group('what survives a generation that was cut short', () {
    test('keeps the words the rep already watched appear', () {
      // The heart of the two-minute complaint. Discarding this text meant a long
      // wait ended in an error rather than in the answer that was on screen.
      final outcome = resolveGeneration(
        'Dr Rao is due a call and has not been seen since',
        stoppedEarly: true,
      );

      expect(outcome.failure, isNull);
      expect(outcome.text, startsWith('Dr Rao'));
    });

    test('an empty run that ran out of time is not blamed on the question', () {
      // Rephrasing cannot help a phone that will stall the same way again, and
      // telling a rep to rephrase sends them round the same two-minute loop.
      final outcome = resolveGeneration('', stoppedEarly: true);

      expect(outcome.failure, contains('did not finish'));
      expect(outcome.failure, isNot(contains('rephrasing')));
    });

    test('an empty run that finished normally suggests rephrasing', () {
      final outcome = resolveGeneration('', stoppedEarly: false);

      expect(outcome.failure, contains('rephrasing'));
    });

    test('a run cut off mid-reasoning is empty, not a wall of think text', () {
      // An unclosed `<think>` has no answer after it to salvage. Returning the
      // reasoning would show a rep the model talking to itself and call it an
      // answer, which is worse than saying nothing came back.
      final outcome = resolveGeneration(
        '<think>The rep is asking about coverage. I should check whether',
        stoppedEarly: true,
      );

      expect(outcome.text, isEmpty);
      expect(outcome.failure, contains('did not finish'));
    });

    test('keeps the answer when reasoning closed before the ceiling fired', () {
      final outcome = resolveGeneration(
        '<think>Checking coverage.</think>Nine doctors are overdue',
        stoppedEarly: true,
      );

      expect(outcome.text, 'Nine doctors are overdue');
      expect(outcome.failure, isNull);
    });

    test('whitespace alone is not an answer', () {
      expect(resolveGeneration(' 	 ', stoppedEarly: false).failure, isNotNull);
    });

    test('a complete run reports no failure and no truncation', () {
      final outcome = resolveGeneration('Nine doctors are overdue.', stoppedEarly: false);

      expect(outcome.failure, isNull);
      expect(outcome.text, 'Nine doctors are overdue.');
    });
  });

  group('the agent keeps the partial rather than letting it escape', () {
    // Source-level, and only for the part that cannot be reached otherwise:
    // `ask()` needs a loaded GGUF, and a test that needs a 500 MB download is a
    // test nobody runs. The decision itself is exercised above, against
    // `resolveGeneration`; what is checked here is that the decision is
    // reachable at all — an uncaught TimeoutException skips it entirely and
    // takes the answer with it.
    final agent = File('lib/features/agent/local_role_agent.dart').readAsStringSync();

    test('catches the timeout around the stream instead of after it', () {
      expect(agent, contains('} on TimeoutException {'));
      expect(agent, contains('stoppedEarly = true;'));
    });

    test('the catch wraps the loop, so chunks already written are kept', () {
      // If the try opened *inside* the loop the buffer would still be dropped:
      // the exception would leave the loop regardless.
      final tryAt = agent.indexOf('    try {');
      final loopAt = agent.indexOf('await for (final chunk in llama.chatStream');

      expect(tryAt, greaterThan(0));
      expect(tryAt, lessThan(loopAt));
    });

    test('asks resolveGeneration rather than deciding inline', () {
      expect(agent, contains('resolveGeneration(raw.toString(), stoppedEarly: stoppedEarly)'));
    });

    test('tells the screen the answer was cut short', () {
      // Without this the rep reads a sentence that stops mid-thought as the
      // model's conclusion.
      expect(agent, contains('stoppedEarly: stoppedEarly,'));

      // The controller carries it from the answer into the stored turn; the
      // view renders it, live and in history alike.
      final controller =
          File('lib/features/agent/agent_chat_controller.dart').readAsStringSync();
      final chat = File('lib/features/agent/agent_chat_view.dart').readAsStringSync();

      expect(controller, contains('stoppedEarly: answer.stoppedEarly,'),
          reason: 'the live answer must carry the flag into the stored turn');
      expect(chat, contains('turn.stoppedEarly'));
    });
  });

  group('a phone decoding entirely on CPU', () {
    // The signal `load` previously only wrote to the debug log. It matters here
    // because CPU-only is the *expected* case on this app's target hardware,
    // not a fault: Snapdragon 4xx/6xx and Dimensity 700 have no usable offload
    // path, so a ceiling calibrated for an offloaded decode would fire on every
    // real device in the fleet.
    test('is given longer before its answer is cut short', () {
      expect(
        AndroidLlamaClient.totalDeadlineFor(256, cpuOnly: true),
        greaterThan(AndroidLlamaClient.totalDeadlineFor(256)),
      );
    });

    test('still never waits longer than the flat ceiling this replaced', () {
      // The whole point was to stop a rep waiting two minutes. A low floor and
      // a large budget must not quietly reintroduce it.
      for (final budget in [256, 512, 2048]) {
        expect(
          AndroidLlamaClient.totalDeadlineFor(budget, cpuOnly: true),
          lessThanOrEqualTo(const Duration(minutes: 2)),
          reason: 'budget $budget',
        );
      }
    });

    test('gets a greeting back in well under a minute', () {
      // Small budgets must not inherit the slow floor as a long wait: "hi" on a
      // budget phone is the turn a rep judges the whole feature by.
      expect(
        AndroidLlamaClient.totalDeadlineFor(48, cpuOnly: true),
        lessThan(const Duration(seconds: 45)),
      );
    });

    test('does not keep reporting the last load once it is gone', () {
      // Source-level, and the limitation is real: observing this needs a loaded
      // GGUF, so the runtime behaviour cannot be exercised here. What is pinned
      // is that the reset sits in `_disposeController` — the one function every
      // path that drops the controller goes through. Moving it to a call site
      // is how the other path silently keeps a stale count, and `gpuLayersLoaded`
      // is public API that a settings screen may read outside a generation.
      final client = File('lib/features/ai/llama_client.dart').readAsStringSync();
      final disposeAt = client.indexOf('Future<void> _disposeController() async {');
      final resetAt = client.indexOf('_gpuLayersLoaded = null;');

      expect(disposeAt, greaterThan(0));
      expect(resetAt, greaterThan(disposeAt), reason: 'the reset left _disposeController');
    });

    test('is the assumption when nothing is loaded to ask', () {
      // `isCpuOnly` reads an unknown offload count as CPU-only. Being wrong
      // this way costs a longer ceiling on a device that did not need one; the
      // other way cuts answers short on the phones least able to afford it.
      final client = AndroidLlamaClient();

      expect(client.gpuLayersLoaded, isNull);
      expect(client.isCpuOnly, isTrue);
    });
  });

  group('the runtime is left usable after an abnormal end', () {
    // Found on a real device, and it was not a test artifact. One generation
    // that hit the deadline made every later question fail with "Already
    // generating" — permanently, until the app was restarted. A rep who asked
    // one slow question lost the agent for the rest of their day, and the
    // failure is self-sustaining because the retry never gets far enough to
    // stop anything either.
    //
    // Source-level: reproducing it needs a loaded GGUF and a generation slow
    // enough to hit the ceiling. The device spike is what caught it, and this
    // is what keeps it caught.
    final client = File('lib/features/ai/llama_client.dart').readAsStringSync();

    test('stops the runtime and waits, before releasing the lock', () {
      // `stop()` clears the plugin's generating flag only after its platform
      // round trip. Firing it unawaited released the lock first, so the next
      // question started while the flag was still set.
      expect(client, contains('await controller.stop();'));
    });

    test('does not fire the stop and walk away', () {
      expect(client, isNot(contains('unawaited(controller.stop())')));
    });

    test('the awaited stop is inside the finally, so every path reaches it', () {
      // Putting it on the deadline branch alone would leave the cancel and
      // error paths holding the flag — three ways in, one way out.
      final finallyAt = client.indexOf('        } finally {');
      final stopAt = client.indexOf('await controller.stop();');

      expect(finallyAt, greaterThan(0));
      expect(stopAt, greaterThan(finallyAt));
    });

    test('a stop that itself fails does not replace the real outcome', () {
      // The caller needs the timeout, not a stop error: one is actionable and
      // the other is noise about plumbing.
      final stopAt = client.indexOf('await controller.stop();');
      final tail = client.substring(stopAt, stopAt + 260);

      expect(tail, contains('} catch (_) {'));
    });
  });

  group('each question starts from an empty context', () {
    // Seen on a device: content from the previous generation appeared in the
    // next one's output. The plugin keeps its KV cache across generations so a
    // chat can continue, and nothing here reset it — but every caller in this
    // app sends a complete, self-contained prompt, so continuation is never
    // wanted. For an agent whose whole licence to answer rests on not inventing
    // business facts, one turn's content leaking into another is the worst
    // failure available.
    // Normalised: on a CRLF checkout the multi-line match below would miss.
    final client = File('lib/features/ai/llama_client.dart')
        .readAsStringSync()
        .replaceAll('\r\n', '\n');

    test('clears the cache before generating', () {
      expect(client, contains('await controller.clearContext();'));
    });

    test('clears it before the generation, not after', () {
      // After would leave the contaminated turn already decoded, and the clear
      // would only help the turn after that.
      final clearAt = client.indexOf('await controller.clearContext();');
      final newline = String.fromCharCode(10);
      final generateAt = client.indexOf('controller$newline              .generateChat(');

      expect(clearAt, greaterThan(0));
      expect(generateAt, greaterThan(clearAt), reason: 'clear must precede generateChat');
    });
  });

  group('the benchmark measures the runtime, not the answer', () {
    // Measured 0.00 tok/s on a real device, for every Qwen3 model — which is
    // the whole catalogue. Not a cosmetic zero: the figure is persisted and fed
    // to `recommendModel` as `measuredTokensPerSecond`, where anything under
    // the minimum demotes the device a tier. A structurally-zero benchmark
    // demoted every device, always, on evidence that never existed.
    final client = File('lib/features/ai/llama_client.dart').readAsStringSync();
    // Anchored on the implementation, not the abstract declaration: the
    // interface line comes first in the file, and slicing from there swept in
    // unrelated helpers and made the assertions below meaningless.
    final benchmark =
        client.substring(client.indexOf('Future<BenchmarkResult> benchmark({int tokens = 50}) async {'));

    test('sends the directive, so the budget is not spent on reasoning', () {
      // Without it the output is all `<think>`, `stripThinking` discards it,
      // and the measurement divides nothing by the time taken to produce it.
      expect(benchmark, contains('kNoThinkDirective'));
    });

    test('counts stream events rather than words of the stripped answer', () {
      // One event is one token whatever it contains, so this measures decode
      // speed even on a turn whose text is later thrown away. Counting words
      // undercounts by roughly a third even when it does not reach zero.
      expect(benchmark, contains('decoded += 1;'));
      expect(benchmark, isNot(contains(r"split(RegExp(r'\s+')).length")));
    });

    test('never divides by zero elapsed time', () {
      expect(benchmark, contains('clamp(1,'));
    });
  });
}
