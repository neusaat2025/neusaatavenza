import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:llama_flutter_android/llama_flutter_android.dart' as native;

import '../agent/tools/tool_grammar.dart';
import 'package:synchronized/synchronized.dart';

import 'ai_trace.dart';

class ChatMessage {
  const ChatMessage({required this.role, required this.content});
  final String role;
  final String content;
}

enum LocalAiRuntimeState { unavailable, loading, ready, busy, failed }

class BenchmarkResult {
  const BenchmarkResult({required this.tokensPerSecond, required this.totalMs, required this.tokens});
  final double tokensPerSecond;
  final int totalMs;
  final int tokens;

  String get tier {
    if (tokensPerSecond >= 12) return 'Excellent';
    if (tokensPerSecond >= 6) return 'Good';
    return 'Slow';
  }
}

abstract class LlamaClient {
  bool get isLoaded;
  String? get loadedModelId;
  LocalAiRuntimeState get runtimeState;

  /// How many transformer layers were offloaded to the GPU by the load that is
  /// currently in memory. Null when nothing is loaded.
  ///
  /// Distinct from "the device has a GPU". `detectGpu` reporting an Adreno 619
  /// says the hardware exists; this says whether any of it was used, which is
  /// the only version of the question that changes what a rep experiences.
  int? get gpuLayersLoaded;

  /// Decoding entirely on CPU.
  ///
  /// The expected case on the hardware this app targets — Snapdragon 4xx/6xx
  /// and Dimensity 700 have no usable offload path, so this is a property of
  /// the device rather than a fault to be corrected.
  bool get isCpuOnly;

  Future<void> load(String modelId, String modelPath, {int contextSize = 4096});
  Future<void> unload();
  Future<void> cancel();
  Future<String> generate(String prompt, {int maxTokens = 512});
  Future<String> chat(List<ChatMessage> messages, {int maxTokens = 512, String? grammar, bool reasoning = false});

  /// Tokens as the model produces them.
  ///
  /// This is what the UI should consume. [chat] is the same generation with the
  /// stream collected, kept for callers that genuinely need the whole string
  /// (JSON extraction) and cannot show partial output.
  ///
  /// [grammar] is GBNF. When supplied, the runtime masks every token the
  /// grammar forbids *before* sampling, so output that does not match is not
  /// merely unlikely — it cannot be produced. That is what makes structured
  /// output from a small model dependable: JSON validity stops being a failure
  /// mode and only semantic errors remain.
  ///
  /// [reasoning] is **off by default and applied here**, not by the caller.
  /// Seven of the eight call sites in this app forgot the directive when it was
  /// each caller's job, and the failure is silent: the model spends its whole
  /// budget inside `<think>`, the block never closes, and the caller receives an
  /// empty string it then treats as 'the model had nothing to say'.
  Stream<String> chatStream(
    List<ChatMessage> messages, {
    int maxTokens = 512,
    String? grammar,
    bool reasoning = false,
  });
  Future<BenchmarkResult> benchmark({int tokens = 50});
}

/// Qwen3's reasoning block, and how to keep it out of the product.
///
/// Qwen3 is a hybrid-reasoning model: **thinking is on by default**, so it
/// emits `<think> … </think>` before the answer. That is why the agent showed
/// raw reasoning, and it is the main reason a two-word greeting took minutes —
/// the reasoning pass consumed most of a 320-token budget before the model
/// wrote a single user-visible word.
///
/// The supported switch is the `/no_think` soft directive Qwen3 was trained
/// on. It is used rather than editing the prompt template because this
/// plugin formats chat with its own hand-written ChatML builder
/// (`ChatTemplates.kt`) instead of the GGUF's embedded Jinja template — so
/// Qwen3's official `enable_thinking=false` path, which pre-fills an empty
/// think block, never executes here and cannot be reached from Dart.
const String kNoThinkDirective = '/no_think';

