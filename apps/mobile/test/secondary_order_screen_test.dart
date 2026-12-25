// The Secondary Orders screen, rebuilt against Primary Orders.
//
// What was there before: ten status tabs, every one of them rendering the same
// unfiltered provider and then narrowing it in Dart. The fetch was capped at 50
// rows with no paging, so an order past the cap was invisible in *every* tab —
// "All" included — and no figure on the screen described more than those 50.
// The API had supported server-side status/chemist/stockist/rep/date filtering
// with real pagination the whole time, plus a `/summary` endpoint no client had
// ever called.
//
// These pin the parts that would fail silently: a filter that never reaches the
// query, a provider key that ignores a field, a share message with a closure
// interpolated into it.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/pob_api.dart';
import 'package:pharmarep_mobile/features/pob/pob_share.dart';

PobOrder pob({
  String id = 'ckabcdef123456',
  String? invoiceNo,
  String chemist = 'Apollo Pharmacy',
  String status = 'booked',
  double total = 12500,
  String? phone = '98765 43210',
  String? lastSharedStatus,
  bool needsShare = true,
  String? stockist = 'Metro Distributors',
}) =>
    PobOrder.fromJson({
      'id': id,
      'chemist': {'id': 'c1', 'name': chemist, 'city': 'Pune', 'tier': 'A', 'phone': phone},
      'stockist': stockist == null ? null : {'id': 's1', 'name': stockist, 'city': 'Pune'},
      'status': status,
      'orderDate': '2026-08-16T04:00:00.000Z',
      'invoiceNo': invoiceNo,
      'items': const [],
      'totalValue': total,
      'lastSharedStatus': lastSharedStatus,
      'needsShare': needsShare,
    });

