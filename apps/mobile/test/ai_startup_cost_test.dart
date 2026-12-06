// AI must cost nothing at startup.
//
// `ModelManagerNotifier.build()` used to await, in series: a SHA-256 of a
// multi-gigabyte model file on the UI isolate, a device probe over a method
// channel, and an mmap plus warm-up of the model itself. The dashboard's brief
// card watches this provider, so every rep paid all three on every cold start —
// including the reps who never open an AI surface at all.
//
// These are source-level assertions on purpose. The failure they guard is
// "somebody moved expensive work back onto the startup path", and that is a
// property of what `build()` calls, not of what any one run returns — a timing
// test would need a real model file and would pass on a fast desktop either
// way.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// The body of a method, from its signature to the closing brace at its own
/// indentation.
/// Throws rather than using `expect`, because it is called at load time to
/// build the fixtures below — `expect` only works inside a running test.
String methodBody(String source, String signature) {
  final start = source.indexOf(signature);
  if (start == -1) throw StateError('method not found: $signature');
  final end = source.indexOf('\n  }', start);
  if (end == -1) throw StateError('could not find the end of $signature');
  return source.substring(start, end);
}

void main() {
  final manager = File('lib/features/ai/model_manager/model_manager.dart').readAsStringSync();
  final build = methodBody(manager, 'Future<ModelManagerState> build() async {');

  group('build() is off the cold-start path', () {
    test('does not hash a model file', () {
      // Tens of seconds of dropped frames on a 2.5 GB model, every launch.
      expect(build, isNot(contains('_verifyAndStamp')));
      expect(build, isNot(contains('sha256')));
    });

    test('does not probe the device', () {
      // A method channel round trip, needed only by the setup screen.
      expect(build, isNot(contains('DeviceProfiler')));
    });

    test('does not load the model', () {
      expect(build, isNot(contains('.load(')));
      expect(build, isNot(contains('llamaClientProvider')));
    });

    test('hands the slow work to something that runs after it returns', () {
      // `unawaited` is what makes these not-awaited rather than merely moved.
      expect(build, contains('unawaited(_hydrate())'));
      expect(build, contains('unawaited(_restoreDownloads())'));
    });
  });

  group('the slow work still happens, just later', () {
    test('the profile is fetched in _hydrate', () {
      expect(methodBody(manager, 'Future<void> _doHydrate() async {'),
          contains('DeviceProfiler.profile()'));
    });

    test('hashing runs on a background isolate', () {
      // `compute` is the isolate hop. Without it this is the same jank in a
      // different method.
      expect(methodBody(manager, 'Future<bool> _verifyAndStamp(ModelEntry entry) async {'),
          contains('compute(hashFileSha256'));
    });

    test('a verified file is not re-hashed on the next launch', () {
      // The stamp is what makes steady-state startup two stat() calls rather
      // than a multi-gigabyte read.
      final stamped = methodBody(manager, 'Future<bool> _isStamped(ModelEntry entry) async {');
      expect(stamped, isNot(contains('compute(')));
      expect(stamped, contains('_prefs.read'));
      expect(manager, contains("return '\${stat.size}:\${stat.modified.millisecondsSinceEpoch}'"));
    });

    test('the model is loaded on first use', () {
      final ensure = methodBody(manager, 'Future<LlamaClient?> _load(LlamaClient client) async {');
      expect(ensure, contains('client.load('));
    });
  });

  group('the agent can never sit in a dead state', () {
    final agent = File('lib/features/agent/local_role_agent.dart').readAsStringSync();
    final ask = methodBody(agent, 'Future<AgentAnswer> ask(String question, {void Function(String partial)? onPartial}) async {');

    test('refuses with a reason for every not-ready phase', () {
      // Sending a message used to produce nothing distinguishable: downloading,
      // hashing, loading and load-failed all fell through to the same canned
      // "deterministic" sentence, so the rep could not tell a busy model from a
      // broken one — or from the model never having been consulted.
      for (final phase in ['noModel', 'downloading', 'verifying', 'failed']) {
        expect(ask, contains('AiPhase.$phase'), reason: 'unhandled phase: $phase');
      }
      expect('throw StateError'.allMatches(ask).length, greaterThanOrEqualTo(4));
    });

    test('never answers from a template while claiming to be the model', () {
      expect(ask, isNot(contains('this guidance is deterministic')));
      expect(ask, contains('AgentProvenance.localAi'));
    });

    test('treats an empty completion as a failure, not an answer', () {
      // The check moved into `resolveGeneration`, where it is exercised against
      // real strings in `ai_generation_deadline_test.dart` rather than asserted
      // as source text. What still has to be pinned here is that `ask` consults
      // it and throws — a call whose result is ignored would put the rep back in
      // the dead state this group exists to prevent.
      expect(ask, contains('resolveGeneration('));
      expect(ask, contains('if (outcome.failure != null) throw StateError'));
    });
  });

  group('the model is usable without a restart', () {
    test('a finished download loads itself', () {
      // Requirement: the rep who walks straight into My Agent finds it working,
      // and a model that cannot run on this device says so next to the Retry
      // button rather than at the moment of the first question.
      expect(methodBody(manager, 'Future<void> _finishDownload(ModelEntry entry) async {'),
          contains('unawaited(ensureModelLoaded())'));
    });

    test('every phase transition is published', () {
      for (final phase in ['verifying', 'loading', 'ready', 'downloading']) {
        expect(manager, contains('AiPhase.$phase'), reason: 'phase never set: $phase');
      }
    });
  });

  group('memory is given back', () {
    test('the manager can release the model without forgetting it', () {
      final release = methodBody(manager, 'Future<void> releaseModel() async {');
      expect(release, contains('unload()'));
      expect(release, isNot(contains('_kActiveModelPref')),
          reason: 'releasing memory must not look like the rep uninstalled the model');
    });

    test('memory pressure releases it, but a glance at another app does not', () {
      // Releasing on `paused` was wrong: it fires every time a rep opens
      // WhatsApp, and reloading a multi-gigabyte model takes tens of seconds,
      // so the next question looked broken. `didHaveMemoryPressure` is the
      // signal that actually matters, and `detached` is the real teardown.
      final main = File('lib/main.dart').readAsStringSync();
      expect(main, contains('didHaveMemoryPressure'));
      expect(main, contains('AppLifecycleState.detached'));
      expect(main, isNot(contains('state == AppLifecycleState.paused')));
      expect('releaseModel()'.allMatches(main).length, greaterThanOrEqualTo(2));
    });
  });

  group('download survives the app being killed', () {
    test('tasks are enqueued, not awaited', () {
      // `download()` returns a future that lives in this process only: kill the
      // app and nothing observes the task, so pause, resume and cancel became
      // silent no-ops and the next launch restarted the transfer from zero.
      final download = methodBody(manager, 'Future<void> downloadModel(ModelEntry entry) async {');
      expect(download, contains('FileDownloader().enqueue(task)'));
      expect(download, isNot(contains('FileDownloader().download(')));
    });

    test('progress arrives by callback, never the updates stream', () {
      // `FileDownloader().updates` is a plain StreamController — single
      // subscription. The package drops updates with only a log warning when
      // nothing is listening, and once its one subscription is cancelled every
      // later listen() throws. That is how the app sat at 0% while the Android
      // notification counted up through a working download.
      final restore = methodBody(manager, 'Future<void> _restoreDownloads() async {');
      expect(restore, contains('registerCallbacks'));
      expect(restore, contains('taskProgressCallback'),
          reason: 'without this, progress never reaches the UI at all');
      expect(manager, isNot(contains('updates.listen')));
    });

    test('restoring never marks an unfinished download complete', () {
      // trackTasks(markDownloadedComplete: true) completes any task whose
      // destination file merely exists — and a half-written 2.5 GB model does
      // exist. It fired a bogus `complete`, failed the checksum, and deleted
      // the partial file out from under a transfer that was still running.
      final restore = methodBody(manager, 'Future<void> _restoreDownloads() async {');
      expect(restore, contains('markDownloadedComplete: false'));
      // Matches a call, not the comment that explains why we avoid one.
      expect(restore, isNot(contains('await FileDownloader().start()')));
      expect(restore, contains('resumeFromBackground()'));
      expect(restore, contains('allRecords()'),
          reason: 'in-flight tasks have to be put back into _activeTasks');
    });

    test('a second tap does not start a competing download', () {
      final download = methodBody(manager, 'Future<void> downloadModel(ModelEntry entry) async {');
      expect(download, contains('if (_activeTasks.containsKey(entry.id)) return;'));
    });
  });

  group('model catalogue', () {
    final catalog = File('lib/features/ai/model_manager/model_catalog.dart').readAsStringSync();

    // Counted against the number of entries rather than a literal.
    //
    // These assertions used to expect exactly three of each, which is a magic
    // number describing the catalogue's size on the day it was written. Removing
    // Qwen3 4B broke them, and a failing test that says "expected 3, got 2" tells
    // you nothing about whether pinning is still correct — which is the property
    // the group exists to protect. Every entry must be pinned; how many entries
    // there are is not this test's business.
    final entryCount = RegExp(r'^  ModelEntry\(', multiLine: true).allMatches(catalog).length;

    test('has entries to check', () {
      // Without this the two assertions below pass on an empty catalogue.
      expect(entryCount, greaterThan(0));
    });

    test('pins every download to a commit, never to a branch', () {
      // Each sha256 is the hash of one specific file. Against `resolve/main` an
      // upstream re-upload would fail verification on every device at once —
      // and because a mismatched file is deleted, that presents as an
      // unbreakable download-and-delete loop.
      expect(catalog, isNot(contains('resolve/main/')));
      final revisions = RegExp(r'/resolve/([0-9a-f]{40})/').allMatches(catalog);
      expect(revisions, hasLength(entryCount));
    });

    test('every entry carries the hash that pinning is there to protect', () {
      expect(
        RegExp(r"sha256: '[0-9a-f]{64}'").allMatches(catalog),
        hasLength(entryCount),
      );
    });
  });

  group('android manifest', () {
    final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();

    test('declares the foreground service type the downloader merges in', () {
      // background_downloader merges a service with
      // foregroundServiceType="dataSync". From Android 14, startForeground()
      // with an undeclared type throws SecurityException and kills the process,
      // which is the mechanical reason the download only ran while the user
      // watched the screen.
      expect(manifest, contains('android.permission.FOREGROUND_SERVICE_DATA_SYNC'));
    });

    test('declares POST_NOTIFICATIONS, so progress is visible once backgrounded', () {
      expect(manifest, contains('android.permission.POST_NOTIFICATIONS'));
    });

    test('still declares what field-day tracking needs', () {
      // Regression guard: these sit in the same block and are easy to disturb.
      expect(manifest, contains('android.permission.FOREGROUND_SERVICE_LOCATION'));
      expect(manifest, contains('android.permission.ACCESS_FINE_LOCATION'));
    });
  });
}
