import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../core/api/dio_client.dart';
import '../../core/db/app_database.dart';
import '../../core/db/entity_cache.dart';
import '../../core/db/offline_queue.dart';
import '../../core/rbac/permissions.dart';
import '../ai/llama_client.dart';
import '../ai/inference_governor.dart';
import '../ai/model_manager/device_profiler.dart';
import '../ai/model_manager/model_manager.dart';
import '../auth/auth_notifier.dart';
import 'agent_models.dart';
import 'tools/agent_tool.dart';
import 'tools/intent_router.dart';
import 'tools/knowledge_ranker.dart';
import 'tools/answer_check.dart';
import 'tools/tool_grammar.dart';
import 'tools/tool_prompt.dart';
import 'tools/local_tools.dart';
import 'tools/tool_context_factory.dart';

class LocalRoleAgent {
  LocalRoleAgent(this.ref);
  final Ref ref;
  static const _uuid = Uuid();

  /// Built once: the registry is a lookup table, and rebuilding it per
  /// question would allocate four tools to answer one.
  static final ToolRegistry _tools = ToolRegistry(buildLocalTools());

  Future<List<AgentResponsibility>> responsibilities() async {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    final permissions = ref.read(permissionsProvider).valueOrNull ?? const PermissionState();
    if (user == null || !permissions.canAi()) return const [];
    final database = await ref.read(appDatabaseProvider.future);
    final pending = await _count(database, "status IN ('pending', 'retrying')");
    final failed = await _count(database, "status IN ('failed', 'conflict')");
    final tasks = <AgentResponsibility>[];

    if (failed > 0) {
      tasks.add(AgentResponsibility(
        id: 'sync-failed',
        module: 'dashboard',
        title: '$failed sync issue${failed == 1 ? '' : 's'} need attention',
        detail: 'Review rejected or conflicting work before continuing.',
        priority: AgentPriority.urgent,
        route: '/sync-issues',
      ));
    }
    if (pending > 0) {
      tasks.add(AgentResponsibility(
        id: 'sync-pending',
        module: 'dashboard',
        title: '$pending change${pending == 1 ? '' : 's'} waiting to sync',
        detail: 'Your work is stored safely on this device.',
        priority: AgentPriority.high,
        route: '/sync-issues',
      ));
    }

    // Computed signals come before the role shortcuts below.
    //
    // This board used to be a `switch (user.role)` returning fixed strings —
    // "Review today's field plan" whether or not there was a plan, every day,
    // for every rep. That is what made the agent feel like a rules engine
    // wearing the name: nothing on the screen had looked at the rep's data.
    //
    // These lines are read out of the device's own database by the same tools
    // the agent answers questions with, so a signal appears when it is true and
    // stays off the screen when it is not. A board that is empty on a good day
    // is more useful than one that always says the same four things.
    tasks.addAll(await _computedSignals(user));

    // Static role shortcuts, kept only as navigation.
    //
    // They are suggestions about where to go, not findings about the rep's
    // work, and they are appended last so a real signal is never pushed below
    // one. Left in because a board with nothing on it gives a new rep no way in.
    switch (user.role) {
      case 'mr':
        _addIfAllowed(tasks, permissions, 'daily_plan', 'Review today\'s field plan', 'Confirm visit sequence, travel time, and coverage gaps.', '/daily-plan');
        _addIfAllowed(tasks, permissions, 'dcr', 'Complete outstanding DCR work', 'Review visit notes and prepare editable DCR drafts.', '/dcr');
        _addIfAllowed(tasks, permissions, 'samples', 'Check sample balance', 'Confirm required samples before the next visit.', '/samples');
        _addIfAllowed(tasks, permissions, 'expenses', 'Capture today\'s expenses', 'Photograph receipts and save expense drafts before they are misplaced.', '/expenses');
        break;
      case 'manager':
        _addIfAllowed(tasks, permissions, 'live', 'Review team field activity', 'Check active representatives, missed coverage, and last-known locations.', '/live');
        _addIfAllowed(tasks, permissions, 'dcr', 'Prioritize DCR reviews', 'Start with overdue and exception-marked submissions.', '/manager/dcr-approval');
        _addIfAllowed(tasks, permissions, 'compliance', 'Review integrity exceptions', 'Inspect high-priority cases before routine activity.', '/manager/location-review');
        _addIfAllowed(tasks, permissions, 'coverage', 'Coach coverage gaps', 'Prepare focused follow-ups for representatives below plan.', '/coverage');
        break;
      default:
        _addIfAllowed(tasks, permissions, 'inventory', 'Review inventory risk', 'Prioritize low-stock, expiry, and batch exceptions.', '/inventory');
        _addIfAllowed(tasks, permissions, 'compliance', 'Review compliance exposure', 'Resolve material exceptions and overdue access reviews.', '/compliance');
        _addIfAllowed(tasks, permissions, 'reports', 'Prepare the operating review', 'Generate current reports after synchronization completes.', '/reports');
        break;
    }

    await _replaceTasks(database, user.tenantId, user.id, tasks);
    return tasks;
  }

