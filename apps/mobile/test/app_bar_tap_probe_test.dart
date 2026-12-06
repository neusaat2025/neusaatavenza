// Regression probe for the shared top app bar.
//
// This exercises the real `PrAppBar` (not a copy of it). The action widgets are
// stand-ins sized to match what `AppShell` passes — bell 48, avatar 48, and the
// sync pill ~90 only when unhealthy — because those are ConsumerWidgets that
// would need the whole provider graph. Width is the thing under test here, so
// stand-ins of the right width are the honest reduction.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_app_bar.dart';

void main() {
  // Long enough that it always ellipsizes, so its painted width equals the
  // width the bar actually allotted it.
  const longTitle = 'Business Performance Overview';

  Future<void> pumpBar(
    WidgetTester tester, {
    required Size size,
    required bool compact,
    VoidCallback? onSearch,
    VoidCallback? onMenu,
    VoidCallback? onAvatar,
    VoidCallback? onBell,
    int unread = 0,
    // SyncStatusBadge renders nothing on compact while everything is synced.
    bool syncHealthy = true,
  }) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.light(),
        home: Scaffold(
          // A drawer is what made AppBar auto-insert a second hamburger next to
          // the rail's own. Keep it here so that regression stays covered.
          drawer: const Drawer(child: SizedBox()),
          body: Row(
            children: [
              // The rail is tablet-only now; on compact it must not be there.
              if (!compact) Container(width: 68, color: const Color(0xFFEDF1F8)),
              Expanded(
                child: Column(
                  children: [
                    PrAppBar(
                      title: longTitle,
                      subtitle: 'Synced 2 min ago',
                      onSearch: onSearch,
                      leading: compact
                          ? IconButton(
                              tooltip: 'Navigation menu',
                              onPressed: onMenu,
                              icon: const Icon(Icons.menu_rounded),
                            )
                          : const SizedBox.shrink(),
                      actions: [
                        // SyncStatusBadge: absent on compact while healthy,
                        // full labelled pill otherwise.
                        if (!compact || !syncHealthy)
                          const SizedBox(
                            width: 90,
                            child: Center(child: Text('Synced')),
                          ),
                        if (unread == 0)
                          IconButton(
                            onPressed: onBell,
                            icon: const Icon(Icons.notifications_none_rounded),
                          )
                        else
                          Badge.count(
                            count: unread,
                            child: IconButton(
                              onPressed: onBell,
                              icon: const Icon(Icons.notifications_rounded),
                            ),
                          ),
                        IconButton(
                          onPressed: onAvatar,
                          icon: const CircleAvatar(radius: 16, child: Text('ME')),
                        ),
                      ],
                    ),
                    const Expanded(child: SizedBox.expand()),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('renders exactly one menu button on a phone', (tester) async {
    await pumpBar(tester, size: const Size(360, 800), compact: true);

    // AppBar auto-inserts a drawer button whenever a Scaffold.drawer exists and
    // no leading is given. PrAppBar must suppress that when the shell supplies
    // its own, or the user sees two hamburgers.
    expect(find.byIcon(Icons.menu_rounded), findsOneWidget);
    expect(find.byTooltip('Open navigation menu'), findsNothing);
  });

  testWidgets('title keeps a usable width at 360dp', (tester) async {
    await pumpBar(tester, size: const Size(360, 800), compact: true);

    final width = tester.getSize(find.text(longTitle)).width;
    // Before bottom navigation, the 68dp rail plus five actions left the title
    // ~6dp and it rendered as "0…". 160 is roughly "a couple of words", and is
    // the budget any future action has to fit under.
    expect(width, greaterThanOrEqualTo(160),
        reason: 'title was allotted only ${width}dp at 360dp');
  });

  testWidgets('bar actions are hit-testable on a phone', (tester) async {
    var menu = 0;
    var search = 0;
    var bell = 0;
    var avatar = 0;
    await pumpBar(
      tester,
      size: const Size(360, 800),
      compact: true,
      onMenu: () => menu++,
      onSearch: () => search++,
      onBell: () => bell++,
      onAvatar: () => avatar++,
    );

    await tester.tap(find.byIcon(Icons.menu_rounded));
    await tester.pump();
    await tester.tap(find.byIcon(Icons.search_rounded));
    await tester.pump();
    await tester.tap(find.byIcon(Icons.notifications_none_rounded));
    await tester.pump();
    await tester.tap(find.text('ME'));
    await tester.pump();

    expect(menu, 1, reason: 'menu must be tappable');
    expect(search, 1, reason: 'search must be tappable');
    expect(bell, 1, reason: 'notifications must be tappable');
    expect(avatar, 1, reason: 'profile avatar must be tappable');
  });

  testWidgets('bell shows the unread count and keeps the title readable', (tester) async {
    await pumpBar(tester, size: const Size(360, 800), compact: true, unread: 7);

    expect(find.text('7'), findsOneWidget, reason: 'unread count must be visible');
    expect(find.byIcon(Icons.notifications_rounded), findsOneWidget);
    expect(tester.getSize(find.text(longTitle)).width, greaterThanOrEqualTo(160));
  });

  testWidgets('sync pill appears on a phone when sync is unhealthy', (tester) async {
    await pumpBar(tester, size: const Size(360, 800), compact: true, syncHealthy: true);
    expect(find.text('Synced'), findsNothing,
        reason: 'a healthy sync state should not spend 90dp saying so');

    await pumpBar(tester, size: const Size(360, 800), compact: true, syncHealthy: false);
    expect(find.text('Synced'), findsOneWidget,
        reason: 'sync must still surface when something is wrong');
  });

  testWidgets('tablet keeps the rail, the sync pill, and no hamburger', (tester) async {
    await pumpBar(tester, size: const Size(768, 1024), compact: false);

    expect(find.byIcon(Icons.menu_rounded), findsNothing);
    expect(find.byIcon(Icons.notifications_none_rounded), findsOneWidget);
    expect(find.text('Synced'), findsOneWidget);
    expect(tester.getSize(find.text(longTitle)).width, greaterThanOrEqualTo(120));
  });

  testWidgets('bar does not overflow on a 320dp phone', (tester) async {
    await pumpBar(tester, size: const Size(320, 640), compact: true);
    // A RenderFlex overflow pushes children outside the parent box, where they
    // silently stop being hit-testable.
    expect(tester.takeException(), isNull);
  });

  testWidgets('content starts directly under the bar, not a status bar lower', (tester) async {
    // BoxScrollView adopts MediaQuery.padding whenever a ListView is built
    // without explicit padding. Below the shell's bar that inset has already
    // been consumed, so leaving it in MediaQuery pushed every such screen down
    // by a second copy of the status bar height. AppShell strips it with
    // MediaQuery.removePadding; this pins that composition.
    const statusBar = 40.0;
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    Future<double> firstItemTop({required bool stripInset}) async {
      const bar = PrAppBar(title: 'My Agent', subtitle: 'Overview');
      final list = ListView(
        children: const [SizedBox(height: 100, child: Text('first card'))],
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.light(),
          home: MediaQuery(
            data: const MediaQueryData(padding: EdgeInsets.only(top: statusBar)),
            child: Scaffold(
              body: Column(
                children: [
                  bar,
                  Expanded(
                    child: stripInset
                        ? MediaQuery.removePadding(
                            context: tester.element(find.byType(Scaffold)),
                            removeTop: true,
                            child: list,
                          )
                        : list,
                  ),
                ],
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      return tester.getTopLeft(find.text('first card')).dy;
    }

    final withInset = await firstItemTop(stripInset: false);
    final stripped = await firstItemTop(stripInset: true);

    expect(withInset - stripped, statusBar,
        reason: 'the un-stripped list is pushed down by a phantom status bar');
  });
}