void main() {
  group('filters are the provider key, so changing one refetches', () {
    test('every narrowing field takes part in equality', () {
      // A field left out of `==` is a filter that silently does nothing: the
      // provider hands back the previous result because the key looks unchanged.
      const base = PobFilters();
      final variants = <String, PobFilters>{
        'status': base.copyWith(status: () => 'booked'),
        'chemistId': base.copyWith(chemistId: () => 'c1'),
        'stockistId': base.copyWith(stockistId: () => 's1'),
        'repId': base.copyWith(repId: () => 'r1'),
        'from': base.copyWith(from: () => DateTime(2026, 8, 1)),
        'to': base.copyWith(to: () => DateTime(2026, 8, 31)),
        'q': base.copyWith(q: () => 'apollo'),
        'needsShare': base.copyWith(needsShare: true),
        'page': base.copyWith(page: 2),
      };
      variants.forEach((field, filters) {
        expect(filters == base, isFalse, reason: '$field does not affect equality');
        expect(filters.hashCode == base.hashCode, isFalse, reason: '$field is missing from hashCode');
      });
    });

    test('a nullable field can be cleared, not only set', () {
      // The closure form is what distinguishes "leave unchanged" from "set to
      // null" — passing null directly can only ever mean the former.
      final withStatus = const PobFilters().copyWith(status: () => 'booked');
      expect(withStatus.copyWith(status: () => null).status, isNull);
      expect(withStatus.copyWith(page: 2).status, 'booked');
    });

    test('isEmpty accounts for every filter, so "clear" is offered honestly', () {
      expect(const PobFilters().isEmpty, isTrue);
      expect(const PobFilters(needsShare: true).isEmpty, isFalse);
      expect(const PobFilters(q: 'apollo').isEmpty, isFalse);
      expect(const PobFilters(status: 'booked').isEmpty, isFalse);
    });
  });

  group('the page model carries what paging needs', () {
    test('reads the server totals rather than counting the rows in hand', () {
      final page = PobPage.fromJson({
        'items': [], 'page': 2, 'total': 137, 'totalPages': 7,
      });
      expect(page.total, 137);
      expect(page.totalPages, 7);
      expect(page.hasMore, isTrue);
    });

    test('the last page reports no more', () {
      final page = PobPage.fromJson({'items': [], 'page': 7, 'total': 137, 'totalPages': 7});
      expect(page.hasMore, isFalse);
    });
  });

  group('the summary model', () {
    final summary = PobSummary.fromJson({
      'totalOrders': 137,
      'monthOrders': 12,
      'totalMonthValue': 45000,
      'totalValue': 610000,
      'pendingBooking': 3,
      'statusBreakdown': {'booked': 40, 'draft': 3},
      'statusValue': {'booked': 180000.5},
    });

    test('reads counts and values per status', () {
      expect(summary.countOf('booked'), 40);
      expect(summary.valueOf('booked'), 180000.5);
    });

    test('an absent status reads zero rather than throwing', () {
      expect(summary.countOf('returned'), 0);
      expect(summary.valueOf('returned'), 0);
    });
  });

  group('what the client knows about sharing', () {
    test('the chemist phone is read, without which a share has nowhere to go', () {
      expect(pob().chemistPhone, '98765 43210');
    });

    test('a draft is never awaiting a share', () {
      expect(pob(status: 'draft').awaitingShare, isFalse);
      expect(pob(status: 'draft').canShare, isFalse);
    });

    test('no phone on file means it cannot be shared', () {
      expect(pob(phone: null).canShare, isFalse);
      expect(pob(phone: '').canShare, isFalse);
    });

    test('needsShare comes from the server, not recomputed here', () {
      // Both clients must ask the same question the same way; deriving it again
      // in Dart is how the banner's count and the filtered rows drift apart.
      expect(pob(needsShare: false).awaitingShare, isFalse);
      expect(pob(needsShare: true).awaitingShare, isTrue);
    });
  });

  group('the message a chemist actually receives', () {
    test('interpolates the reference, not the function', () {
      // `'Order $pobRef(order)'` is valid Dart that interpolates the *closure*
      // and then the literal `(order)` — the analyzer accepts it happily.
      final body = composePobMessage(pob(invoiceNo: 'INV-9'));
      expect(body, contains('Order INV-9'));
      expect(body, isNot(contains('Closure')));
      expect(body, isNot(contains('(order)')));
    });

    test('falls back to the id tail, matching what the server sends', () {
      // The automatic WhatsApp message uses `id.slice(-6).toUpperCase()`. A
      // different rule here would show one chemist two references for one order.
      expect(pobRef(pob(id: 'ckabcdef123456')), '123456');
    });

    test('a short id is used whole rather than crashing on substring', () {
      expect(pobRef(pob(id: 'ab12')), 'AB12');
    });

    test('a blank invoice number is treated as absent', () {
      expect(pobRef(pob(invoiceNo: '   ')), '123456');
    });

    test('names the chemist and the current status', () {
      final body = composePobMessage(pob(status: 'in_transit'));
      expect(body, startsWith('Hello Apollo Pharmacy,'));
      expect(body, contains('In Transit'));
    });

    test('quotes no outstanding balance, because a POB order has none', () {
      // Secondary orders carry no payment ledger. Quoting a balance here would
      // be inventing a figure the record does not hold.
      expect(composePobMessage(pob()), isNot(contains('Outstanding')));
    });

    test('is signed with the company name', () {
      expect(composePobMessage(pob(), companyName: 'Medigrand'),
          endsWith('Thank you,\nMedigrand'));
    });

    test('an unsigned message still reads as a complete sentence', () {
      expect(composePobMessage(pob()), endsWith('Thank you'));
    });

    test('a digest greets once and covers every order', () {
      final body = composePobBulkMessage([
        pob(id: 'aaaaaa111111', invoiceNo: 'INV-1'),
        pob(id: 'bbbbbb222222', invoiceNo: 'INV-2', status: 'delivered'),
      ], companyName: 'Medigrand');
      expect('Hello'.allMatches(body).length, 1);
      expect(body, contains('INV-1'));
      expect(body, contains('INV-2'));
      expect(body, contains('2 orders'));
      expect(body, endsWith('Thank you,\nMedigrand'));
    });

    test('a digest reads correctly for a single order', () {
      expect(composePobBulkMessage([pob()]), contains('1 order:'));
    });
  });

  group('the screen is wired the way primary orders is', () {
    final screen = File('lib/features/pob/pob_screen.dart').readAsStringSync();
    final api = File('lib/core/api/pob_api.dart').readAsStringSync();

    test('the ten client-filtered status tabs are gone', () {
      // They rendered one unfiltered provider ten times and narrowed it in
      // Dart. Matched against code, not prose: the first version of this test
      // passed on a comment that merely *mentioned* TabBar.
      expect(screen, isNot(contains('TabBar(')));
      expect(screen, isNot(contains('TabBarView(')));
      expect(screen, isNot(contains('TabController(')));
      expect(screen, isNot(contains('SingleTickerProviderStateMixin')));
      expect(screen, isNot(contains('all.where((o) => o.status == status)')));
    });

    test('status filtering reaches the query instead', () {
      expect(api, contains("if (filters.status != null) 'status': filters.status"));
      expect(screen, contains('_filters.status == status ? null : status'));
    });

    test('search reaches the query', () {
      expect(api, contains("'q': filters.q"));
    });

    test('paging is real, not a hard 50-row cap', () {
      expect(api, contains("'page': filters.page"));
      expect(api, contains('class PobPage'));
      expect(screen, contains('_loadMore('));
      expect(screen, contains('accumulate'));
    });

    test('every filter change restarts paging', () {
      // Page 3 of an old result set describes nothing in a new one.
      expect(screen, contains('void _resetPaging()'));
      final apply = screen.substring(screen.indexOf('void _apply(PobFilters next)'));
      expect(apply.substring(0, 200), contains('_resetPaging()'));
    });

    test('refresh returns to page one before refetching', () {
      final fn = screen.substring(screen.indexOf('onRefresh: () async {'));
      expect(fn.substring(0, 500), contains('_resetPaging()'));
    });

    test('the summary endpoint is actually called', () {
      expect(api, contains('pobSummaryProvider'));
      expect(screen, contains('ref.watch(pobSummaryProvider)'));
    });

    test('one gradient panel, as on Primary Orders and the Daily Plan', () {
      expect(screen, contains('gradient: AppGradients.brand'));
      expect(screen, contains('class _PobHero'));
    });

    test('a failed summary says so instead of rendering nothing', () {
      expect(screen, contains('Totals unavailable'));
    });

    test('the create-form chemist picker is server-backed, not a Dart take(10)', () {
      // It watched a single unfiltered fetch capped at 100, narrowed it in Dart
      // and then showed the first ten matches — so a tenant past 100 chemists
      // had some no search could reach.
      expect(screen, contains('chemistsFilteredProvider'));
      // Matched against code, not prose. Both `.take(10)` and
      // `chemistsListProvider` still appear in the comments explaining why they
      // were removed, so the bare strings are not evidence of anything — only a
      // `ref.watch` of the capped provider is.
      expect(screen, isNot(contains('filtered.take(10)')));
      expect(screen, isNot(contains('ref.watch(chemistsListProvider)')));
    });

    test('no field on this screen is still a raw dropdown menu', () {
      // Product *and* stockist were both `DropdownButtonFormField`s; fixing
      // only the one being looked at is how the other survives a refactor.
      expect(screen, isNot(contains('DropdownButtonFormField')));
      final card = screen.substring(
        screen.indexOf('class _LineCard'),
        screen.indexOf('class _SchemePicker'),
      );
      expect(card, isNot(contains('_PobPickerField(')));
      expect(screen, contains('showProductMultiPickerSheet('));
    });

    test('multi-selection fills the fixed PTR from the product master', () {
      final select = screen.substring(screen.indexOf('Future<void> _selectProducts('));
      expect(select.substring(0, 1800), contains('..ptr = product.ptr ?? 0'));
      final card = screen.substring(
        screen.indexOf('class _LineCard'),
        screen.indexOf('class _SchemePicker'),
      );
      expect(card, contains('fixed master price'));
      expect(card, isNot(contains("labelText: 'PTR ₹'")));
    });

    test('secondary selection does not mislabel company stock as stockist stock', () {
      final select = screen.substring(screen.indexOf('Future<void> _selectProducts('));
      expect(select.substring(0, 1800), isNot(contains('showCompanyStock: true')));
    });

    test('sharing is confirmed before it is recorded', () {
      // A deep link reports that WhatsApp opened, never that send was pressed.
      final fn = screen.substring(screen.indexOf('Future<void> _shareOrder('));
      final body = fn.substring(0, fn.indexOf('Future<void> _shareAllPending('));
      final confirmAt = body.indexOf('confirmSent(');
      final markAt = body.indexOf('markShared(');
      expect(confirmAt, greaterThan(0));
      expect(markAt, greaterThan(confirmAt));
    });

    test('bulk sends one message per chemist, not per order', () {
      expect(screen, contains('byChemist.putIfAbsent(o.chemistId'));
      expect(screen, contains('composePobBulkMessage(orders,'));
    });

    test('bulk covers everything matching the filters, not the loaded page', () {
      expect(api, contains('pendingShare('));
      final fn = screen.substring(screen.indexOf('Future<void> _shareAllPending('));
      expect(fn.substring(0, 900), contains('pendingShare(_filters)'));
    });

    test('the catch-up run is capped, and says so rather than stopping quietly', () {
      expect(api, contains('int cap = 200'));
      expect(screen, contains('More remain beyond this batch'));
    });

    test('both share paths sign with the company name', () {
      expect(screen, contains('composePobMessage(order, companyName: _companyName)'));
      expect(screen, contains('composePobBulkMessage(orders, companyName: company)'));
    });

    test('branding is subscribed to, not read cold at share time', () {
      expect(screen, contains('ref.watch(tenantBrandingProvider)'));
    });

    test('the live create form can apply a scheme', () {
      // There were two secondary-order forms. `SecondaryOrderFormSheet` had a
      // full scheme picker and was wired to nothing; `CreatePobSheet` — the one
      // the screen actually opens — had no scheme field at all, so every order
      // booked on mobile went out with `schemeId: null` regardless of what
      // schemes the tenant was running.
      final form = screen.substring(screen.indexOf('class _CreatePobSheetState'));
      expect(form, contains('String? _schemeId'));
      expect(form, contains('applicableSchemesProvider'));
      expect(screen, contains('class _SchemePicker'));
    });

    test('the scheme reaches both create and update', () {
      final submit = screen.substring(screen.indexOf('Future<void> _submit('));
      expect('schemeId: _schemeId'.allMatches(submit.substring(0, 2500)).length, 2);
    });

    test('eligibility is the server\'s answer, not a client-side filter', () {
      // The rules (dates, active flag, thresholds, product scope, chemist tier,
      // primary-vs-secondary) live with the scheme definition, and the save
      // enforces the same set — so anything offered here will save.
      expect(screen, isNot(contains('schemesListProvider')));
      expect(screen, contains('applicableSchemesProvider(('));
    });

    test('changing the basket drops a scheme that may no longer qualify', () {
      // A quantity-break scheme stops qualifying the moment a line falls below
      // its minimum; carrying the stale choice into save would 422.
      final products = screen.substring(screen.indexOf('_ProductsStep('));
      expect(products.substring(0, 600), contains('_schemeId = null'));
    });

    test('amending a draft keeps the scheme it was saved with', () {
      final init = screen.substring(screen.indexOf('void initState()'));
      expect(init.substring(0, 2000), contains('_schemeId = initial.schemeId'));
    });

    test('no scheme available is said, not hidden', () {
      // An absent picker reads as "this app has no schemes"; the rep needs to
      // know it is this order that does not qualify.
      expect(screen, contains('No scheme applies to this order.'));
    });

    test('the client does not recompute the discount', () {
      // The server derives schemeDiscount and freeQty from the scheme's own
      // conditions. A second implementation on the phone would disagree with
      // the order the rep just created — the worst way to be wrong about money.
      final picker = screen.substring(screen.indexOf('class _SchemePicker'));
      final body = picker.substring(0, picker.indexOf('class _ConfirmStep'));
      expect(body, isNot(contains('discountPct')));
      // The savings shown are the server's own figures for the eligible offer.
      expect(body, contains('selected.payableSavings'));
      expect(body, contains('selected.freeGoodsValue'));
    });

    test('WhatsApp is labelled with WhatsApp', () {
      expect(screen, contains('WhatsAppMark'));
      expect(screen, isNot(contains('Icons.chat')));
    });

    test('the bulk button uses the mark\'s own colours, not a forced tint', () {
      // Tinting the two-tone asset flattens it to a blank disc.
      final button = screen.substring(screen.indexOf('backgroundColor: WhatsAppMark.brandGreen'));
      final icon = button.substring(0, button.indexOf('label: Text'));
      expect(icon, contains('WhatsAppMark(size: 16)'));
      expect(icon, isNot(contains('WhatsAppMark(size: 16, color:')));
    });
  });
}