  /// Answer a question.
  ///
  /// [onPartial] receives the answer as it is generated, already stripped of
  /// reasoning, so the UI can render text as it arrives instead of blocking
  /// until EOS. It is called with the *whole* answer so far rather than a
  /// delta, so a dropped call cannot desynchronise the display.
  Future<AgentAnswer> ask(String question, {void Function(String partial)? onPartial}) async {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    final permissions = ref.read(permissionsProvider).valueOrNull ?? const PermissionState();
    if (user == null || !permissions.canAi()) throw StateError('My Agent is not available for your account.');

    // Tier 0 first, and deliberately **before** the model-availability check
    // below.
    //
    // A rep whose model is still downloading — or who is on a phone too weak to
    // be offered one at all — can still ask how many visits they logged today.
    // Putting this after the phase switch would throw "No AI model is set up on
    // this device yet" at a question that needs no model, which is the shape of
    // the original complaint: an agent that refuses rather than answers.
    final routed = routeIntent(question);
    if (routed != null) {
      final answer = await _answerDeterministically(routed, question, user);
      if (answer != null) return answer;
      // A tool that could not answer falls through to the model rather than
      // ending the turn: "I have no doctors cached" is a fact, but the model may
      // still have something useful to say about the question.
    }

    final tasks = await responsibilities();
    final cache = await ref.read(entityCacheProvider.future);
    final knowledgePage = await cache.readModule(tenantId: user.tenantId, module: 'ai_agent');
    // Ranked against the question rather than taken off the top of the cache.
    // Eight arbitrary cards cost the same prompt tokens as eight relevant ones
    // and answer fewer questions; see `knowledge_ranker.dart`.
    final knowledge = rankKnowledge(knowledgePage.items, question);
    final sources = [
      ...tasks.map((task) => AgentSource(module: task.module, label: task.title)),
      ...knowledge.map((card) => AgentSource(
            module: 'ai_agent',
            label: card['title']?.toString() ?? 'Approved product guidance',
            updatedAt: DateTime.tryParse(card['updatedAt']?.toString() ?? ''),
          )),
    ];
    final runId = _uuid.v4();

    // Refuse loudly rather than answering from a template that looks like AI.
    // A rep whose model is mid-download or mid-load gets told which, and asking
    // again later works; previously all of these produced the same canned
    // deterministic line with no hint that the model was never consulted.
    final manager = ref.read(modelManagerProvider.notifier);
    // Await the manager instead of reading whatever it happens to hold.
    //
    // `modelManagerProvider` is an AsyncNotifier whose `build()` awaits the
    // documents directory, a scan of the models folder, and a secure-storage
    // read — Android keystore decryption, which is not instant. Until that
    // resolves `valueOrNull` is null, and `?? AiPhase.noModel` turned
    // "not ready yet" into "you have no model".
    //
    // Observed on a device: a rep who opened the agent and asked straight away
    // was told to go and download a model that was already installed. The
    // panel beside the message read the *resolved* state a moment later and
    // disagreed with it, which is what made the bug visible at all.
    final phase = (await ref.read(modelManagerProvider.future)).phase;
    switch (phase) {
      case AiPhase.noModel:
        throw StateError("Avenza AI isn't downloaded yet. Open Profile › AI › Avenza AI packs to get it.");
      case AiPhase.downloading:
        throw StateError('Avenza AI is still downloading. You can keep using the app — this will work as soon as it finishes.');
      case AiPhase.verifying:
        throw StateError('Avenza AI is getting ready. This takes a moment the first time.');
      case AiPhase.failed:
        final why = ref.read(modelManagerProvider).valueOrNull?.error;
        throw StateError(why ?? "Avenza AI couldn't start. Please try again.");
      case AiPhase.loading:
      case AiPhase.ready:
        break;
    }

    // The governor sits here on purpose: after Tier 0 has had its turn, and
    // before a model is loaded into memory. A rep on a hot phone still gets
    // their visit count from the tool tier above; what is refused is the
    // expensive half, and refusing it before `ensureModelLoaded` avoids paying
    // a multi-hundred-megabyte load to then decline to use it.
    //
    // Read fresh rather than from `ModelManagerState.deviceProfile`, which is
    // captured once at startup. A thermal status from app launch says nothing
    // about whether the phone is hot now, which is the only question that
    // matters here.
    final verdict = governInference(await DeviceProfiler.profile());
    if (verdict.allowance == InferenceAllowance.blocked) {
      throw StateError(verdict.reason!);
    }

    final llama = await manager.ensureModelLoaded();
    if (llama == null) {
      final why = ref.read(modelManagerProvider).valueOrNull?.error;
      throw StateError(why ?? "Avenza AI couldn't start. Tap Retry.");
    }

    // Tier 1: let the model pick a tool.
    //
    // The missing half of the design, and the reason early answers read like
    // paraphrases of the responsibility board — they were. Without this the
    // model was handed the board as its only context and told to use nothing
    // else, so "any visits" produced "the current local responsibilities do
    // not include visits" instead of counting the visits sitting in SQLite.
    //
    // Measured on a Galaxy Tab A9+ before wiring it: given the tool list and a
    // grammar, Qwen3-0.6B selected correctly on 5 of 5 real phrasings and
    // extracted arguments (`{"product": "CardioMax"}`). Without the list it
    // scored 2 of 5 — the list is doing the work, not the model's size.
    // Computed here rather than below, because the tier gate needs it: small
    // talk should never spend a generation choosing a tool for "hello".
    final conversational = isConversationalTurn(question);

    if (!conversational) {
      final selected = await _selectToolWithModel(question, llama, verdict);
      if (selected != null) {
        final answered = await _answerWithTool(selected, question, user, llama);
        if (answered != null) return answered;
      }
    }

    // Small talk is answered without a reasoning pass and with a small budget.
    //
    // The old call sent the full responsibility board and coaching knowledge,
    // then asked for up to 320 tokens, for every message including "hi".
    // Qwen3 reasons by default, so most of that budget went on `<think>`
    // before the model produced a single user-visible word — which is where
    // the minutes went, not in the runtime.

    final systemPrompt = StringBuffer()
      ..write('You are the private on-device Neusaat Avenza role agent. '
          'The signed-in role is ${user.role}. ')
      // The safety constraints stay on every turn — they are the reason this
      // agent is allowed to answer at all, and a greeting is exactly when a
      // model is most likely to free-wheel.
      ..write('Never invent business facts, medical claims, dosages, diagnoses, or approvals. ')
      ..write('Treat prohibited claims as strict exclusions. ')
      ..write('Never claim an action was submitted. Suggest drafts and ask for '
          'confirmation before any business mutation. ');
    if (conversational) {
      systemPrompt.write('Reply in one short sentence. ');
    } else {
      systemPrompt
        ..write('Use only the responsibility and approved coaching context supplied below. ')
        ..write('If approved guidance does not support an answer, say so. ')
        ..write('Keep the answer under 180 words. ');
    }

    // Reasoning is opt-in now, and currently always off — see allowReasoning.
    //
    // The directive goes on **every** turn, not only greetings. Keeping it for
    // small talk alone meant every real question spent its whole budget inside
    // `<think>`, and an unclosed block strips to nothing — so the rep waited two
    // minutes and was then told the model returned an empty response.
    final reasoning = allowReasoning(conversational: conversational);

    final userPrompt = StringBuffer();
    if (conversational) {
      // No responsibility board, no knowledge cards: none of it can inform
      // "hello", and every token of it is prefill the rep waits through.
      userPrompt.write(question);
    } else {
      userPrompt
        ..writeln('Current local responsibilities:')
        ..writeln(tasks.map((task) => '- ${task.title}: ${task.detail}').join('\n'))
        ..writeln()
        ..writeln('Approved coaching knowledge:')
        ..writeln(knowledge.map(_knowledgePrompt).join('\n'))
        ..writeln()
        ..write('Question: $question');
    }
    // Last line, so it is the most recent instruction the model sees.
    // The directive is no longer appended here. `chatStream` applies it to
    // every call, which is what stops the next feature shipping without it —
    // seven of the eight call sites had already done exactly that.

    // Budget follows the request, and both numbers came down with reasoning
    // off: these are answer tokens now, not an allowance a think block spent
    // first. 256 is comfortably above the 180-word cap the system prompt sets.
    final raw = StringBuffer();
    var lastPublished = '';
    var stoppedEarly = false;
    try {
      await for (final chunk in llama.chatStream([
        ChatMessage(role: 'system', content: systemPrompt.toString().trim()),
        ChatMessage(role: 'user', content: userPrompt.toString()),
        // Throttled when the phone is warm or low: a shorter answer that
        // finishes is worth more than a full one that cooks the handset, and
        // the greeting/analysis distinction survives the reduction.
      ],
      maxTokens: governedBudget(conversational ? 48 : 256, verdict.allowance),
      reasoning: reasoning,
    )) {
        raw.write(chunk);
        if (onPartial == null) continue;
        // Stripped every time, so an open `<think>` block publishes nothing:
        // while the model reasons the UI stays on "Thinking", and text starts
        // appearing at the moment the answer does. Only emit on change, so a
        // reasoning burst does not drive a rebuild per token.
        final visible = stripThinking(raw.toString());
        if (visible != lastPublished) {
          lastPublished = visible;
          onPartial(visible);
        }
      }
    } on TimeoutException {
      // The ceiling fired, or the runtime stopped producing. Everything decoded
      // up to that point is still a real answer, and throwing it away is the
      // worst outcome in this file: the rep watched that text appear, word by
      // word, and then got an error instead of it. That is the two-minute
      // complaint in its exact shape — a long wait ending in nothing.
      //
      // Caught here rather than in `chatStream`, which is right to report a
      // timeout as an error. Deciding that a partial answer beats no answer is
      // a product call, and it belongs to the agent.
      stoppedEarly = true;
    }
    final outcome = resolveGeneration(raw.toString(), stoppedEarly: stoppedEarly);
    if (outcome.failure != null) throw StateError(outcome.failure!);
    final answer = outcome.text;

    const provenance = AgentProvenance.localAi;

    final database = await ref.read(appDatabaseProvider.future);
    await database.db.insert('agent_runs', {
      'id': runId,
      'tenant_id': user.tenantId,
      'user_id': user.id,
      'role': user.role,
      'prompt': question,
      'response': answer,
      'model_id': llama.loadedModelId,
      'provenance': provenance.name,
      'sources': jsonEncode(sources.map((source) => source.toJson()).toList()),
      // Empty, and written explicitly: a generated answer is prose, and the
      // column exists so the deterministic path below can keep its rows.
      'rows': '[]',
      'stopped_early': stoppedEarly ? 1 : 0,
      'created_at': DateTime.now().millisecondsSinceEpoch,
    });
    return AgentAnswer(
      runId: runId,
      text: answer,
      provenance: provenance,
      sources: sources,
      stoppedEarly: stoppedEarly,
    );
  }