/// Attach the directive to a conversation, once.
///
/// Appended to the **last user message**, because that is the most recent
/// instruction the model sees and Qwen3 weights it accordingly — a directive in
/// the system prompt is routinely ignored by a 0.6B once the user turn is long.
///
/// Idempotent, so a caller that already added it (the agent did, before this
/// moved here) does not end up sending it twice, which reads to the model as
/// emphasis and occasionally as literal text to echo.
///
/// Returns the list unchanged when there is no user turn to attach to; a
/// system-only conversation is not something this app sends, and inventing a
/// user message to carry a directive would change what the model is answering.
List<ChatMessage> withNoThink(List<ChatMessage> messages) {
  final lastUser = messages.lastIndexWhere((m) => m.role == 'user');
  if (lastUser < 0) return messages;
  final message = messages[lastUser];
  if (message.content.contains(kNoThinkDirective)) return messages;

  return [
    ...messages.take(lastUser),
    ChatMessage(role: message.role, content: '${message.content}\n$kNoThinkDirective'),
    ...messages.skip(lastUser + 1),
  ];
}

/// Whether a turn should be allowed a reasoning pass.
///
/// **Reasoning is off by default on this hardware, and that is a reversal.**
/// The previous rule kept thinking for anything that was not recognisably small
/// talk — which made the common case the slow case, and measurement showed the
/// cost is not merely latency:
///
/// A Qwen3 reasoning block routinely runs past the 320-token answer budget. When
/// it does, the block never closes, [stripThinking] correctly discards
/// everything from the unclosed `<think>` onward, and the caller is left with an
/// empty string — which surfaces as *"The AI model returned an empty response"*.
/// So a real question did not just take two minutes. It took two minutes **and
/// then failed**, having spent the entire budget on reasoning the user never
/// sees.
///
/// A 0.6–1.7B model's reasoning is also of limited worth. Trading it for an
/// answer that arrives is the right side of that bargain until a device is
/// measured to be fast enough to afford it — which is what [allowReasoning]
/// exists to switch back on.
///
/// Kept as a named predicate rather than deleted: the distinction still drives
/// the token budget and whether retrieved context is worth prefilling.
bool isConversationalTurn(String message) {
  final text = message.trim().toLowerCase();
  if (text.isEmpty) return true;
  // A long message is not small talk whatever it contains.
  if (text.split(RegExp(r'\s+')).length > 6) return false;
  const openers = {
    'hi', 'hii', 'hey', 'hello', 'yo', 'hiya',
    'good morning', 'good afternoon', 'good evening', 'gm',
    'thanks', 'thank you', 'thankyou', 'ok', 'okay', 'cool', 'great',
    'bye', 'goodbye', 'see you', 'who are you', 'what can you do',
    'what can you help me with', 'help', 'test', 'testing',
  };
  final stripped = text.replaceAll(RegExp(r'[^a-z ]'), '').trim();
  return openers.contains(stripped);
}

/// Whether reasoning is worth its cost on this device, for this turn.
///
/// Currently always false: see the note on [isConversationalTurn]. It is a
/// function rather than a constant so the decision has one place to live when
/// device measurement can inform it — a phone benchmarked above roughly 15
/// tok/s could afford reasoning on analytical turns, where a 4 tok/s phone
/// never can.
bool allowReasoning({required bool conversational, double? measuredTokensPerSecond}) {
  if (conversational) return false;
  // Deliberately conservative until real mid-range numbers exist. Every device
  // benchmarked publicly for these models is a flagship, so there is no
  // published figure for the hardware this app actually runs on.
  return false;
}

/// Remove `<think> … </think>` from model output.
///
/// A safety net, not the primary control — `/no_think` should stop the block
/// being produced. This exists because the UI must never show reasoning even
/// when thinking is deliberately on for an analytical question, and because a
/// truncated generation can leave an unclosed `<think>` with no matching tag.
String stripThinking(String raw) {
  var text = raw;
  // Closed blocks, including across newlines.
  text = text.replaceAll(RegExp(r'<think>[\s\S]*?</think>', caseSensitive: false), '');
  // Unclosed block — the budget ran out mid-reasoning. Everything from the
  // opening tag on is reasoning, so there is no answer to salvage after it.
  final unclosed = RegExp(r'<think>', caseSensitive: false).firstMatch(text);
  if (unclosed != null) text = text.substring(0, unclosed.start);
  // A stray closing tag means the opener was consumed by the template.
  text = text.replaceAll(RegExp(r'</think>', caseSensitive: false), '');
  return text.trim();
}

