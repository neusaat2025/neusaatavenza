/// The agent, as a conversation.
///
/// It used to be a form: one question, one answer, and the answer vanished the
/// moment the next question was asked. That is the wrong shape for how a rep
/// actually uses it — they ask a thing, read it, and ask a follow-up about the
/// same thing — and it threw away turns that were already being written to the
/// database.
///
/// The history is on this device and nowhere else. It is never synced, which is
/// the same guarantee the runtime makes about prompts, and it expires on its own
/// after [kChatRetention] because these turns hold doctor names, visit counts
/// and expense totals.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/tokens.dart';
import '../ai/ai_unavailable.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import '../auth/auth_notifier.dart';
import 'agent_chat_controller.dart';
import 'agent_starters.dart';
import 'agent_chat_history.dart';
import 'agent_models.dart';
import 'local_agent_screen.dart' show AgentAnswerRow;
import 'tools/agent_tool.dart';

class AgentChatView extends ConsumerStatefulWidget {
  const AgentChatView({required this.header, super.key});

  /// Shown as the first thing in the conversation, above the oldest turn.
  ///
  /// The responsibility board lives here rather than in a fixed panel so it
  /// scrolls away as the conversation grows — it is context for the first
  /// question, not something a rep needs pinned while reading an answer.
  final Widget header;

  @override
  ConsumerState<AgentChatView> createState() => _AgentChatViewState();
}

class _AgentChatViewState extends ConsumerState<AgentChatView> {
  final _question = TextEditingController();
  final _scroll = ScrollController();
  final _plugin = FlutterLocalNotificationsPlugin();
  bool _pluginReady = false;

  @override
  void initState() {
    super.initState();
    // Tells the controller an answer will be seen, so it does not also raise a
    // notification about something the rep is looking at.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final controller = ref.read(agentChatControllerProvider.notifier);
      controller.setVisible(true);
      // Handed over once. The controller keeps it after this widget is gone,
      // which is the whole point.
      controller.onAnswerUnseen ??= _notifyAnswered;
    });
  }

  @override
  void dispose() {
    // The controller outlives this widget by design, which is the whole point:
    // the generation carries on and its answer is waiting on return.
    ref.read(agentChatControllerProvider.notifier).setVisible(false);
    _question.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _scrollToEnd() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      _scroll.animateTo(
        _scroll.position.maxScrollExtent,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
    });
  }

  /// Send a suggested question immediately.
  ///
  /// One tap, not a pre-filled box waiting for a second tap. The suggestion is
  /// the question — asking a rep to confirm it adds a step and no information.
  Future<void> _askStarter(String question) async {
    if (ref.read(agentChatControllerProvider).asking) return;
    _scrollToEnd();
    await ref.read(agentChatControllerProvider.notifier).ask(question);
    _scrollToEnd();
  }

  Future<void> _ask() async {
    final text = _question.text.trim();
    if (text.isEmpty) return;
    _question.clear();
    _scrollToEnd();
    await ref.read(agentChatControllerProvider.notifier).ask(text);
    _scrollToEnd();
  }

  Future<void> _clearAll(int count) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Delete this conversation?'),
        content: Text(
          'Removes all $count questions and answers from this device. '
          'Your visits, expenses and other records are not affected.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Keep'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete', style: TextStyle(color: AppColors.danger)),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await ref.read(agentChatControllerProvider.notifier).clear();
  }

  Future<void> _deleteTurn(ChatTurn turn) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Delete this exchange?'),
        content: Text(turn.question),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Keep'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete', style: TextStyle(color: AppColors.danger)),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await ref.read(agentChatControllerProvider.notifier).deleteTurn(turn.id);
  }

  /// Tell the rep an answer arrived while they were elsewhere.
  ///
  /// Their own question is the title, so the tray shows what it is an answer
  /// *to*. A notification reading only 'Your agent replied' gives no reason to
  /// open it.
  Future<void> _notifyAnswered(ChatTurn turn) async {
    try {
      if (!_pluginReady) {
        await _plugin.initialize(const InitializationSettings(
          android: AndroidInitializationSettings('@mipmap/ic_launcher'),
          iOS: DarwinInitializationSettings(),
        ));
        _pluginReady = true;
      }
      await _plugin.show(
        turn.id.hashCode,
        turn.question,
        turn.answer,
        const NotificationDetails(
          android: AndroidNotificationDetails(
            'pharmarep_agent_replies',
            'Agent replies',
            channelDescription: 'Answers that finished while you were elsewhere',
            importance: Importance.defaultImportance,
            priority: Priority.defaultPriority,
          ),
          iOS: DarwinNotificationDetails(),
        ),
      );
    } catch (_) {
      // A blocked channel must not break the chat. The answer is in the
      // conversation either way.
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final chat = ref.watch(agentChatControllerProvider);

    // Only scrolling. The notification is raised by the controller, which
    // outlives this widget — a listener here would be gone in exactly the case
    // the notification exists for.
    ref.listen(agentChatControllerProvider, (_, __) => _scrollToEnd());

    return Column(
      children: [
        _ChatBar(
          turnCount: chat.turns.length,
          onClear: chat.turns.isEmpty ? null : () => _clearAll(chat.turns.length),
        ),
        Expanded(
          child: chat.loading
              ? const Center(child: CircularProgressIndicator())
              : ListView(
                  controller: _scroll,
                  padding: const EdgeInsets.fromLTRB(
                    AppSpacing.md,
                    AppSpacing.md,
                    AppSpacing.md,
                    AppSpacing.lg,
                  ),
                  children: [
                    widget.header,
                    if (chat.turns.isEmpty && chat.pending == null) ...[
                      const _EmptyConversation(),
                      _Starters(
                        questions: startersForRole(
                          ref.watch(authNotifierProvider).valueOrNull?.user?.role ?? 'mr',
                        ),
                        onTap: _askStarter,
                      ),
                    ],
                    for (final turn in chat.turns)
                      _TurnView(turn: turn, onDelete: () => _deleteTurn(turn)),
                    if (chat.pending != null) ...[
                      _Bubble(text: chat.pending!, fromRep: true),
                      if (chat.error == null)
                        _PendingAnswer(
                          partial: chat.partial,
                          generating: chat.generating,
                        ),
                    ],
                    if (chat.error != null)
                      Padding(
                        padding: const EdgeInsets.only(top: AppSpacing.sm),
                        child: AiUnavailable(
                          message: chat.error,
                          onRetry: () => ref
                              .read(agentChatControllerProvider.notifier)
                              .retryLast(),
                        ),
                      ),
                  ],
                ),
        ),
        Divider(height: 1, color: scheme.outlineVariant),
        _Composer(
          controller: _question,
          asking: chat.asking,
          onSend: _ask,
          onStop: () => ref.read(agentChatControllerProvider.notifier).stop(),
        ),
      ],
    );
  }
}
/// Header strip: what this is, and how to empty it.
class _ChatBar extends StatelessWidget {
  const _ChatBar({required this.turnCount, this.onClear});