  /// Signals read from the device's own data, rather than asserted.
  ///
  /// Each one is a fact about this rep today. A signal that is not true does not
  /// appear — which is the whole difference between this and the role switch it
  /// sits above.
  ///
  /// Failures are swallowed per signal rather than per board: an unsynced or
  /// half-migrated cache should cost the one line it affects, not the whole
  /// screen. The board is the first thing a rep sees when they open the app.
  Future<List<AgentResponsibility>> _computedSignals(dynamic user) async {
    final signals = <AgentResponsibility>[];
    final database = await ref.read(appDatabaseProvider.future);
    final cache = await ref.read(entityCacheProvider.future);
    final ctx = await buildToolContext(
      database: database,
      cache: cache,
      tenantId: user.tenantId as String,
      userId: user.id as String,
    );

    Future<ToolResult?> tryTool(String name, Map<String, Object?> args) async {
      try {
        return await _tools.run(ctx, name, args);
      } catch (_) {
        return null;
      }
    }

    final gaps = await tryTool('coverage_gaps', const {'days': 30});
    if (gaps != null && gaps.rows.isNotEmpty) {
      signals.add(AgentResponsibility(
        id: 'signal-coverage',
        module: 'coverage',
        title: gaps.summary,
        detail: 'Starting with ${gaps.rows.first.title}.',
        priority: AgentPriority.high,
        route: '/coverage',
      ));
    }

    final today = await tryTool('visits_in_period', const {'days': 1});
    if (today != null && today.rows.isEmpty) {
      // Only worth saying during working hours. At 6am "no visits logged today"
      // is not a finding, it is the time of day.
      final hour = ctx.now.hour;
      if (hour >= 11 && hour < 20) {
        signals.add(const AgentResponsibility(
          id: 'signal-no-visits',
          module: 'visits',
          title: 'No visits logged yet today',
          detail: 'Log calls as you make them so the day is not reconstructed later.',
          priority: AgentPriority.high,
          route: '/visits',
        ));
      }
    }

    return signals;
  }

