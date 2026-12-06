import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/db/sync_notifier.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/shared/widgets/offline_banner.dart';

/// Lets a test pin the sync state without touching connectivity plugins.
class _FakeSyncNotifier extends SyncNotifier {
  _FakeSyncNotifier(super.ref, SyncState initial) {
    state = initial;
  }
}

void main() {
  /// Reproduces the shell layout: an app bar, the banner directly below it, and
  /// the page content below that. [topPadding] stands in for the status bar
  /// inset, which the real app bar consumes but MediaQuery still reports to
  /// this banner.
  Future<void> pumpShellLike(
    WidgetTester tester,
    SyncState sync,
    VoidCallback onTap, {
    double topPadding = 0,
  }) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          syncNotifierProvider.overrideWith((ref) => _FakeSyncNotifier(ref, sync)),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          home: MediaQuery(
            data: MediaQueryData(padding: EdgeInsets.only(top: topPadding)),
            child: Scaffold(
              body: Column(
                children: [
                  SizedBox(
                    height: 56,
                    child: Center(
                      child: ElevatedButton(
                        onPressed: onTap,
                        child: const Text('bar action'),
                      ),
                    ),
                  ),
                  const OfflineBanner(),
                  const Expanded(child: SizedBox.expand()),
                ],
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('hidden offline banner occupies no vertical space', (tester) async {
    // Regression, and the expensive one: the banner used to hide itself with
    // AnimatedSlide + AnimatedOpacity, neither of which removes it from
    // layout. The parent Column reserved its full height on every route, which
    // showed up on-device as ~70dp of blank between the app bar and the first
    // card, app-wide.
    await pumpShellLike(tester, const SyncState(), () {}, topPadding: 35);

    expect(tester.getSize(find.byType(OfflineBanner)).height, 0);
  });

  testWidgets('visible banner does not re-apply the status bar inset', (tester) async {
    // The banner sits below an AppBar that already consumed the top inset, but
    // MediaQuery still reports it here — an inner SafeArea therefore added a
    // phantom 35dp. Height must depend only on the banner's own content.
    await pumpShellLike(
      tester,
      const SyncState(status: SyncStatus.offline),
      () {},
      topPadding: 35,
    );

    expect(tester.getSize(find.byType(OfflineBanner)).height, lessThan(60));
  });

  testWidgets('hidden offline banner does not swallow taps on the bar above it', (tester) async {
    var taps = 0;
    await pumpShellLike(tester, const SyncState(), () => taps++);

    await tester.tap(find.text('bar action'));
    await tester.pump();

    expect(taps, 1, reason: 'the hidden offline banner must not absorb pointer events');
  });

  testWidgets('visible offline banner still shows its message', (tester) async {
    await pumpShellLike(
      tester,
      const SyncState(status: SyncStatus.offline, pending: 2),
      () {},
    );

    expect(find.textContaining('Offline mode'), findsOneWidget);
    expect(find.textContaining('2 items queued'), findsOneWidget);
  });

  testWidgets('bar above remains tappable while the banner is visible', (tester) async {
    var taps = 0;
    await pumpShellLike(
      tester,
      const SyncState(status: SyncStatus.offline),
      () => taps++,
    );

    await tester.tap(find.text('bar action'));
    await tester.pump();

    expect(taps, 1);
  });
}