  final int turnCount;
  final VoidCallback? onClear;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpacing.md, AppSpacing.sm, AppSpacing.sm, 0),
      child: Row(
        children: [
          Expanded(
            child: Text(
              // Both facts a rep needs about a conversation held on a phone:
              // it does not leave, and it does not stay forever.
              turnCount == 0
                  ? 'Stays on this device'
                  : '$turnCount on this device · kept ${kChatRetention.inDays} days',
              style: Theme.of(context).textTheme.labelSmall?.copyWith(
                    color: scheme.onSurfaceVariant,
                  ),
            ),
          ),
          if (onClear != null)
            TextButton.icon(
              onPressed: onClear,
              icon: const Icon(Icons.delete_outline, size: 18),
              label: const Text('Clear'),
            ),
        ],
      ),
    );
  }
}

class _EmptyConversation extends StatelessWidget {
  const _EmptyConversation();

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.xl),
      child: Column(
        children: [
          Text(
            'Ask about your visits, coverage, samples, plan or expenses.',
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                  color: scheme.onSurfaceVariant,
                ),
          ),
          const SizedBox(height: AppSpacing.xs),
          Text(
            'Everything is answered on this device.',
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.labelSmall?.copyWith(
                  color: scheme.onSurfaceVariant,
                ),
          ),
        ],
      ),
    );
  }
}

/// One exchange: the question, then the answer.
class _TurnView extends StatelessWidget {
  const _TurnView({required this.turn, required this.onDelete});

