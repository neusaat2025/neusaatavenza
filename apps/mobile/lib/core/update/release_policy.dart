/// What the app should do about its own build.
///
/// The decision is made server-side by `GET /app-release/config` and repeated
/// here so the client can still act on a cached policy while offline. Both
/// implementations read the same two version codes, so they cannot disagree
/// about what "too old" means.
enum UpdateAction {
  /// Nothing to do — the build is current enough.
  none,

  /// A newer build exists. The rep may take it now or carry on.
  optional,

  /// The build is below the minimum supported version and must update before
  /// it can be used.
  mandatory,

  /// The platform is deliberately unavailable. Updating will not help.
  maintenance,
}

extension UpdateActionX on UpdateAction {
  /// Whether the app may be used while this action is outstanding.
  bool get blocksApp => this == UpdateAction.mandatory || this == UpdateAction.maintenance;

  static UpdateAction fromWire(String? value) => switch (value) {
        'mandatory' => UpdateAction.mandatory,
        'optional' => UpdateAction.optional,
        'maintenance' => UpdateAction.maintenance,
        _ => UpdateAction.none,
      };
}

/// The server's answer about this build.
class ReleasePolicy {
  const ReleasePolicy({
    this.action = UpdateAction.none,
    this.latestVersion,
    this.latestVersionCode,
    this.minimumVersion,
    this.minimumVersionCode,
    this.updateMessage,
    this.releaseNotes,
    this.maintenanceMode = false,
    this.maintenanceMessage,
  });

  final UpdateAction action;
  final String? latestVersion;
  final int? latestVersionCode;
  final String? minimumVersion;
  final int? minimumVersionCode;
  final String? updateMessage;
  final String? releaseNotes;
  final bool maintenanceMode;
  final String? maintenanceMessage;

  /// What an install with no reachable policy gets.
  ///
  /// Permissive on purpose: a device that cannot reach the config endpoint —
  /// no signal, a DNS failure, the API down — is a device that carries on
  /// working. The alternative is an outage that locks every rep out of the app
  /// in the field, which is far worse than running a slightly old build.
  static const permissive = ReleasePolicy();

  bool get isEmpty => latestVersionCode == null && minimumVersionCode == null && !maintenanceMode;

  factory ReleasePolicy.fromJson(Map<String, dynamic> json) => ReleasePolicy(
        action: UpdateActionX.fromWire(json['action'] as String?),
        latestVersion: json['latestVersion'] as String?,
        latestVersionCode: (json['latestVersionCode'] as num?)?.toInt(),
        minimumVersion: json['minimumVersion'] as String?,
        minimumVersionCode: (json['minimumVersionCode'] as num?)?.toInt(),
        updateMessage: json['updateMessage'] as String?,
        releaseNotes: json['releaseNotes'] as String?,
        maintenanceMode: json['maintenanceMode'] == true,
        maintenanceMessage: json['maintenanceMessage'] as String?,
      );

  Map<String, dynamic> toJson() => {
        'action': action.name,
        'latestVersion': latestVersion,
        'latestVersionCode': latestVersionCode,
        'minimumVersion': minimumVersion,
        'minimumVersionCode': minimumVersionCode,
        'updateMessage': updateMessage,
        'releaseNotes': releaseNotes,
        'maintenanceMode': maintenanceMode,
        'maintenanceMessage': maintenanceMessage,
      };

  /// Re-derive the action for [versionCode] from this policy's own thresholds.
  ///
  /// Used when replaying a cached policy: the cached `action` was computed for
  /// whichever build was running when it was stored, and an app updated since
  /// then must not keep being told it is out of date.
  UpdateAction actionFor(int? versionCode) => decideAction(
        versionCode: versionCode,
        minimumVersionCode: minimumVersionCode,
        latestVersionCode: latestVersionCode,
        maintenanceMode: maintenanceMode,
      );
}

/// The single rule, shared by the server and the offline path.
///
/// Version *codes*, not names: that is what Play increments and compares, and
/// a name like "1.10.0" sorts before "1.9.0" under any string comparison.
UpdateAction decideAction({
  required int? versionCode,
  required int? minimumVersionCode,
  required int? latestVersionCode,
  bool maintenanceMode = false,
}) {
  // Maintenance outranks everything: taking an update will not help if the
  // backend is deliberately unavailable.
  if (maintenanceMode) return UpdateAction.maintenance;
  if (versionCode == null) return UpdateAction.none;
  if (minimumVersionCode != null && versionCode < minimumVersionCode) {
    return UpdateAction.mandatory;
  }
  if (latestVersionCode != null && versionCode < latestVersionCode) {
    return UpdateAction.optional;
  }
  return UpdateAction.none;
}
