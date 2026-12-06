// The samples inventory shows the product, and the stock at a glance.
//
// Mobile never rendered the product image at all, even though the API has
// always returned `imageUrl` — a rep picking a sample off a shelf recognises
// the pack before the name. And the tab opened straight into a list with no
// sense of how much stock was in trouble.
//
// The web card had the matching problem in reverse: it rendered the image slot
// only when an image existed, so one card with a picture set the height of its
// whole row, and `object-cover` cropped the packshot to fill a box it did not
// match.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/samples_api.dart';

void main() {
  final screen = File('lib/features/samples/samples_screen.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');

  group('the product image', () {
    test('is rendered on the stock card', () {
      expect(screen, contains('_ProductThumb(url: item.imageUrl)'));
    });

    test('is shown whole rather than cropped', () {
      // A packshot cropped to fill loses the label, which is the part that
      // identifies it.
      expect(screen, contains('fit: BoxFit.contain'));
    });

    test('keeps a fixed slot so cards line up with or without one', () {
      expect(screen, contains('static const double size = 48;'));
    });

    test('falls back to a placeholder when the image fails to load', () {
      // A dead URL must not leave a broken glyph where the product should be —
      // and product images 403'd until very recently.
      expect(screen, contains('errorBuilder:'));
      expect(screen, contains('Icons.medication_outlined'));
    });

    test('shows the placeholder while loading, not a blank box', () {
      expect(screen, contains('loadingBuilder:'));
    });

    test('the model carries the url through', () {
      final item = SampleStockItem.fromJson({
        'id': 'p1',
        'name': 'CardioMax',
        'category': 'Cardiology',
        'mrp': 300,
        'stock': 457,
        'reorderThreshold': 40,
        'status': 'ok',
        'imageUrl': 'https://api.example.com/api/v1/files/products/t1/p1.png',
      });
      expect(item.imageUrl, endsWith('/files/products/t1/p1.png'));
    });

    test('a product with no image parses without one', () {
      final item = SampleStockItem.fromJson({
        'id': 'p2', 'name': 'test', 'category': 'test', 'mrp': 10,
        'stock': 0, 'reorderThreshold': 0, 'status': 'critical',
      });
      expect(item.imageUrl, isNull);
    });
  });

  group('the stock summary', () {
    test('sits above the list', () {
      expect(screen, contains('_StockSummary(items: page.items, total: page.total)'));
    });

    test('breaks stock down by status', () {
      for (final s in ['In stock', 'Low', 'Critical']) {
        expect(screen, contains("stat('$s'"), reason: '$s missing');
      }
    });

    test('counts from the page on screen, not a second request', () {
      // Two sources would let the banner and the cards disagree.
      expect(screen, contains("items.where((i) => i.status == 'critical').length"));
      expect(screen, contains("items.where((i) => i.status == 'low').length"));
    });

    test('says when it is describing a page rather than the catalogue', () {
      // Claiming a breakdown covers everything when it covers one page would be
      // the same overstatement the DCR counts made.
      expect(screen, contains("'\${items.length} of \$total shown'"));
    });
  });
}
