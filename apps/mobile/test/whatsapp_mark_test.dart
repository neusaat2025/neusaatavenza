// The mark renders `assets/whatsappicon/WhatsApp.svg.webp`. A missing asset
// entry in pubspec.yaml, or a corrupt file, fails at load time rather than at
// analysis time — nothing catches that except actually building the widget.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/shared/widgets/whatsapp_mark.dart';

Future<void> paintAt(WidgetTester tester, double size, {Color? color}) async {
  await tester.pumpWidget(MaterialApp(
    home: Center(
      child: RepaintBoundary(
        child: WhatsAppMark(size: size, color: color ?? WhatsAppMark.brandGreen),
      ),
    ),
  ));
  await tester.pump();
}

void main() {
  testWidgets('paints at the sizes the orders screen uses', (tester) async {
    // 16 on the card button and the bulk button, 20 on the pending-share
    // banner icon, 26 in the share sheet.
    for (final size in [16.0, 20.0, 26.0]) {
      await paintAt(tester, size);
      expect(tester.takeException(), isNull, reason: 'threw at ${size}px');
    }
  });

  testWidgets('takes the size it is given', (tester) async {
    await paintAt(tester, 26);
    expect(tester.getSize(find.byType(WhatsAppMark)), const Size(26, 26));
  });

  testWidgets('survives a degenerate size rather than dividing by zero', (tester) async {
    await paintAt(tester, 0);
    expect(tester.takeException(), isNull);
  });

  testWidgets('paints in a caller-supplied colour, for a surface brandGreen would not suit', (tester) async {
    // No caller in this app actually reaches for this — the WhatsApp-green
    // button uses the mark's own colours unaltered, because tinting the whole
    // two-tone asset to one flat colour erases the handset drawn on top of
    // it. Kept as a general capability the widget still has to not crash.
    await paintAt(tester, 16, color: Colors.white);
    expect(tester.takeException(), isNull);
  });

  testWidgets('announces itself to a screen reader', (tester) async {
    final handle = tester.ensureSemantics();
    await paintAt(tester, 20);
    expect(find.bySemanticsLabel('WhatsApp'), findsOneWidget);
    handle.dispose();
  });
}