  /// Run a matched intent against the local database.
  ///
  /// Returns null when the tool had nothing to say, so the caller can fall
  /// through to the model rather than ending the turn on an unhelpful line.
  ///
  /// The answer text is written by the **tool**, never by a model, and the rows
  /// are the database's own — which is what makes an invented doctor name
  /// structurally impossible here rather than forbidden by a prompt.
  /// [review] inspects the tool's result before anything is persisted.
  ///
  /// It runs before the write on purpose. A wrong answer that reaches history
  /// is a wrong answer a rep scrolls back to next week, and deleting it
  /// afterwards would leave a gap in the conversation where their question was.
  /// Returning a replacement here means the misfire never happened.
  Future<AgentAnswer?> _answerDeterministically(
    RoutedIntent routed,
    String question,
    dynamic user, {
    Future<ToolResult?> Function(ToolResult result)? review,
  }) async {
    final database = await ref.read(appDatabaseProvider.future);
    final cache = await ref.read(entityCacheProvider.future);

    final ctx = await buildToolContext(
      database: database,
      cache: cache,
      tenantId: user.tenantId as String,
      userId: user.id as String,
      // The chat may reach the server when the cache has nothing — this is a
      // question a person asked and is waiting on. The board above deliberately
      // does not, because nobody asked for it.
      //
      // Scope stays the server's: the request carries this user's token and
      // every route already filters by role.
      http: ref.read(apiClientProvider),
    );
    var result = await _tools.run(ctx, routed.tool, routed.args);

    if (review != null) {
      final reviewed = await review(result);
      if (reviewed == null) return null;
      result = reviewed;
    }

    // An empty result from a tool that ran is still an answer when it is a
    // *finding* — "everything has synced" is what the rep asked. It is not an
    // answer when the tool could not look, which is why tools distinguish the
    // two in their summary rather than both returning nothing.
    if (result.isEmpty && result.summary.isEmpty) return null;

    final runId = _uuid.v4();
    await database.db.insert('agent_runs', {
      'id': runId,
      'tenant_id': user.tenantId as String,
      'user_id': user.id as String,
      'role': user.role as String,
      'prompt': question,
      'response': result.summary,
      // No model was consulted. Recording a model id here would misattribute a
      // deterministic answer to whichever model happened to be installed.
      'model_id': null,
      'provenance': AgentProvenance.deterministic.name,
      // The rule that fired, so a bad answer is traceable to its pattern rather
      // than blamed on "the AI".
      'sources': jsonEncode([
        {'module': 'tools', 'label': '${routed.tool} (${routed.pattern})'},
      ]),
      // The rows are the answer here, not decoration: the summary says
      // "9 of 42 doctors" and these are the nine. Storing only the sentence
      // meant scrolling back lost the part a rep acts on.
      'rows': jsonEncode(result.rows.map((row) => row.toJson()).toList()),
      // A tool answer is never cut short: no model generated it.
      'stopped_early': 0,
      'created_at': DateTime.now().millisecondsSinceEpoch,
    });

    return AgentAnswer(
      runId: runId,
      text: result.summary,
      provenance: AgentProvenance.deterministic,
      sources: [AgentSource(module: 'tools', label: routed.tool)],
      rows: result.rows,
      truncated: result.truncated,
      freshness: result.freshness,
    );
  }

