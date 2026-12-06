import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_update/in_app_update.dart';

import 'app_release_api.dart';
import 'release_policy.dart';

/// How far along a flexible (background) update is.
enum FlexibleStage { idle, downloading, downloaded, failed }

/// Everything the UI needs to know about updates, in one immutable snapshot.
@immutable
class UpdateState {
  const UpdateState({
    this.action = UpdateAction.none,
    this.policy = ReleasePolicy.permissive,
    this.build,
    this.playHasUpdate = false,
    this.availableVersionCode,
    this.stage = FlexibleStage.idle,
    this.downloadedBytes,
    this.totalBytes,
    this.checking = false,
    this.dismissed = false,
    this.lastError,
  });

  final UpdateAction action;
  final ReleasePolicy policy;
  final BuildIdentity? build;

  /// Whether Play itself reports an update ready to install. The backend says
  /// *whether* to update; Play says whether one is actually available to the
  /// user's account and device.
  final bool playHasUpdate;
  final int? availableVersionCode;

  final FlexibleStage stage;
  final int? downloadedBytes;
  final int? totalBytes;
  final bool checking;

  /// The rep chose "Later" on an optional update. Never settable for a
  /// mandatory one.
  final bool dismissed;

  /// Last failure, for the UI to show inline. Never thrown.
  final String? lastError;

  /// Show a blocking screen the rep cannot get past.
  bool get blocks => action.blocksApp;

  /// Show the dismissible prompt.
  ///
  /// Only when Play can actually deliver the update: telling a rep to update
  /// when the Play flow will fail — sideloaded build, no Play Store, update
  /// not yet rolled out to them — is worse than saying nothing.
  bool get showsOptionalPrompt =>
      action == UpdateAction.optional && playHasUpdate && !dismissed && stage == FlexibleStage.idle;

  /// The download finished and the app needs a restart to apply it.
  bool get awaitingRestart => stage == FlexibleStage.downloaded;

  double? get progress {
    final total = totalBytes;
    final done = downloadedBytes;
    if (total == null || done == null || total <= 0) return null;
    return (done / total).clamp(0.0, 1.0);
  }

  UpdateState copyWith({
    UpdateAction? action,
    ReleasePolicy? policy,
    BuildIdentity? build,
    bool? playHasUpdate,
    int? availableVersionCode,
    FlexibleStage? stage,
    int? downloadedBytes,
    int? totalBytes,
    bool? checking,
    bool? dismissed,
    String? lastError,
    bool clearError = false,
  }) =>
      UpdateState(
        action: action ?? this.action,
        policy: policy ?? this.policy,
        build: build ?? this.build,
        playHasUpdate: playHasUpdate ?? this.playHasUpdate,
        availableVersionCode: availableVersionCode ?? this.availableVersionCode,
        stage: stage ?? this.stage,
        downloadedBytes: downloadedBytes ?? this.downloadedBytes,
        totalBytes: totalBytes ?? this.totalBytes,
        checking: checking ?? this.checking,
        dismissed: dismissed ?? this.dismissed,
        lastError: clearError ? null : (lastError ?? this.lastError),
      );
}

/// The Play Core calls, behind an interface so tests do not need a device.
///
/// `in_app_update` talks to Play over a method channel that only answers on a
/// real Android install from the Play Store. Every method here is expected to
/// throw in development, on an emulator, and on a sideloaded build — the
/// service treats a throw as "no update available", never as an error worth
/// showing.
abstract class PlayUpdateClient {
  Future<AppUpdateInfo> checkForUpdate();
  Future<AppUpdateResult> performImmediateUpdate();
  Future<AppUpdateResult> startFlexibleUpdate();
  Future<void> completeFlexibleUpdate();
  Stream<InstallStatus> get installStatusStream;
}

class _RealPlayUpdateClient implements PlayUpdateClient {
  const _RealPlayUpdateClient();

  @override
  Future<AppUpdateInfo> checkForUpdate() => InAppUpdate.checkForUpdate();

  @override
  Future<AppUpdateResult> performImmediateUpdate() => InAppUpdate.performImmediateUpdate();

  @override
  Future<AppUpdateResult> startFlexibleUpdate() => InAppUpdate.startFlexibleUpdate();

  @override
  Future<void> completeFlexibleUpdate() => InAppUpdate.completeFlexibleUpdate();

  @override
  Stream<InstallStatus> get installStatusStream => InAppUpdate.installUpdateListener;
}

/// A client for every platform Play Core does not exist on.
///
/// Throwing is exactly what the real one does off-Play, so the service's error
/// handling is the same code path in both cases rather than a second one that
/// only runs in tests.
class _UnsupportedPlayClient implements PlayUpdateClient {
  const _UnsupportedPlayClient();

  Never _unsupported() => throw UnsupportedError('Play in-app updates are Android-only');

