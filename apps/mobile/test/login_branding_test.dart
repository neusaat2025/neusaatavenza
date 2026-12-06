// Two defects on the login screen:
//
// 1. It hardcoded "PharmaRep" and a pill icon. The dynamic branding provider
//    reads /users/branding, which needs a token and a resolved user — neither
//    exists before sign-in — so the login screen could never show a tenant's
//    own name or logo. /auth/branding is the public counterpart web uses.
//
// 2. The header text is white, but the content sits in a *centred* scroll view
//    while the gradient behind it was a fixed 280px band. On a tall screen the
//    content starts well below 280, so "Welcome back" rendered white on the
//    light scaffold colour — readable on some devices, invisible on others.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/branding/public_branding.dart';
import 'package:pharmarep_mobile/core/branding/tenant_branding.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/auth/login_screen.dart';
import 'package:pharmarep_mobile/shared/widgets/brand_mark.dart';

void main() {
  Future<void> pumpLogin(
    WidgetTester tester, {
    required TenantBranding branding,
    Size size = const Size(390, 844),
  }) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          publicBrandingProvider.overrideWith((ref) async => branding),
        ],
        child: MaterialApp(theme: AppTheme.light(), home: const LoginScreen()),
      ),
    );
    await tester.pump();
  }

  const tenant = TenantBranding(
    appName: 'Neusaat Avenza',
    title: 'Medigrand Pharma',
    subtitle: 'Field intelligence suite',
    iconText: 'MG',
  );

  testWidgets('shows the tenant name, title and subtitle', (tester) async {
    await pumpLogin(tester, branding: tenant);
    await tester.pump(const Duration(milliseconds: 600));

    expect(find.text('Neusaat Avenza'), findsOneWidget);
    expect(find.text('Medigrand Pharma'), findsOneWidget);
    // The old screen hardcoded these two.
    expect(find.text('PharmaRep'), findsNothing);
    expect(find.text('Welcome back'), findsNothing);
  });

  testWidgets('renders the brand mark', (tester) async {
    // This tenant has no uploaded `iconUrl`, so the mark is the bundled MG
    // Avenza logo rather than a text chip — the same fallback that puts the
    // logo in the nav drawer header and the tablet rail.
    await pumpLogin(tester, branding: tenant);
    await tester.pump(const Duration(milliseconds: 600));
    expect(find.byType(BrandMark), findsOneWidget);
    expect(find.text('MG'), findsNothing);
  });

  testWidgets('falls back to defaults when branding cannot be fetched', (tester) async {
    // The form must still render with no network at all.
    await pumpLogin(tester, branding: const TenantBranding());
    await tester.pump(const Duration(milliseconds: 600));

    expect(find.text('Neusaat Avenza'), findsOneWidget);
    expect(find.text('Sign in'), findsOneWidget);
  });

  for (final size in [const Size(360, 640), const Size(390, 844), const Size(800, 1280)]) {
    testWidgets('header sits on the gradient at ${size.width.toInt()}x${size.height.toInt()}',
        (tester) async {
      await pumpLogin(tester, branding: tenant, size: size);
      await tester.pump(const Duration(milliseconds: 600));

      // The gradient backdrop must cover the full screen, so white header text
      // is on it regardless of where the centred content lands.
      final backdrop = tester.getSize(find.byType(DecoratedBox).first);
      expect(backdrop.height, greaterThanOrEqualTo(size.height));
      expect(backdrop.width, greaterThanOrEqualTo(size.width));
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('shows no demo credentials, in any build', (tester) async {
    // The debug-only hint named an account that no longer exists (BUG-017).
    await pumpLogin(tester, branding: tenant);
    await tester.pump(const Duration(milliseconds: 800));
    expect(find.textContaining('Demo:'), findsNothing);
  });
}