/// What a generation is worth showing, after it may have been cut short.
///
/// Pulled out of the agent so the decision is testable on its own: `ask()`
/// needs a loaded GGUF, and a test that needs a 500 MB download is a test
/// nobody runs.
///
/// [failure] carries the message rather than throwing, so the caller owns the
/// error type and this stays a pure function.
typedef GenerationOutcome = ({String text, String? failure});

/// Decide between an answer, a short answer, and a failure.
///
/// The rule that matters: **a generation stopped by the time ceiling still
/// counts as an answer.** Discarding it was the worst part of the two-minute
/// complaint — the rep watched text appear word by word for the whole wait and
/// was then shown an error instead of it.
///
/// Empty is still a failure, and the two ways of being empty get two different
/// messages because they need two different actions from the rep. A model that
/// answered with nothing may answer a rephrased question; a phone that ran out
/// of time will do the same thing again to the same question, and only a
/// shorter one helps.
GenerationOutcome resolveGeneration(String raw, {required bool stoppedEarly}) {
  // Stripped first: a run cut off mid-reasoning is all `<think>` and nothing
  // else, so it is empty *after* stripping even though `raw` is not.
  final text = stripThinking(raw);
  if (text.isNotEmpty) return (text: text, failure: null);
  return (
    text: '',
    failure: stoppedEarly
        ? 'This phone did not finish the answer in time. A shorter question usually works.'
        : 'Avenza AI gave an empty answer. Try rephrasing your question.',
  );
}

/// A raw token stream, turned into text that is safe to put on screen.
///
/// Stripping cannot be done per chunk: a `<think>` block spans many tokens, so
/// any single chunk looks like ordinary text. The only correct approach is to
/// keep the raw text and re-strip the whole of it each time, which is what this
/// does.
///
/// **Each event is the complete visible answer so far, not a delta.** Consumers
/// assign rather than append. That is the opposite of the usual streaming
/// contract and it is deliberate: appending deltas is what made the explain
/// sheet render the model's raw reasoning to a rep, because it accumulated
/// chunks that had never been stripped at all.
///
/// Nothing is emitted while the model is still reasoning — the stripped text is
/// empty — so a UI can hold a 'Thinking' state and switch to live text at the
/// first real word.
Stream<String> visibleStream(Stream<String> raw) async* {
  final buffer = StringBuffer();
  var published = '';
  await for (final chunk in raw) {
    buffer.write(chunk);
    final visible = stripThinking(buffer.toString());
    // Only on change, so a long reasoning burst does not drive one rebuild per
    // token for text that has not moved.
    if (visible != published) {
      published = visible;
      yield visible;
    }
  }
}

/// Android-only, in-process llama.cpp runtime. It never sends prompts or
/// generated content over the network.
class AndroidLlamaClient implements LlamaClient {
  final Lock _lock = Lock();

  /// Set by [cancel]; checked between chunks so a stop takes effect at the
  /// next token rather than only after the whole generation.
  bool _cancelled = false;
  native.LlamaController? _controller;
  String? _loadedModelId;
  int? _gpuLayersLoaded;
  LocalAiRuntimeState _state = Platform.isAndroid ? LocalAiRuntimeState.unavailable : LocalAiRuntimeState.unavailable;

  @override
  bool get isLoaded => _state == LocalAiRuntimeState.ready || _state == LocalAiRuntimeState.busy;

  @override
  String? get loadedModelId => _loadedModelId;

  @override
  int? get gpuLayersLoaded => _gpuLayersLoaded;

