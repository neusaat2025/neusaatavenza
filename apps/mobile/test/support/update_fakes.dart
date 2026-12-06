import 'dart:async';

import 'package:in_app_update/in_app_update.dart';
import 'package:pharmarep_mobile/core/update/app_release_api.dart';
import 'package:pharmarep_mobile/core/update/release_policy.dart';
import 'package:pharmarep_mobile/core/update/update_service.dart';

/// Stands in for the platform exception every Play call throws off-Play.
class PlatformExceptionStub implements Exception {}

/// A Play client that answers from memory instead of a device.
///
/// The real one only responds on an Android build installed from the Play
/// Store, so without this none of the update flows could be exercised at all.
class FakePlayClient implements PlayUpdateClient {
  FakePlayClient({
    this.availability = UpdateAvailability.updateNotAvailable,
    this.installStatus = InstallStatus.unknown,
    this.checkThrows = false,
    this.immediateResult = AppUpdateResult.success,
    this.flexibleResult = AppUpdateResult.success,
    this.startThrows = false,
  });

  UpdateAvailability availability;
  InstallStatus installStatus;
  bool checkThrows;
  AppUpdateResult immediateResult;
  AppUpdateResult flexibleResult;
  bool startThrows;

  int checks = 0;
  int immediateCalls = 0;
  int flexibleCalls = 0;
  int completeCalls = 0;
  final statuses = StreamController<InstallStatus>.broadcast();

  @override
  Future<AppUpdateInfo> checkForUpdate() async {
    checks++;
    if (checkThrows) throw PlatformExceptionStub();
    return AppUpdateInfo(
      updateAvailability: availability,
      immediateUpdateAllowed: true,
      immediateAllowedPreconditions: const [],
      flexibleUpdateAllowed: true,
      flexibleAllowedPreconditions: const [],
      availableVersionCode: 12,
      installStatus: installStatus,
      packageName: 'com.neusaat.avenza',
      clientVersionStalenessDays: 3,
      updatePriority: 3,
    );
  }

  @override
  Future<AppUpdateResult> performImmediateUpdate() async {
    immediateCalls++;
    if (startThrows) throw PlatformExceptionStub();
    return immediateResult;
  }

  @override
  Future<AppUpdateResult> startFlexibleUpdate() async {
    flexibleCalls++;
    if (startThrows) throw PlatformExceptionStub();
    return flexibleResult;
  }

  @override
  Future<void> completeFlexibleUpdate() async {
    completeCalls++;
    if (startThrows) throw PlatformExceptionStub();
  }

  @override
  Stream<InstallStatus> get installStatusStream => statuses.stream;
}

/// A release API backed by memory rather than the network.
class FakeReleaseApi implements AppReleaseApi {
  FakeReleaseApi({this.remote, this.cached, this.fetchThrows = false});

  ReleasePolicy? remote;
  ReleasePolicy? cached;
  bool fetchThrows;
  int fetches = 0;
  ReleasePolicy? written;

  @override
  Future<ReleasePolicy> fetch(BuildIdentity build) async {
    fetches++;
    if (fetchThrows) throw Exception('offline');
    return remote ?? ReleasePolicy.permissive;
  }

  @override
  Future<ReleasePolicy?> readCache() async => cached;

  @override
  Future<void> writeCache(ReleasePolicy policy) async => written = policy;
}
