import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/tokens.dart';
import 'agent_chat_view.dart';
import 'tools/agent_tool.dart';

class LocalAgentScreen extends ConsumerStatefulWidget {
  const LocalAgentScreen({super.key});

  @override
  ConsumerState<LocalAgentScreen> createState() => _LocalAgentScreenState();
}

class _LocalAgentScreenState extends ConsumerState<LocalAgentScreen> {
  @override
  Widget build(BuildContext context) {
    // Chat, and nothing else.
    //
    // The responsibility board used to sit above the conversation and take a
    // third of a phone screen. Its content now has a home of its own — the
    // Insights screen ranks the same signals, with evidence and a route to act
    // on each — so repeating it here pushed the actual conversation below the
    // fold on the screen whose entire purpose is the conversation.
    return const Scaffold(
      // The shell already resizes for the keyboard. This nested Scaffold
      // resizing again subtracted the keyboard height a second time, leaving a
      // blank band that size below the composer.
      resizeToAvoidBottomInset: false,
      body: SafeArea(
        top: false,
        child: AgentChatView(header: SizedBox.shrink()),
      ),
    );
  }
}

class AgentAnswerRow extends StatelessWidget {
  const AgentAnswerRow({required this.row, super.key});

  final ToolRow row;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final subtitle = row.subtitle;

    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.xs),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(row.title, style: Theme.of(context).textTheme.bodyMedium),
                if (subtitle != null && subtitle.isNotEmpty)
                  Text(
                    subtitle,
                    style: Theme.of(context).textTheme.labelSmall?.copyWith(
                          color: scheme.onSurfaceVariant,
                        ),
                  ),
              ],
            ),
          ),
          if (row.trailing != null)
            Padding(
              padding: const EdgeInsets.only(left: AppSpacing.sm),
              child: Text(
                row.trailing!,
                style: Theme.of(context).textTheme.labelMedium?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
              ),
            ),
        ],
      ),
    );
  }
}