  final ChatTurn turn;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return GestureDetector(
      // Long-press rather than a visible control on every message: deletion is
      // rare, and a delete button beside each answer would be the most
      // prominent thing on a screen whose subject is the answer.
      onLongPress: () async {
        final confirmed = await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: const Text('Delete this exchange?'),
            content: Text(turn.question),
            actions: [
              TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Keep')),
              TextButton(
                onPressed: () => Navigator.pop(context, true),
                child: const Text('Delete', style: TextStyle(color: AppColors.danger)),
              ),
            ],
          ),
        );
        if (confirmed == true) onDelete();
      },
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _Bubble(text: turn.question, fromRep: true),
          _Bubble(
            text: turn.answer,
            fromRep: false,
            rows: turn.rows,
            footer: _provenanceLabel(turn),
            // Said plainly, live and in history alike: an answer that stops
            // mid-thought still reads like a finished one, and a rep must not
            // take the last clause for the model's conclusion.
            note: turn.stoppedEarly
                ? 'Stopped early — this phone ran out of time.'
                : null,
          ),
          Padding(
            padding: const EdgeInsets.only(left: 4, bottom: AppSpacing.md),
            child: Text(
              _timeLabel(turn.askedAt),
              style: Theme.of(context).textTheme.labelSmall?.copyWith(
                    color: scheme.onSurfaceVariant,
                  ),
            ),
          ),
        ],
      ),
    );
  }

  /// Three different things, and a rep acts differently on each: a generated
  /// answer wants checking, a database answer does not.
  ///
  /// The data labels name their source. 'On this device' was the only true
  /// answer while every tool read SQLite; now that a tool may reach the server,
  /// saying it regardless would be a small lie in the one place the screen
  /// exists to be trusted. A rep about to quote a figure upward should be able
  /// to tell this morning's sync from thirty seconds ago.
  static String _provenanceLabel(ChatTurn turn) {
    if (turn.provenance == AgentProvenance.localAi) {
      return 'Avenza AI — check before acting';
    }
    if (turn.rows.isEmpty) return 'Built-in guidance';
    return switch (turn.freshness) {
      DataFreshness.live => 'Live from the server',
      DataFreshness.cached => 'From your data on this device',
      // Rows with nothing reachable should not occur, but a label that
      // over-claims is worse than one that is vague.
      DataFreshness.unavailable => 'From your data on this device',
    };
  }

  static String _timeLabel(DateTime at) {
    final now = DateTime.now();
    final sameDay = at.year == now.year && at.month == now.month && at.day == now.day;
    final hh = at.hour.toString().padLeft(2, '0');
    final mm = at.minute.toString().padLeft(2, '0');
    if (sameDay) return '$hh:$mm';
    final dd = at.day.toString().padLeft(2, '0');
    final mo = at.month.toString().padLeft(2, '0');
    return '$dd/$mo $hh:$mm';
  }
}

/// The answer currently being generated.
class _PendingAnswer extends StatelessWidget {
  const _PendingAnswer({required this.partial, required this.generating});

  final String partial;
  final bool generating;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    if (!generating) {
      // No visible text yet, which means the model is still reasoning. Say so
      // rather than showing an empty bubble that looks like a failed answer.
      return Padding(
        padding: const EdgeInsets.only(bottom: AppSpacing.md),
        child: Row(
          children: [
            SizedBox(
              width: 14,
              height: 14,
              child: CircularProgressIndicator(strokeWidth: 2, color: scheme.onSurfaceVariant),
            ),
            const SizedBox(width: AppSpacing.sm),
            Text(
              'Thinking',
              style: Theme.of(context).textTheme.labelMedium?.copyWith(
                    color: scheme.onSurfaceVariant,
                  ),
            )
                .animate(onPlay: (c) => c.repeat(reverse: true))
                .fadeIn(duration: 700.ms, curve: Curves.easeInOut),
          ],
        ),
      );
    }
    return _Bubble(text: partial, fromRep: false);
  }
}

/// One message.
class _Bubble extends StatelessWidget {
  const _Bubble({
    required this.text,
    required this.fromRep,
    this.rows = const [],
    this.footer,
    this.note,
  });

  final String text;
  final bool fromRep;
  final List<ToolRow> rows;
  final String? footer;

  /// A caveat about the answer itself, shown above the provenance line.
  final String? note;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final background = fromRep ? AppColors.brand500 : scheme.surfaceContainerHighest;
    final foreground = fromRep ? Colors.white : scheme.onSurface;

