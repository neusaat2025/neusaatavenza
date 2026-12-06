import '../../../core/diagnostics/mobile_diagnostics.dart';
import '../../../core/api/dio_client.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:workmanager/workmanager.dart';

import '../../../core/db/offline_queue.dart';
import '../../../core/location/field_day_tracking_service.dart';
import '../../auth/auth_notifier.dart';
import 'daily_brief_service.dart';

const String kDailyBriefTask = 'pharmarep.daily_brief';
const String kFieldEvidenceSyncTask = 'pharmarep.field_evidence_sync';

/// Top-level dispatcher used by WorkManager. Handles all background tasks.
/// Must be a top-level function annotated vm:entry-point — WorkManager
/// spawns a fresh Dart isolate and calls this directly.
@pragma('vm:entry-point')
void dailyBriefCallbackDispatcher() {
  Workmanager().executeTask((task, _) async {
    switch (task) {
      case kFieldEvidenceSyncTask:
        WidgetsFlutterBinding.ensureInitialized();
        try {
          await dotenv.load(fileName: '.env');
        } catch (_) {
          // Production API defaults remain available without the asset.
        }
        final container = ProviderContainer();
        try {
          final auth = await container.read(authNotifierProvider.future);
          if (auth.user == null) return true;
          // Check-in/start mutations must be replayed before evidence for a
          // provisional segment. The queue and evidence endpoint are both
          // idempotent, so WorkManager may safely retry this whole operation.
          final queue = await container.read(offlineQueueProvider.future);
          await queue.processQueue();
          await container.read(fieldDayTrackingServiceProvider).flush();
          final drained = await queue.pendingCount() == 0;
          if (drained) await MobileDiagnostics.upload(container.read(tokenStorageProvider));
          return drained;
        } catch (_) {
          return false;
        } finally {
          container.dispose();
        }
      case kDailyBriefTask:
        // Brief generation needs the full Riverpod provider tree which is
        // unavailable in a background isolate. Return true so WorkManager
        // does not penalise the task; the foreground app regenerates on open.
        return true;
      default:
        return true;
    }
  });
}

/// Unique name of the retired 15-minute background location trail.
///
/// Kept only so existing installs can have it cancelled — WorkManager persists
/// its queue across app updates, so dropping the registration alone would leave
/// upgraded devices waking every 15 minutes forever to run a task that no longer
/// exists. Safe to delete once the fleet has upgraded.
const String _retiredLocationTrailTask = 'pharmarep.location_trail';

/// Cancel retired background work at startup.
///
/// This used to *register* a 24-hour periodic task whose handler immediately
/// returned `true` and did nothing — the brief needs the Riverpod tree, which a
/// background isolate does not have. It woke every device daily to run an empty
/// function. The brief is generated on open by [maybeGenerateOnOpen], which is
/// where it always actually happened.
///
/// The cancellations remain: WorkManager persists its queue across app updates,
/// so dropping a registration alone would leave upgraded devices waking forever
/// for a task that no longer exists.
Future<void> scheduleDailyBriefJob() async {
  try {
    await Workmanager().initialize(dailyBriefCallbackDispatcher);
    // Field-day tracking is a location foreground service now; the old
    // background trail could never get a fix without ACCESS_BACKGROUND_LOCATION.
    await Workmanager().cancelByUniqueName(_retiredLocationTrailTask);
    await Workmanager().cancelByUniqueName(kDailyBriefTask);
    await Workmanager().registerPeriodicTask(
      kFieldEvidenceSyncTask,
      kFieldEvidenceSyncTask,
      frequency: const Duration(minutes: 15),
      existingWorkPolicy: ExistingWorkPolicy.keep,
      constraints: Constraints(networkType: NetworkType.connected),
      backoffPolicy: BackoffPolicy.exponential,
      backoffPolicyDelay: const Duration(seconds: 30),
    );
  } catch (_) {
    // WorkManager registration is best-effort on emulators / desktop.
  }
}

/// In-app trigger: if the latest brief is stale (>12h), generate fresh.
Future<void> maybeGenerateOnOpen(WidgetRef ref, DailyBriefInput input) async {
  final svc = ref.read(dailyBriefServiceProvider);
  final last = await svc.latest();
  if (last == null || !last.isFresh) {
    await svc.generate(input);
    ref.invalidate(dailyBriefLatestProvider);
  }
}