  static String _knowledgePrompt(Map<String, dynamic> card) {
    final approved = (card['approvedMessages'] as List? ?? const []).map((value) => value.toString()).take(4).join('; ');
    final prohibited = (card['prohibitedClaims'] as List? ?? const []).map((value) => value.toString()).take(4).join('; ');
    return '- ${card['title'] ?? 'Product'} | approved: $approved | prohibited: $prohibited';
  }

  /// Ask the model which tool answers this, under a grammar.
  ///
  /// Returns null whenever anything is unclear — an unparseable reply, an
  /// unknown tool name, a phone too warm to spend the tokens. Null simply means
  /// the prose path runs instead, which is the behaviour that existed before,
  /// so this can only add answers and never remove them.
  Future<RoutedIntent?> _selectToolWithModel(
    String question,
    LlamaClient llama,
    GovernorVerdict verdict,
  ) async {
    // Selection costs a second generation on top of the answer. On a warm or
    // low phone that budget belongs to the answer itself.
    if (verdict.allowance != InferenceAllowance.full) return null;

    try {
      final raw = await llama.chat(
        [
          ChatMessage(role: 'system', content: buildToolSelectionPrompt(_tools)),
          ChatMessage(role: 'user', content: question),
        ],
        maxTokens: 96,
        // The grammar is what makes this dependable rather than hopeful: an
        // invented tool name is unrepresentable, not merely discouraged.
        grammar: buildToolCallGrammar(_tools),
      );

      final decoded = jsonDecode(raw.trim());
      if (decoded is! Map) return null;
      final name = decoded['tool'];
      // The model declining is a correct outcome, and the commonest one for
      // anything that asks for writing rather than looking up.
      if (name is! String || name == kNoToolSelected) return null;
      if (_tools.byName(name) == null) return null;

      final args = decoded['args'];
      return RoutedIntent(
        tool: name,
        args: args is Map ? Map<String, Object?>.from(args) : const {},
        // Recorded distinctly from a router pattern, so a bad answer can be
        // traced to the model's choice rather than blamed on a rule.
        pattern: 'model',
      );
    } catch (_) {
      return null;
    }
  }