  @override
  Future<AppUpdateInfo> checkForUpdate() async => _unsupported();

  @override
  Future<AppUpdateResult> performImmediateUpdate() async => _unsupported();

  @override
  Future<AppUpdateResult> startFlexibleUpdate() async => _unsupported();

  @override
  Future<void> completeFlexibleUpdate() async => _unsupported();

  @override
  Stream<InstallStatus> get installStatusStream => const Stream.empty();
}

/// Whether Play's in-app update flow exists at all here.
///
/// A provider rather than a bare `Platform.isAndroid` so tests can exercise the
/// flows without a device — the alternative was a platform check inside every
/// method, which made all of them untestable.
final updateSupportedProvider = Provider<bool>((ref) => !kIsWeb && Platform.isAndroid);

final playUpdateClientProvider = Provider<PlayUpdateClient>(
  (ref) => ref.watch(updateSupportedProvider)
      ? const _RealPlayUpdateClient()
      : const _UnsupportedPlayClient(),
);

/// Decides whether this build may keep running, and drives the Play flows.
class UpdateController extends Notifier<UpdateState> {
  StreamSubscription<InstallStatus>? _installs;

  /// A check is already running. Resume fires on every foreground, and Play's
  /// own call is slow enough that two can overlap.
  bool _inFlight = false;

  /// Wall-clock gate on how often the policy is refetched.
  DateTime? _lastCheck;

  /// Resume can fire several times a minute — task switching, the camera
  /// returning, a permission dialog closing. Re-asking Play every time costs a
  /// round trip for an answer that changes at most daily.
  static const minimumInterval = Duration(minutes: 15);

  @override
  UpdateState build() {
    ref.onDispose(() => _installs?.cancel());
    return const UpdateState();
  }

  /// Update checking only exists on Android; Play Core has no iOS counterpart.
  bool get _supported => ref.read(updateSupportedProvider);

  /// Run a check.
  ///
  /// Never throws and never blocks the caller's frame: every failure path
  /// leaves the app running. [force] bypasses the interval, for the explicit
  /// post-login verification.
  Future<void> check({bool force = false}) async {
    if (!_supported || _inFlight) return;
    final since = _lastCheck;
    if (!force && since != null && DateTime.now().difference(since) < minimumInterval) {
      // Still resume an update that is already downloading, even when the
      // policy check is skipped.
      await _resumeIfInterrupted();
      return;
    }
    _inFlight = true;
    state = state.copyWith(checking: true, clearError: true);
    try {
      final build = await ref.read(buildIdentityProvider.future);
      final policy = await _policy(build);
      final policyAction = policy.actionFor(build.versionCode);

      // Play is asked every time, not only when the server policy already
      // expects something.
      //
      // This used to be gated on `policyAction`, which inverted the authority:
      // **Play** is what knows whether a newer build exists; the release policy
      // only knows whether upgrading is *compulsory*. With no `AppRelease` row
      // configured — the state every tenant starts in — the policy returns
      // `none` and Play was never consulted at all, so a perfectly ordinary
      // Play Store update was never offered. That is why the prompt appeared to
      // do nothing here while working in the reference app, which calls
      // `checkForUpdate()` unconditionally.
      final info = await _safeCheck();
      final playHasUpdate =
          info?.updateAvailability == UpdateAvailability.updateAvailable ||
              info?.updateAvailability == UpdateAvailability.developerTriggeredUpdateInProgress;
      final availableVersionCode = info?.availableVersionCode;
      var stage = state.stage;
      if (info?.installStatus == InstallStatus.downloaded) stage = FlexibleStage.downloaded;

      // The policy decides the *treatment*; Play decides whether there is
      // anything to treat. A build below the minimum stays blocking, and
      // maintenance outranks everything — but an update Play knows about and
      // the policy has not been told about is still worth offering.
      final action = switch (policyAction) {
        UpdateAction.maintenance || UpdateAction.mandatory => policyAction,
        UpdateAction.optional => UpdateAction.optional,
        UpdateAction.none => playHasUpdate ? UpdateAction.optional : UpdateAction.none,
      };

      _lastCheck = DateTime.now();
      state = state.copyWith(
        action: action,
        policy: policy,
        build: build,
        playHasUpdate: playHasUpdate,
        availableVersionCode: availableVersionCode,
        stage: stage,
        checking: false,
      );

      _listenForInstalls();
      // A blocking update is not a prompt — it takes over immediately, and
      // resumes here if the rep backgrounded the app mid-flow.
      if (action == UpdateAction.mandatory && playHasUpdate) {
        unawaited(startImmediate());
      }
    } catch (_) {
      // Update checking must never be why the app fails to start.
      state = state.copyWith(checking: false);
    } finally {
      _inFlight = false;
    }
  }

