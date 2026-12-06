// The detailing library opens on a summary, like the other field screens.
//
// My Day, DCR and Samples all lead with a banner; this one dropped straight
// into a list, so a manager had no sense of how big the library was or how much
// of it was actually being presented.
//
// `sessionCount` is the figure worth surfacing — a library matters to the
// extent it is used, and an asset nobody has ever opened is the one that needs
// reviewing or retiring.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final screen = File('lib/features/detailing/detailing_screen.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');

  group('the summary banner', () {
    test('sits above the search field', () {
      expect(screen, contains('_LibrarySummary(assets: items, total: page?.total ?? items.length)'));
    });

    test('counts assets, presentations and unused assets', () {
      expect(screen, contains("stat('Assets'"));
      expect(screen, contains("stat('Presentations'"));
      expect(screen, contains("stat('Never used'"));
    });

    test('sums presentations from the loaded assets, not a second request', () {
      // Two sources would let the banner and the list disagree — the failure
      // that had to be fixed twice on DCR.
      expect(screen, contains('assets.fold<int>(0, (n, a) => n + a.sessionCount)'));
    });

    test('counts never-used assets from the same list', () {
      expect(screen, contains('assets.where((a) => a.sessionCount == 0).length'));
    });

    test('reports the server total, not just the page in hand', () {
      // Rewritten: the library pages now, so counting the loaded assets would
      // describe one page while being labelled the library.
      expect(screen, contains("stat('Assets', '\$total')"));
    });
  });

  // The library used to fetch every asset and filter in memory, matching
  // `title` alone — so searching a product or a brand found nothing even though
  // the card shows both.
  group('the library filters server-side', () {
    test('the in-memory filter is gone', () {
      expect(screen, isNot(contains('List<DetailingAsset> _filter(')));
    });

    test('the query carries every filter, so Riverpod refetches', () {
      expect(screen, contains('DetailingAssetQuery get _query'));
      expect(screen, contains('q: _search'));
      expect(screen, contains('unusedOnly: _unusedOnly'));
      expect(screen, contains('sort: _sort'));
    });

    test('search is debounced rather than firing per keystroke', () {
      expect(screen, contains('Duration(milliseconds: 300)'));
    });

    test('every filter restarts paging', () {
      // Page 3 of an old result set describes nothing in a new one.
      expect(screen, contains('void _resetPaging()'));
      expect(screen, contains('_loaded.clear()'));
    });

    test('scrolling loads the next page', () {
      expect(screen, contains('_loadMore(page)'));
      expect(screen, contains('maxScrollExtent - 400'));
    });

    test('never-used and sort are one tap each', () {
      expect(screen, contains("_typeChip('Never used'"));
      expect(screen, contains("_typeChip('Most used'"));
      expect(screen, contains("_typeChip('A–Z'"));
    });
  });

  group('adding an asset from the phone', () {
    final sheet = File('lib/features/detailing/detailing_asset_sheet.dart')
        .readAsStringSync();

    test('the create case is implemented, not a blank sheet', () {
      expect(sheet, isNot(contains('return const SizedBox.shrink();')));
      expect(sheet, contains('Future<void> _create()'));
    });

    test('it uses a document chooser, which image_picker could not provide', () {
      expect(sheet, contains('FilePicker.platform.pickFiles'));
      expect(sheet, contains("'pdf'"));
      expect(sheet, contains("'pptx'"));
    });

    test('the asset type is derived from the file, not asked for twice', () {
      expect(sheet, contains('DetailingAssetType _typeFor(String name)'));
    });

    test('upload is blocked until the API would accept it', () {
      // File, title and product are all required; a disabled button beats a 400.
      expect(sheet, contains('bool get _canCreate'));
      expect(sheet, contains('_canCreate ? _create : null'));
    });

    test('operational and asset actions use their effective permission levels', () {
      final fn = screen.substring(screen.indexOf('bool _can(AccessLevel level)'));
      final body = fn.substring(0, fn.indexOf('String _reason('));
      expect(body, contains("permissions.can('detailing', level)"));
      expect(body, contains('_canPresent => _can(AccessLevel.read)'));
      expect(body, contains('_canEdit => _can(AccessLevel.write)'));
      expect(body, contains('_canArchive => _can(AccessLevel.full)'));
      expect(body, isNot(contains("role ==")));
    });

    test('team analytics also uses Full access rather than a role name', () {
      expect(screen, contains("permissions.can('detailing', AccessLevel.full)"));
      expect(screen, contains('if (_canAnalyze) const DetailingAnalyticsTab()'));
      expect(screen, isNot(contains('bool get _isManager')));
    });

    test('the library refreshes from page one after an upload', () {
      final fn = screen.substring(screen.indexOf('Future<void> _addAsset()'));
      expect(fn.substring(0, 500), contains('_resetPaging'));
    });
  });

  group('the asset thumbnail', () {
    test('replaces the inline icon tile on the card', () {
      expect(screen, contains('_AssetThumb(asset: asset)'));
    });

    test('only downloads for image assets', () {
      // A PDF or video fetched in full to draw a 44px tile would cost a rep
      // their data allowance for nothing.
      expect(screen, contains("if (asset.type != 'image') return fallback;"));
    });

    test('reuses the cached bytes provider rather than fetching its own', () {
      // That provider already holds a download for a few minutes, so scrolling
      // the library does not re-fetch a thumbnail already on screen.
      expect(screen, contains('detailingAssetBytesProvider((id: asset.id, version: asset.version))'));
    });

    test('reuses the existing type-icon helper, not a second switch', () {
      expect(screen, contains('detailingTypeIcon(asset.type)'));
    });

    test('shows the icon while loading and on failure', () {
      // So the tile never flashes empty, and a failed fetch never leaves a
      // broken-image glyph where the asset should be.
      expect(screen, contains('loading: () => fallback'));
      expect(screen, contains('error: (_, __) => fallback'));
      expect(screen, contains('errorBuilder: (_, __, ___) => fallback'));
    });

    test('keeps a fixed size so rows line up', () {
      expect(screen, contains('static const double size = 44;'));
    });
  });

  group('the list heading', () {
    test('says how much of the filtered total is on screen', () {
      expect(screen, contains("'Showing \${items.length} of \${page!.total}'"));
    });

    test('reports the plain total once everything is loaded', () {
      // `page` is nullable now: the header renders from cached rows while a
      // refetch is in flight, which is what keeps the search field alive.
      expect(screen, contains("'Library · \${page?.total ?? items.length}'"));
    });
  });
}