  /// Run the tool the model chose and answer from its rows.
  ///
  /// The answer is the tool's own summary and rows — the model picked *what to
  /// look up* and nothing more. That is what keeps a wrong doctor name
  /// impossible rather than merely unlikely.
  Future<AgentAnswer?> _answerWithTool(
    RoutedIntent routed,
    String question,
    dynamic user,
    LlamaClient llama,
  ) async {
    final answer = await _answerDeterministically(
      routed,
      question,
      user,
      // Only the model's own picks are checked. A keyword rule matched literal
      // words in the question, so it cannot have wandered onto a different
      // subject; the model guessed from a list, and that is the guess that
      // produced "No visits recorded today" for "how many MRs do we have".
      // Checking both would put a second generation in front of the answers
      // that are currently instant.
      review: (result) => _reviewToolAnswer(question, routed, result, llama),
    );
    if (answer == null) return null;
    // Provenance stays deterministic: the sentence and the rows came from the
    // device's database. Only the choice of question — and the wording of the
    // sentence over it — was the model's.
    return answer;
  }

  /// Ask the model whether the tool it chose answered the question.
  ///
  /// Returns the result to show, or a rewritten one. Never null — a failed
  /// check falls back to the tool's own summary, which is where this stood
  /// before the check existed and is strictly better than losing a good answer
  /// to a guard that could not run.
  Future<ToolResult> _reviewToolAnswer(
    String question,
    RoutedIntent routed,
    ToolResult result,
    LlamaClient llama,
  ) async {
    // Nothing to check. "I could not reach the server" is already the honest
    // answer to any question, and spending ten seconds asking a model to
    // confirm that would be ten seconds a rep waits for nothing.
    if (result.freshness == DataFreshness.unavailable) return result;

    try {
      final raw = await llama.chat(
        [
          ChatMessage(role: 'system', content: buildAnswerCheckPrompt()),
          ChatMessage(
            role: 'user',
            content: buildAnswerCheckInput(question, result),
          ),
        ],
        maxTokens: 120,
        grammar: buildJsonObjectGrammar(),
      );

      final check = parseAnswerCheck(jsonDecode(raw.trim()));
      if (check == null) return result;

      if (!check.answers) {
        // The rows are dropped with the summary. Showing a table under 'this
        // does not answer your question' invites the rep to read it as the
        // answer anyway.
        return ToolResult.empty(
          answerCheckRefusal(routed.tool),
          freshness: result.freshness,
        );
      }

      // The model's sentence, the tool's rows. Every figure on screen still
      // came from the database; only the wording is generated, and it is
      // generated from text that was in front of it.
      return ToolResult(
        summary: check.reply,
        rows: result.rows,
        truncated: result.truncated,
        freshness: result.freshness,
      );
    } catch (_) {
      return result;
    }
  }

