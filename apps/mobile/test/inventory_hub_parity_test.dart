// Inventory Hub previously showed only `/inventory/company` as a flat
// read-only list via the generic module screen — no batch breakdown, no
// Stockist/Chemist/Expiry/Gap tabs, no GRN/adjust/CRUD actions, and Batch
// Tracking was similarly read-only. These tests pin the client-side derived
// values — the ones NOT returned directly by the API and easy to drift from
// web's own component logic — against apps/web/app/(app)/inventory/page.tsx
// and apps/web/app/(app)/batches/page.tsx.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/batches_api.dart';
import 'package:pharmarep_mobile/core/api/inventory_api.dart';
import 'package:pharmarep_mobile/core/api/products_api.dart';

void main() {
  group('CompanyStockItem — derived low/critical/value', () {
    CompanyStockItem product({required int stock, required int reorderThreshold, double? pts, double mrp = 100}) =>
        CompanyStockItem.fromJson({
          'id': 'p1', 'name': 'Amoxil', 'category': 'Antibiotic',
          'stock': stock, 'reorderThreshold': reorderThreshold,
          'mrp': mrp, 'pts': pts, 'packSize': 1, 'batches': [],
        });

    test('critical is stock <= reorderThreshold * 0.5', () {
      expect(product(stock: 50, reorderThreshold: 100).isCritical, isTrue);
      expect(product(stock: 51, reorderThreshold: 100).isCritical, isFalse);
    });

    test('low is stock <= reorderThreshold (critical implies low)', () {
      expect(product(stock: 100, reorderThreshold: 100).isLow, isTrue);
      expect(product(stock: 101, reorderThreshold: 100).isLow, isFalse);
      expect(product(stock: 50, reorderThreshold: 100).isLow, isTrue,
          reason: 'a critical product must also read as low');
    });

    test('stock value prefers PTS over MRP, matching web', () {
      expect(product(stock: 10, reorderThreshold: 5, pts: 40, mrp: 100).stockValue, 400);
      expect(product(stock: 10, reorderThreshold: 5, pts: null, mrp: 100).stockValue, 1000);
    });

    test('stock bar percent is stock / (reorderThreshold * 3), capped at 100', () {
      expect(product(stock: 150, reorderThreshold: 100).stockBarPercent, 50);
      expect(product(stock: 900, reorderThreshold: 100).stockBarPercent, 100,
          reason: 'web clamps with Math.min(100, …)');
    });
  });

  group('CompanyBatchSummary — expanded-table tier, distinct from ExpiryBadge', () {
    CompanyBatchSummary batch(int daysLeft) => CompanyBatchSummary.fromJson({
          'id': 'b1', 'batchNo': 'B1', 'availableQty': 10,
          'expiryDate': DateTime.now().toIso8601String(), 'status': 'active', 'daysLeft': daysLeft,
        });

    test('expired at or below zero, critical to 30, warning to 90, else good', () {
      expect(batch(0).tier, 'expired');
      expect(batch(-5).tier, 'expired');
      expect(batch(30).tier, 'critical');
      expect(batch(31).tier, 'warning');
      expect(batch(90).tier, 'warning');
      expect(batch(91).tier, 'good');
    });
  });

  group('Batch (batch tracker) — ExpiryBadge tiering, a *different* scale', () {
    // Batches' own `ExpiryBadge` has five tiers, not four — 91-180 is its own
    // "warning, not bold" band that the Company tab's expanded view doesn't
    // have. Conflating the two would be a real regression.
    Batch batch({required DateTime expiry, BatchStatus status = BatchStatus.active}) => Batch.fromJson({
          'id': 'b1', 'batchNo': 'B1', 'productId': 'p1',
          'expiryDate': expiry.toIso8601String(), 'quantity': 100, 'availableQty': 100,
          'status': status.wire, 'daysLeft': 0,
        });

    // No padding hours: `daysLeftNow` uses `ceil()`, so adding even a couple
    // of extra hours on top of a whole number of days pushes the result into
    // the next day and silently shifts every boundary in this test.
    DateTime inDays(int d) => DateTime.now().add(Duration(days: d));

    test('five distinct tiers: expired, danger, warning-bold, warning, muted', () {
      expect(batch(expiry: inDays(-1)).expiryTier, 'expired');
      expect(batch(expiry: inDays(30)).expiryTier, 'danger');
      expect(batch(expiry: inDays(90)).expiryTier, 'warning-bold');
      expect(batch(expiry: inDays(180)).expiryTier, 'warning');
      expect(batch(expiry: inDays(181)).expiryTier, 'muted');
    });

    test('isPastActive only fires when status is still active past expiry', () {
      expect(batch(expiry: inDays(-1), status: BatchStatus.active).isPastActive, isTrue);
      expect(batch(expiry: inDays(-1), status: BatchStatus.expired).isPastActive, isFalse,
          reason: 'already corrected — no warning needed');
      expect(batch(expiry: inDays(30), status: BatchStatus.active).isPastActive, isFalse);
    });

    test('status maps to its exact wire value and label', () {
      expect(BatchStatus.fromWire('quarantine'), BatchStatus.quarantine);
      expect(BatchStatus.fromWire('recalled').label, 'Recalled');
      expect(BatchStatus.fromWire('nonsense'), BatchStatus.active,
          reason: 'unknown values fall back rather than throwing');
    });
  });

  group('recall guard', () {
    // The edit sheet's `_isRecalling` / `_canSubmit` logic isn't exercised by
    // a model test directly (it's UI state), but the reason list it depends
    // on must match web's RECALL_REASONS exactly, since a mismatch would
    // silently accept a reason the API has never seen documented.
    test('exposes the same six recall reasons as web, in order', () {
      expect(recallReasons, [
        'Quality defect / contamination',
        'Labelling error',
        'Principal / manufacturer recall notice',
        'Regulatory authority order',
        'Adverse event report',
        'Other',
      ]);
    });

    test('stock adjust reasons match ADJUST_REASONS exactly', () {
      expect(stockAdjustReasons, [
        'Physical count correction',
        'Damage / spoilage',
        'Transfer to another godown',
        'Sample issue to field',
        'Expiry write-off',
        'Supplier short-shipment correction',
        'Other',
      ]);
    });
  });

  group('ChemistInventoryItem — stockout', () {
    test('stockout is quantity exactly zero', () {
      ChemistInventoryItem item(int qty) => ChemistInventoryItem.fromJson({
            'id': 'i1', 'chemistId': 'c1', 'chemistName': 'Apollo', 'productId': 'p1',
            'productName': 'Amoxil', 'quantity': qty, 'updatedAt': DateTime.now().toIso8601String(),
          });
      expect(item(0).isStockout, isTrue);
      expect(item(1).isStockout, isFalse);
    });
  });

  group('GapItem — trend parsing', () {
    GapItem item(String trend) => GapItem.fromJson({
          'productId': 'p1', 'productName': 'Amoxil', 'primarySales': 1000.0,
          'secondarySales': 800.0, 'gap': 200.0, 'trend': trend,
        });

    test('round-trips the three server-computed trend values', () {
      expect(item('loading').trend, 'loading');
      expect(item('stockout_risk').trend, 'stockout_risk');
      expect(item('balanced').trend, 'balanced');
    });
  });

  group('expiry window options', () {
    test('matches web\'s 30/60/90/180 day pills exactly', () {
      expect(expiryWindowOptions, [30, 60, 90, 180]);
    });
  });

  group('gst rates', () {
    test('matches web\'s GST_RATES exactly', () {
      expect(gstRates, [0.0, 5.0, 12.0, 18.0, 28.0]);
    });
  });
}