  @override
  // Unknown counts as CPU-only. Being wrong in this direction costs a slightly
  // longer ceiling on a device that did not need one; the other direction cuts
  // answers short on the devices least able to afford it.
  bool get isCpuOnly => (_gpuLayersLoaded ?? 0) == 0;

  @override
  LocalAiRuntimeState get runtimeState => _state;

  @override
  Future<void> load(String modelId, String modelPath, {int contextSize = 4096}) async {
    if (!Platform.isAndroid) throw UnsupportedError('Avenza AI works on Android phones only.');
    final file = File(modelPath);
    if (!await file.exists() || await file.length() < 1024 * 1024) {
      throw StateError('Avenza AI needs to be downloaded again.');
    }
    await _lock.synchronized(() async {
      _state = LocalAiRuntimeState.loading;
      try {
        await _disposeController();
        final controller = native.LlamaController();
        final gpu = await controller.detectGpu();
        final threads = Platform.numberOfProcessors.clamp(2, 8).toInt();
        final gpuLayers = gpu.recommendedGpuLayers;

        // Log what was actually requested, not what was detected.
        //
        // "Adreno 619 detected, hasCompute=1" says the *device* has a GPU; it
        // says nothing about whether any layer was offloaded.
        // `recommendedGpuLayers` is computed from free RAM and device-local
        // memory and legitimately returns 0 on a phone the plugin considers
        // too tight — in which case inference is entirely on CPU and no amount
        // of sampler tuning will help. Without this line that case is
        // indistinguishable from a working GPU path.
        final stopwatch = Stopwatch()..start();
        await controller.loadModel(
          modelPath: modelPath,
          threads: threads,
          contextSize: contextSize,
          gpuLayers: gpuLayers,
        );
        stopwatch.stop();
        // Recorded, not only logged. Until now this was a debug line and
        // nothing could read it, so the single fact that best predicts how this
        // phone will perform was invisible to every layer above.
        _gpuLayersLoaded = gpuLayers;
        debugPrint(
          'ai/load model=$modelId vulkan=${gpu.vulkanSupported} gpu=${gpu.gpuName} '
          'gpuLayers=$gpuLayers threads=$threads ctx=$contextSize '
          'freeRam=${gpu.freeRamBytes} vram=${gpu.deviceLocalMemoryBytes} '
          'loadMs=${stopwatch.elapsedMilliseconds}'
          '${gpuLayers == 0 ? '  << CPU-ONLY: no layers offloaded' : ''}',
        );
        _controller = controller;
        _loadedModelId = modelId;
        _state = LocalAiRuntimeState.ready;
      } catch (_) {
        _loadedModelId = null;
        _state = LocalAiRuntimeState.failed;
        await _disposeController();
        rethrow;
      }
    });
  }

  @override
  Future<void> unload() => _lock.synchronized(() async {
        await _disposeController();
        _loadedModelId = null;
        _state = LocalAiRuntimeState.unavailable;
      });

  Future<void> _disposeController() async {
    final controller = _controller;
    _controller = null;
    // Cleared here rather than at each call site, because every path that drops
    // the controller comes through this one. A stale layer count would report
    // the *previous* model's offload for the next load, and would keep
    // answering the question after nothing is loaded at all.
    _gpuLayersLoaded = null;
    if (controller != null) await controller.dispose();
  }

  @override
  Future<void> cancel() async {
    _cancelled = true;
    await _controller?.stop();
  }

  @override
  Future<String> generate(String prompt, {int maxTokens = 512}) {
    return chat([ChatMessage(role: 'user', content: prompt)], maxTokens: maxTokens);
  }

  @override
  Future<String> chat(List<ChatMessage> messages, {int maxTokens = 512, String? grammar, bool reasoning = false}) async {
    final buffer = StringBuffer();
    await for (final chunk in chatStream(messages, maxTokens: maxTokens, grammar: grammar, reasoning: reasoning)) {
      buffer.write(chunk);
    }
    return stripThinking(buffer.toString());
  }