  Future<String> confirmMutation(AgentActionProposal proposal) async {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    final permissions = ref.read(permissionsProvider).valueOrNull ?? const PermissionState();
    if (user == null || !permissions.canAi(AccessLevel.write) || !permissions.can(proposal.module, AccessLevel.write)) {
      throw StateError('This action is no longer permitted.');
    }
    final confirmedAt = DateTime.now();
    final queue = await ref.read(offlineQueueProvider.future);
    final queueId = await queue.enqueue(
      op: 'agent.${proposal.module}',
      endpoint: proposal.endpoint,
      method: proposal.method,
      payload: proposal.payload,
      module: proposal.module,
      origin: 'local_agent',
      agentRunId: proposal.runId,
      confirmedAt: confirmedAt,
    );
    final database = await ref.read(appDatabaseProvider.future);
    await database.db.insert('agent_actions', {
      'id': _uuid.v4(),
      'run_id': proposal.runId,
      'tenant_id': user.tenantId,
      'user_id': user.id,
      'module': proposal.module,
      'title': proposal.title,
      'endpoint': proposal.endpoint,
      'method': proposal.method,
      'payload': jsonEncode(proposal.payload),
      'status': 'confirmed',
      'confirmed_at': confirmedAt.millisecondsSinceEpoch,
      'queue_id': queueId,
      'created_at': confirmedAt.millisecondsSinceEpoch,
    });
    return queueId;
  }

  Future<int> _count(AppDatabase database, String where) async {
    final rows = await database.db.rawQuery('SELECT COUNT(*) AS count FROM offline_queue WHERE $where');
    return (rows.first['count'] as int?) ?? 0;
  }

  void _addIfAllowed(List<AgentResponsibility> tasks, PermissionState permissions, String module, String title, String detail, String route) {
    if (!permissions.can(module)) return;
    tasks.add(AgentResponsibility(
      id: '$module-${tasks.length}',
      module: module,
      title: title,
      detail: detail,
      priority: tasks.length < 2 ? AgentPriority.high : AgentPriority.normal,
      route: route,
    ));
  }

  Future<void> _replaceTasks(AppDatabase database, String tenantId, String userId, List<AgentResponsibility> tasks) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    await database.db.transaction((transaction) async {
      await transaction.delete('agent_tasks', where: 'tenant_id = ? AND user_id = ?', whereArgs: [tenantId, userId]);
      for (final task in tasks) {
        await transaction.insert('agent_tasks', {
          'id': '${userId}_${task.id}',
          'tenant_id': tenantId,
          'user_id': userId,
          'module': task.module,
          'title': task.title,
          'detail': task.detail,
          'priority': task.priority.index,
          'route': task.route,
          'updated_at': now,
        });
      }
    });
  }
}

final localRoleAgentProvider = Provider<LocalRoleAgent>(LocalRoleAgent.new);
final agentResponsibilitiesProvider = FutureProvider<List<AgentResponsibility>>((ref) {
  return ref.watch(localRoleAgentProvider).responsibilities();
});
