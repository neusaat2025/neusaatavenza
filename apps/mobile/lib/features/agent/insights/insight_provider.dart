/// Running the rules for whoever is signed in.
///
/// Kept separate from the engine so the rules stay pure and testable without a
/// database, and separate from the screen so a background pass can call exactly
/// the same code path later without going through a widget.
library;

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/db/app_database.dart';
import '../../../core/db/entity_cache.dart';
import '../../auth/auth_notifier.dart';
import '../tools/agent_tool.dart';
import '../tools/local_tools.dart';
import '../tools/tool_context_factory.dart';
import 'insight.dart';
import 'insight_engine.dart';
import 'rep_rules.dart';

/// What the agent found, without being asked.
///
/// An empty list is the commonest healthy outcome and the screen renders it as
/// such — a quiet day is not an error and must not look like one.
final insightsProvider = FutureProvider<List<Insight>>((ref) async {
  final user = ref.watch(authNotifierProvider).valueOrNull?.user;
  if (user == null) return const [];

  final database = await ref.watch(appDatabaseProvider.future);
  final cache = await ref.watch(entityCacheProvider.future);
  final tools = await buildToolContext(
    database: database,
    cache: cache,
    tenantId: user.tenantId,
    userId: user.id,
  );

  return runInsightRules(
    InsightContext(
      tools: tools,
      registry: ToolRegistry(buildLocalTools()),
      role: user.role,
    ),
    rules: rulesForRole(user.role),
  );
});