  /// The single generation path. [chat] is this, collected.
  ///
  /// Previously `chat` called `.forEach()` on the native stream, so tokens were
  /// produced one at a time and then thrown into a buffer the caller only saw
  /// at EOS. The runtime was streaming the whole time; nothing downstream was
  /// listening. That alone is the difference between "first words in about a
  /// second" and "a blank screen until the last token".
  ///
  /// Not an `async*` generator: the whole generation must hold `_lock` (one
  /// llama.cpp context, two concurrent decodes would corrupt it), and a
  /// generator's body is suspended between yields, so it cannot hold a lock
  /// across them. Driving a controller from inside `synchronized` does.
  @override
  Stream<String> chatStream(
    List<ChatMessage> messages, {
    int maxTokens = 512,
    String? grammar,
    bool reasoning = false,
  }) {
    // Applied once, here, so a new feature cannot ship without it.
    final prepared = reasoning ? messages : withNoThink(messages);
    final out = StreamController<String>();

    Future<void> run() async {
      final trace = AiTrace('chat');
      trace.promptBuilt();
      var outcome = 'ok';

      await _lock.synchronized(() async {
        final controller = _controller;
        if (controller == null || !isLoaded) {
          outcome = 'no_model';
          out.addError(StateError('Avenza AI is not ready yet.'));
          return;
        }
        _state = LocalAiRuntimeState.busy;
        trace.generationRequested();
        try {
          // Start from an empty KV cache, every time.
          //
          // The plugin keeps `g_n_past` across generations so a chat can
          // continue, and nothing here was resetting it. Every caller in this
          // app sends a complete, self-contained prompt — system plus one user
          // message, never an assistant turn — so continuation is never wanted
          // and always harmful.
          //
          // Seen on a device: a rep's previous answer bled into the next one's
          // output, which for an agent that must not invent business facts is
          // the worst failure available. The second cost is quieter — the
          // window fills with dead turns until real context is squeezed out,
          // and on a 2048-token model that takes only a few questions.
          await controller.clearContext();

          final stream = controller
              .generateChat(
                messages: prepared
                    .map((m) => native.ChatMessage(role: m.role, content: m.content))
                    .toList(),
                maxTokens: maxTokens,
                temperature: 0.2,
                topP: 0.9,
                topK: 40,
                repeatPenalty: 1.12,
                presencePenalty: 0.1,
                seed: 42,
                grammar: grammar,
              )
              // Inter-event: catches a runtime that has stopped producing.
              //
              // No stop here. `onTimeout` is synchronous and cannot await one,
              // and an unawaited stop is precisely the bug the `finally` below
              // exists to prevent — it returns before the plugin has cleared
              // its generating flag. The error raised here reaches the `catch`,
              // which marks the outcome abnormal, which makes `finally` stop
              // the runtime properly.
              .timeout(const Duration(seconds: 30), onTimeout: (sink) {
                sink.addError(TimeoutException('Avenza AI stopped responding.'));
                sink.close();
              });

          // Total deadline, which the inter-event timeout cannot give: it
          // resets on every token, so a slow-but-steady decode ran unbounded
          // and the user waited with no ceiling at all.
          final deadline = DateTime.now().add(
            totalDeadlineFor(maxTokens, cpuOnly: isCpuOnly),
          );

          await for (final chunk in stream) {
            if (_cancelled) {
              outcome = 'cancelled';
              break;
            }
            if (DateTime.now().isAfter(deadline)) {
              outcome = 'deadline';
              out.addError(TimeoutException('The response took too long and was stopped.'));
              break;
            }
            trace.tokenReceived(chunk);
            out.add(chunk);
          }
        } catch (error, stack) {
          outcome = 'error:${error.runtimeType}';
          out.addError(error, stack);
        } finally {
          // Stop the runtime and **wait for it**, before the lock is released.
          //
          // Found on a device, and it was not a test artifact: one generation
          // that hit the deadline made every later question fail with "Already
          // generating", permanently, until the app was restarted. A rep who
          // asked one slow question lost the agent for the rest of their day.
          //
          // The cause is that the plugin clears its `_isGenerating` flag only
          // after `stop()` completes its platform round trip. Firing it and
          // returning released this lock first, so the next question started
          // while the flag was still set — and that failure is self-sustaining,
          // because the retry never gets far enough to stop anything either.
          //
          // Only on an abnormal end: a generation that finished on its own has
          // already delivered `onDone`, and stopping an idle runtime is a
          // wasted platform call on the hot path.
          if (outcome != 'ok') {
            try {
              await controller.stop();
            } catch (_) {
              // Best effort. A stop that fails must not replace the real
              // outcome — the caller needs the timeout, not a stop error.
            }
          }
          _cancelled = false;
          if (_controller != null) _state = LocalAiRuntimeState.ready;
        }
      });

      trace.finished(outcome: outcome);
      trace.log();
    }

    out.onListen = () => unawaited(run().whenComplete(out.close));
    return out.stream;
  }