  /// Server policy, falling back to the last one seen.
  ///
  /// Cached rather than permissive on failure: a rep who has already been told
  /// their build is unsupported should not get back in by turning off wifi.
  Future<ReleasePolicy> _policy(BuildIdentity build) async {
    final api = ref.read(appReleaseApiProvider);
    try {
      final fresh = await api.fetch(build);
      unawaited(api.writeCache(fresh));
      return fresh;
    } catch (_) {
      return await api.readCache() ?? ReleasePolicy.permissive;
    }
  }

  Future<AppUpdateInfo?> _safeCheck() async {
    try {
      return await ref.read(playUpdateClientProvider).checkForUpdate();
    } catch (_) {
      // Thrown on every build not installed from Play: development, emulators,
      // sideloads, and devices with no Play Services. Not an error state.
      return null;
    }
  }

  /// Pick a flexible update back up after the app was killed mid-download.
  Future<void> _resumeIfInterrupted() async {
    final info = await _safeCheck();
    if (info == null) return;
    if (info.installStatus == InstallStatus.downloaded) {
      state = state.copyWith(stage: FlexibleStage.downloaded);
    } else if (info.updateAvailability ==
        UpdateAvailability.developerTriggeredUpdateInProgress) {
      // An immediate update was interrupted; Play requires it be resumed.
      unawaited(startImmediate());
    }
  }

  void _listenForInstalls() {
    if (_installs != null) return;
    try {
      _installs = ref.read(playUpdateClientProvider).installStatusStream.listen(
        (status) {
          switch (status) {
            case InstallStatus.downloading:
              state = state.copyWith(stage: FlexibleStage.downloading);
            case InstallStatus.downloaded:
              state = state.copyWith(stage: FlexibleStage.downloaded);
            case InstallStatus.failed:
              state = state.copyWith(
                stage: FlexibleStage.failed,
                lastError: 'The update could not be downloaded. Please try again.',
              );
            case InstallStatus.canceled:
              state = state.copyWith(stage: FlexibleStage.idle);
            case InstallStatus.installed:
              state = state.copyWith(stage: FlexibleStage.idle, dismissed: true);
            case InstallStatus.pending:
            case InstallStatus.installing:
            case InstallStatus.unknown:
              break;
          }
        },
        onError: (_) {
          // The event channel is absent off Play; silence is correct.
        },
      );
    } catch (_) {
      _installs = null;
    }
  }

  /// Google's full-screen blocking flow. Used for mandatory updates only.
  Future<void> startImmediate() async {
    try {
      final result = await ref.read(playUpdateClientProvider).performImmediateUpdate();
      if (result == AppUpdateResult.inAppUpdateFailed) {
        state = state.copyWith(
          lastError: 'Google Play could not start the update. Check your connection and retry.',
        );
      }
      // `userDeniedUpdate` needs no message: the app stays on the blocking
      // screen, which already explains why it cannot be used.
    } catch (_) {
      state = state.copyWith(
        lastError: 'Google Play is unavailable on this device. Update manually to continue.',
      );
    }
  }

  /// Background download; the app stays usable throughout.
  Future<void> startFlexible() async {
    state = state.copyWith(stage: FlexibleStage.downloading, clearError: true);
    try {
      final result = await ref.read(playUpdateClientProvider).startFlexibleUpdate();
      switch (result) {
        case AppUpdateResult.success:
          state = state.copyWith(stage: FlexibleStage.downloaded);
        case AppUpdateResult.userDeniedUpdate:
          state = state.copyWith(stage: FlexibleStage.idle, dismissed: true);
        case AppUpdateResult.inAppUpdateFailed:
          state = state.copyWith(
            stage: FlexibleStage.failed,
            lastError: 'The update could not be started. Please try again.',
          );
      }
    } catch (_) {
      state = state.copyWith(
        stage: FlexibleStage.failed,
        lastError: 'Google Play is unavailable on this device.',
      );
    }
  }

  /// Restart into the downloaded build.
  Future<void> completeFlexible() async {
    try {
      await ref.read(playUpdateClientProvider).completeFlexibleUpdate();
    } catch (_) {
      state = state.copyWith(
        lastError: 'The update could not be installed. Restart the app to finish.',
      );
    }
  }

  /// "Later" on an optional update. Deliberately has no effect on a mandatory
  /// one — there is no path that sets `dismissed` for a blocking action.
  void dismiss() {
    if (state.action.blocksApp) return;
    state = state.copyWith(dismissed: true);
  }

  /// Check again right now, ignoring the interval.
  ///
  /// The manual "Try again" on the blocking screen: a rep staring at a
  /// maintenance notice should not have to wait out the throttle.
  Future<void> retry() {
    _lastCheck = null;
    return check(force: true);
  }
}

final updateControllerProvider =
    NotifierProvider<UpdateController, UpdateState>(UpdateController.new);
