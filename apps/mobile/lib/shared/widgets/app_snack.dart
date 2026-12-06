import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// The app's one messenger, wired to `MaterialApp.router` in `main.dart`.
///
/// Snacks in this app are almost always raised *after* an await — a request
/// returned, the camera closed, a dialog was dismissed — by which time the
/// widget that started the action may be rebuilding or gone. Two ways of
/// handling that both fail:
///
///   * `ScaffoldMessenger.of(context)` after the await registers a dependency
///     on an element that may be deactivating, which trips
///     "dependents.isEmpty is not true" in `Element.deactivate()`;
///   * capturing the `ScaffoldMessengerState` *before* the await avoids that,
///     but pins a State that can be replaced — showing a snack through the
///     stale one inserts an overlay entry into a detached overlay, which
///     surfaces as "Duplicate GlobalKeys detected in widget tree".
///
/// A key on the root app outlives every screen, so neither happens.
final rootScaffoldMessengerKey = GlobalKey<ScaffoldMessengerState>();

/// Raise a message with no `BuildContext` at all.
///
/// For anything after an await — a request came back, the camera closed, maps
/// returned — where the widget that started the action may be gone. Having no
/// context to pass is the point: there is nothing stale to hold on to, and the
/// analyzer's `use_build_context_synchronously` warning becomes moot rather
/// than suppressed.
void showGlobalSnack(String message, {bool error = false}) {
  final messenger = rootScaffoldMessengerKey.currentState;
  if (messenger == null) return; // App not mounted (tests, early startup).
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: error ? AppColors.danger : AppColors.brand600,
        behavior: SnackBarBehavior.floating,
      ),
    );
}

void showAppSnack(BuildContext context, String message, {bool error = false, bool? isError}) {
  final danger = isError ?? error;
  // The root messenger when the app is mounted; the local one only as a
  // fallback (widget tests pump a bare MaterialApp with no key).
  final messenger = rootScaffoldMessengerKey.currentState ?? ScaffoldMessenger.of(context);
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: danger ? AppColors.danger : AppColors.brand600,
        behavior: SnackBarBehavior.floating,
        margin: const EdgeInsets.all(AppSpacing.lg),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
      ),
    );
}