  /// Hard ceiling on one generation, sized to what was actually asked for.
  ///
  /// This was a flat two minutes, and two minutes was the number the original
  /// complaint described: not a slow answer, but the ceiling being reached on
  /// every turn. It was sized for a world where Qwen3 reasoned by default and
  /// spent most of its budget inside `<think>` before writing a user-visible
  /// word. With reasoning off that budget is answer tokens, and a ceiling that
  /// no longer corresponds to any real generation is just a long wait.
  ///
  /// Derived from the budget instead, at a floor of [_deadlineFloorTokensPerSecond].
  /// That floor is deliberately below the 6 tok/s a device needs to be offered a
  /// model at all: the ceiling should fire for hardware that has genuinely
  /// stalled, not for hardware that is merely slow. A 48-token greeting gets
  /// ~24 s and a 256-token answer ~76 s, against 120 s for both before.
  ///
  /// Firing this is no longer a failure, which is what allows it to be tight:
  /// the agent keeps whatever was decoded and presents it as an answer that
  /// stopped early. Shortening it costs a shorter answer, not a lost one.
  @visibleForTesting
  static Duration totalDeadlineFor(int maxTokens, {bool cpuOnly = false}) {
    final floor = cpuOnly
        ? _deadlineFloorCpuOnlyTokensPerSecond
        : _deadlineFloorTokensPerSecond;
    final derived = Duration(
      milliseconds: _deadlinePrefillAllowance.inMilliseconds +
          (maxTokens * 1000 / floor).round(),
    );
    // Never worse than the flat ceiling this replaced. The CPU-only floor is
    // low enough that a large budget would otherwise compute a longer wait than
    // the two minutes that prompted all of this.
    return derived > _deadlineCeiling ? _deadlineCeiling : derived;
  }

  /// Decode speed below which a device is treated as stalled rather than slow.
  static const double _deadlineFloorTokensPerSecond = 4;

  /// The same, for a load with no layers offloaded to the GPU.
  ///
  /// This is the signal `load` used to only write to the debug log. It matters
  /// here because CPU-only is the *expected* case on the hardware this app
  /// targets — Snapdragon 4xx/6xx and Dimensity 700 have no usable offload
  /// path — so a floor calibrated for an offloaded decode would fire the
  /// ceiling routinely on every real device, truncating answers on exactly the
  /// phones least able to spare a second attempt.
  ///
  /// It is deliberately not used to demote the model. CPU-only describes almost
  /// the whole target fleet, and with a two-model catalogue "demote on CPU-only"
  /// means "everyone gets the 0.6B", which is a product decision rather than a
  /// response to a signal.
  static const double _deadlineFloorCpuOnlyTokensPerSecond = 2.5;

  /// Nothing waits longer than the flat ceiling that was here before.
  static const _deadlineCeiling = Duration(minutes: 2);

  /// Room for prompt ingestion, which happens before the first token and scales
  /// with the prompt rather than the budget. Generous, because a rep whose
  /// prefill is slow still gets an answer; one whose ceiling fired during
  /// prefill gets nothing at all, there being no tokens yet to keep.
  static const _deadlinePrefillAllowance = Duration(seconds: 12);