    return Align(
      alignment: fromRep ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        constraints: const BoxConstraints(maxWidth: 560),
        margin: EdgeInsets.only(
          bottom: AppSpacing.xs,
          left: fromRep ? AppSpacing.xl : 0,
          right: fromRep ? 0 : AppSpacing.xl,
        ),
        padding: const EdgeInsets.symmetric(
          horizontal: AppSpacing.md,
          vertical: AppSpacing.sm,
        ),
        decoration: BoxDecoration(
          color: background,
          borderRadius: BorderRadius.only(
            topLeft: const Radius.circular(AppRadius.lg),
            topRight: const Radius.circular(AppRadius.lg),
            bottomLeft: Radius.circular(fromRep ? AppRadius.lg : AppRadius.xs),
            bottomRight: Radius.circular(fromRep ? AppRadius.xs : AppRadius.lg),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SelectableText(
              text,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: foreground),
            ),
            // Straight from the device's database. Rendered rather than
            // described, because a model summarising a list it was handed is a
            // chance to get a doctor's name wrong for no benefit.
            if (rows.isNotEmpty) ...[
              const SizedBox(height: AppSpacing.sm),
              for (final row in rows) AgentAnswerRow(row: row),
            ],
            if (note != null) ...[
              const SizedBox(height: AppSpacing.xs),
              Text(
                note!,
                style: Theme.of(context).textTheme.labelSmall?.copyWith(
                      color: fromRep ? Colors.white70 : AppColors.warning,
                    ),
              ),
            ],
            if (footer != null) ...[
              const SizedBox(height: AppSpacing.xs),
              Text(
                footer!,
                style: Theme.of(context).textTheme.labelSmall?.copyWith(
                      color: fromRep ? Colors.white70 : AppColors.brand500,
                    ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// The input row.
class _Composer extends StatelessWidget {
  const _Composer({
    required this.controller,
    required this.asking,
    required this.onSend,
    required this.onStop,
  });

  final TextEditingController controller;
  final bool asking;
  final VoidCallback onSend;
  final VoidCallback onStop;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.md, AppSpacing.sm, AppSpacing.md, AppSpacing.md,
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Expanded(
            child: TextField(
              controller: controller,
              enabled: !asking,
              minLines: 1,
              maxLines: 4,
              textInputAction: TextInputAction.send,
              onSubmitted: (_) => onSend(),
              decoration: const InputDecoration(
                hintText: 'Ask about your day',
                border: OutlineInputBorder(),
                isDense: true,
              ),
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          // The same control, because they are the same intent at two moments:
          // a rep who has changed their mind reaches for where send was.
          // White glyphs, explicitly. `IconButton.filled` takes its foreground
          // from the scheme's onPrimary, which against this brand fill did not
          // carry enough contrast to read at a glance — and this is the one
          // control on the screen that must never be ambiguous.
          AnimatedSwitcher(
            duration: const Duration(milliseconds: 180),
            transitionBuilder: (child, animation) =>
                ScaleTransition(scale: animation, child: child),
            child: asking
                ? IconButton.filled(
                    key: const ValueKey('stop'),
                    onPressed: onStop,
                    tooltip: 'Stop',
                    style: IconButton.styleFrom(
                      backgroundColor: AppColors.danger,
                      foregroundColor: Colors.white,
                    ),
                    icon: const Icon(Icons.stop, color: Colors.white),
                  )
                : IconButton.filled(
                    key: const ValueKey('send'),
                    onPressed: onSend,
                    tooltip: 'Send',
                    style: IconButton.styleFrom(
                      backgroundColor: AppColors.brand500,
                      foregroundColor: Colors.white,
                    ),
                    icon: const Icon(Icons.arrow_upward, color: Colors.white),
                  ),
          ),
        ],
      ),
    );
  }
}

/// The suggested questions.
///
/// Shown only on an empty conversation. Once a rep has asked something they
/// know what the agent is for, and a permanent row of suggestions under a live
/// chat is clutter competing with the answer above it.
class _Starters extends StatelessWidget {
  const _Starters({required this.questions, required this.onTap});

  final List<String> questions;
  final ValueChanged<String> onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final question in questions)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.xs),
              child: OutlinedButton(
                onPressed: () => onTap(question),
                style: OutlinedButton.styleFrom(
                  alignment: Alignment.centerLeft,
                  padding: const EdgeInsets.symmetric(
                    horizontal: AppSpacing.md,
                    vertical: AppSpacing.sm,
                  ),
                  foregroundColor: scheme.onSurface,
                  side: BorderSide(color: scheme.outlineVariant),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.north_east, size: 15, color: AppColors.brand500),
                    const SizedBox(width: AppSpacing.sm),
                    Expanded(
                      child: Text(
                        question,
                        style: Theme.of(context).textTheme.bodyMedium,
                      ),
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}
