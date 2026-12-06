// The shell must track the *top* of the navigation stack, not the page beneath
// it. Inside a ShellRoute, an imperative push leaves `state.matchedLocation`
// pinned to the previous route while `state.uri.path` follows the push. Reading
// the wrong one drew a second app bar above pushed screens like /profile and
// /notifications, left ~75dp of dead space between the two bars, and froze the
// bottom-nav selection on the old destination.
//
// This pins the router behaviour AppShell depends on. It deliberately does not
// pump AppShell itself — that needs the whole provider graph — so it guards the
// contract rather than the widget.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';

void main() {
  late List<GoRouterState> seen;

  GoRouter buildRouter() {
    seen = [];
    return GoRouter(
      initialLocation: '/dashboard',
      routes: [
        ShellRoute(
          builder: (context, state, child) {
            seen.add(GoRouterState.of(context));
            return Scaffold(body: child);
          },
          routes: [
            GoRoute(path: '/dashboard', builder: (_, __) => const Text('dash')),
            GoRoute(path: '/profile', builder: (_, __) => const Text('profile')),
            GoRoute(path: '/dcr', builder: (_, __) => const Text('dcr')),
          ],
        ),
      ],
    );
  }

  testWidgets('uri.path follows a push while matchedLocation does not', (tester) async {
    final router = buildRouter();
    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();

    router.push('/profile');
    await tester.pumpAndSettle();

    final state = seen.last;
    expect(state.uri.path, '/profile',
        reason: 'uri.path is the value AppShell must read');
    expect(state.matchedLocation, '/dashboard',
        reason: 'matchedLocation is stale on push — this is why the bug existed');
  });

  testWidgets('a pushed non-module route resolves to no module', (tester) async {
    final router = buildRouter();
    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();

    router.push('/profile');
    await tester.pumpAndSettle();

    // No module means AppShell renders no PrAppBar, so the pushed screen's own
    // AppBar is the only one — which is what gives it a working back arrow.
    expect(AppModules.forPath(seen.last.uri.path), isNull);
    expect(AppModules.forPath(seen.last.matchedLocation), isNotNull,
        reason: 'the stale value would have drawn a Dashboard bar');
  });

  testWidgets('a pushed module route resolves to that module', (tester) async {
    final router = buildRouter();
    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();

    router.push('/dcr');
    await tester.pumpAndSettle();

    // Pushing a module route should retitle the bar and move the bottom-nav
    // selection, rather than leaving both on the previous destination.
    expect(AppModules.forPath(seen.last.uri.path)?.label, 'DCR');
  });

  testWidgets('go navigation is unaffected', (tester) async {
    final router = buildRouter();
    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();

    router.go('/dcr');
    await tester.pumpAndSettle();

    expect(seen.last.uri.path, '/dcr');
    expect(seen.last.matchedLocation, '/dcr');
  });
}