  @override
  /// Measure decode speed on this device.
  ///
  /// Two things here were wrong, and together they made the result
  /// **structurally always zero** on every Qwen3 model — which is the whole
  /// catalogue. A device measured on real hardware reported `0.00 tok/s`.
  ///
  /// That is not a cosmetic zero. The figure is persisted and handed to
  /// `DeviceProfiler.recommendModel` as `measuredTokensPerSecond`, where any
  /// value below `minimumTokensPerSecond` demotes the device a tier. A
  /// permanently-zero benchmark therefore demoted **every** device, always, on
  /// evidence that never existed.
  ///
  /// The causes:
  ///
  ///  * No `/no_think`, so the model spent the whole budget inside `<think>`,
  ///    `stripThinking` discarded it, and the measurement divided nothing by
  ///    the time it took to produce nothing.
  ///  * Counting whitespace-separated **words** of the stripped answer, which
  ///    undercounts tokens by roughly a third even when it does not hit zero,
  ///    and cannot see reasoning tokens the runtime genuinely decoded.
  ///
  /// Counting stream events instead makes this a measurement of the runtime
  /// rather than of the answer: one event is one token, whatever it contains.
  @override
  Future<BenchmarkResult> benchmark({int tokens = 50}) async {
    final stopwatch = Stopwatch()..start();
    var decoded = 0;
    await for (final _ in chatStream(
      [
        const ChatMessage(
          role: 'user',
          content: 'Summarize a successful doctor visit in one sentence.\n$kNoThinkDirective',
        ),
      ],
      maxTokens: tokens,
    )) {
      decoded += 1;
    }
    stopwatch.stop();

    final elapsed = stopwatch.elapsedMilliseconds.clamp(1, 1 << 30);
    return BenchmarkResult(
      tokensPerSecond: decoded * 1000 / elapsed,
      totalMs: elapsed,
      tokens: decoded,
    );
  }
}

/// Ask the model for a JSON object.
///
/// Every structured AI feature in the app goes through here: the daily brief,
/// visit prep, the visit outcome sheet, expense classification, voice notes and
/// meeting summaries. So a fault here is six faults.
///
/// Constrained by a grammar rather than by asking nicely. Previously this told
/// the model to reply in JSON and then scraped braces out of whatever prose came
/// back — which works until it does not, and when it does not the caller gets
/// null and silently serves a hand-written default the rep cannot tell apart
/// from a real answer. Under the grammar the runtime cannot emit anything that
/// is not a JSON object.
///
/// Set [constrain] to false only for a model known to reject the grammar; the
/// unconstrained path is the old behaviour and its failure is invisible.
Future<Map<String, dynamic>?> requestJson(
  LlamaClient client, {
  required String system,
  required String user,
  int maxTokens = 512,
  bool constrain = true,
}) async {
  final raw = await client.chat(
    [ChatMessage(role: 'system', content: system), ChatMessage(role: 'user', content: user)],
    maxTokens: maxTokens,
    grammar: constrain ? buildJsonObjectGrammar() : null,
  );
  // Still parsed defensively. The grammar guarantees the *shape*; it says
  // nothing about whether the keys are the ones the caller asked for.
  return _extractJson(raw);
}

Map<String, dynamic>? _extractJson(String raw) {
  if (raw.trim().isEmpty) return null;
  final candidates = <String>[raw];
  final firstBrace = raw.indexOf('{');
  final lastBrace = raw.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.add(raw.substring(firstBrace, lastBrace + 1));
  for (final candidate in candidates) {
    try {
      final value = jsonDecode(candidate);
      if (value is Map<String, dynamic>) return value;
    } catch (_) {}
  }
  return null;
}

final llamaClientProvider = Provider<LlamaClient>((ref) {
  final client = AndroidLlamaClient();
  ref.onDispose(() => unawaited(client.unload()));
  return client;
});
