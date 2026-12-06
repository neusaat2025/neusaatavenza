import 'package:geolocator/geolocator.dart';

/// Open this app's own settings page.
///
/// Wrapped rather than called directly so a camera or notification problem does
/// not have to reach into a location package to be fixed. `Geolocator` is only
/// the plugin that happens to expose the platform intent — on Android this is
/// `ACTION_APPLICATION_DETAILS_SETTINGS`, which is the same page whatever the
/// permission, and on iOS it is the app's settings pane.
///
/// This is the only route back from a permanently denied permission: once a
/// user has refused twice, the system stops showing the prompt entirely and
/// `request…()` returns instantly with the same refusal. Every permission
/// message in the app used to say "enable it in Settings" without offering to
/// take anybody there.
Future<void> openAppSettingsPage() => Geolocator.openAppSettings();
