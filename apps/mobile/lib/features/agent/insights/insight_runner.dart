/// Wiring the pass to the app.
///
/// The pass itself takes seams and knows nothing about Riverpod, preferences or
/// the notification plugin. This is the one place those are supplied — small on
/// purpose, so the same pass can be driven from a background isolate later by
/// supplying different seams rather than by rewriting anything.
///
/// It runs when the agent's screens are opened rather than on a timer. That is
/// a deliberate stopping point, not an oversight: this codebase already
/// registered a periodic background task that could not reach the app's state
/// and woke every device daily to run an empty function
/// (see `daily_brief_workmanager.dart`). Doing that again without first proving
/// a background isolate can read the database and the signed-in user would
/// repeat a mistake that has already been made and reverted here once.
library;

import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../core/api/field_day_api.dart';
import '../../ai/inference_governor.dart';
import '../../ai/model_manager/device_profiler.dart';
import '../../../core/db/app_database.dart';
import '../../../core/db/entity_cache.dart';
import '../../auth/auth_notifier.dart';
import '../tools/agent_tool.dart';
import '../tools/local_tools.dart';
import '../tools/tool_context_factory.dart';
import 'insight.dart';
import 'insight_alerts.dart';
import 'insight_pass.dart';
import 'rep_rules.dart';

const String _kAlertHistoryPref = 'ai.insight_alerts';

/// The notification channel these use.
///
/// Its own channel, so a rep can silence agent findings without silencing the
/// operational notifications the app also sends — approvals, sync failures.
/// One channel for both would make muting an all-or-nothing decision.
const AndroidNotificationDetails _channel = AndroidNotificationDetails(
  'pharmarep_insights',
  'Agent findings',
  channelDescription: 'Things the on-device agent noticed in your own records',
  importance: Importance.defaultImportance,
  priority: Priority.defaultPriority,
);

class InsightRunner {
  InsightRunner(this._ref);

  final Ref _ref;
  final _plugin = FlutterLocalNotificationsPlugin();
  bool _initialised = false;

  /// Run a pass for the signed-in user.
  ///
  /// Returns null when there is nobody signed in or the device's data cannot be
  /// read. Callers treat that as "nothing to say", never as an error to show.
  Future<PassResult?> run() async {
    final user = _ref.read(authNotifierProvider).valueOrNull?.user;
    if (user == null) return null;

    try {
      final policy = _ref.read(fieldDayConfigProvider).valueOrNull;
      if (policy?.stationaryPilot == true && governInference(await DeviceProfiler.profile()).allowance != InferenceAllowance.full) return null;
      final database = await _ref.read(appDatabaseProvider.future);
      final cache = await _ref.read(entityCacheProvider.future);
      final tools = await buildToolContext(
        database: database,
        cache: cache,
        tenantId: user.tenantId,
        userId: user.id,
        // Deliberately no `http`. This pass runs unprompted, and turning an
        // unprompted sweep into six network calls changes its cost from
        // 'a few SQLite reads' to data and battery a rep did not ask to spend.
        // The chat reaches the server because a person asked a question; this
        // does not because nobody did.
      );

      return await runInsightPass(
        ctx: InsightContext(
          tools: tools,
          registry: ToolRegistry(buildLocalTools()),
          role: user.role,
        ),
        rules: rulesForRole(user.role),
        readHistory: _readHistory,
        writeHistory: _writeHistory,
        notify: _notify,
      );
    } catch (_) {
      // A pass that cannot read is not a failure worth surfacing: the screen
      // recomputes its own findings and says so there if the cache is broken.
      return null;
    }
  }

  Future<AlertHistory> _readHistory() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getStringList(_kAlertHistoryPref) ?? const [];
      return {
        for (final entry in raw)
          if (entry.split('|') case [final kind, final millis])
            if (int.tryParse(millis) case final value?)
              kind: DateTime.fromMillisecondsSinceEpoch(value),
      };
    } catch (_) {
      // An unreadable history means the cooldown is lost, not that the pass
      // should stop. Worst case a rep sees one finding twice.
      return const {};
    }
  }

  Future<void> _writeHistory(AlertHistory history) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setStringList(_kAlertHistoryPref, [
        for (final entry in history.entries)
          '${entry.key}|${entry.value.millisecondsSinceEpoch}',
      ]);
    } catch (_) {
      // Best effort.
    }
  }

  Future<void> _notify(Insight insight) async {
    if (!_initialised) {
      await _plugin.initialize(const InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        iOS: DarwinInitializationSettings(),
      ));
      _initialised = true;
    }

    final text = alertText(insight);
    await _plugin.show(
      // Keyed on the finding, so the same condition replaces its own
      // notification rather than stacking a second copy in the tray.
      insight.kind.hashCode,
      text.title,
      text.body,
      const NotificationDetails(android: _channel, iOS: DarwinNotificationDetails()),
    );
  }
}

final insightRunnerProvider = Provider<InsightRunner>(InsightRunner.new);
