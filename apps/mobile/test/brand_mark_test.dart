// The tenant's uploaded logo (`iconUrl`) was never rendered anywhere in the
// mobile app — the login screen hardcoded a pill icon and "PharmaRep", and the
// drawer header drew `iconText` on a gradient chip. A tenant that set a logo on
// web saw it on web only.
import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/branding/tenant_branding.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/shared/widgets/brand_mark.dart';

void main() {
  Future<void> pump(WidgetTester tester, TenantBranding branding, {double size = 44}) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.light(),
        home: Scaffold(body: Center(child: BrandMark(branding: branding, size: size))),
      ),
    );
    await tester.pump();
  }

  testWidgets('falls back to the bundled app logo when no tenant logo is set', (tester) async {
    // A tenant that never uploaded a logo now gets the real Neusaat Avenza mark
    // rather than a text chip — this is what puts the logo in the nav drawer
    // header and the tablet rail, not only on the launcher.
    await pump(tester, const TenantBranding(iconText: 'MG'));
    expect(find.byType(Image), findsOneWidget);
    expect(find.text('MG'), findsNothing);
  });

  testWidgets('shows the packaged logo while a tenant logo is loading', (tester) async {
    await pump(tester, const TenantBranding(
      iconText: 'avenza',
      iconUrl: 'https://example.test/logo.png',
    ));
    await tester.pump();
    expect(
      find.byWidgetPredicate((widget) =>
          widget is Image && widget.image is AssetImage),
      findsOneWidget,
    );
  });

  testWidgets('renders an image when a logo URL is set', (tester) async {
    await pump(tester, const TenantBranding(iconUrl: 'https://example.test/logo.png'));
    expect(find.byType(CachedNetworkImage), findsOneWidget);
  });

  testWidgets('never shows a blank square while the logo loads', (tester) async {
    // The network image cannot resolve in this test, so this exercises the
    // loading/error path — the one that matters on a slow field connection.
    await pump(tester, const TenantBranding(
      iconText: 'MG',
      iconUrl: 'https://example.test/logo.png',
    ));
    await tester.pump(const Duration(milliseconds: 50));
    expect(
      find.byWidgetPredicate((widget) =>
          widget is Image && widget.image is AssetImage),
      findsOneWidget,
    );
  });

  testWidgets('honours the requested size', (tester) async {
    await pump(tester, const TenantBranding(iconText: 'MG'), size: 56);
    final box = tester.getSize(find.byType(BrandMark));
    expect(box.width, 56);
    expect(box.height, 56);
  });
}
