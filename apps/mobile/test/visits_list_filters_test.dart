// Visit filters reach the server, and a visit is named for what it is.
//
// The list screen split its filters: dates went to the API, and status, city,
// doctor and rep were applied to whatever page happened to be loaded. So a
// status filter searched one page of a much larger set and reported the rest as
// absent — and the pager was hidden whenever a filter was active, which meant
// filtering stranded the rep on the first page with no way to reach the rest.
//
// Separately, every card led with `specialty`, a doctor-only field, so chemist,
// stockist and farm calls were indistinguishable from doctors'.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/visits_api.dart';
import 'package:pharmarep_mobile/features/visits/visits_list_screen.dart';

void main() {
  final screen = File('lib/features/visits/visits_list_screen.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');
  final api = File('lib/core/api/visits_api.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');

  group('the query carries every filter', () {
    test('the provider keys on the whole filter set, not just the dates', () {
      // Riverpod refetches when the family key changes; a key missing `status`
      // is a filter that never reaches the database.
      for (final field in ['status', 'visitType', 'city', 'q']) {
        expect(api, contains('  String $field,'), reason: '$field missing from VisitListQuery');
      }
    });

    test('the default query has every field, so callers cannot omit one', () {
      expect(api, contains("status: '', visitType: '', city: '', q: ''"));
    });

    test('the api sends them on the wire', () {
      for (final p in ['status', 'visitType', 'entityId', 'city']) {
        expect(api, contains("'$p':"), reason: '$p never sent');
      }
      expect(api, contains("'q': q.trim()"));
    });

    test('blank values are omitted rather than sent as empty filters', () {
      // `status=` would be a 400 from the enum, not a no-op.
      expect(api, contains("if (status != null && status.isNotEmpty) 'status': status"));
    });
  });

  group('no filtering happens on the client', () {
    test('the page-local filter pass is gone', () {
      expect(screen, isNot(contains('_applyFilters')));
    });

    test('rows come from the accumulated server pages', () {
      expect(screen, contains('final rows = List<Visit>.unmodifiable(_loaded);'));
    });

    test('changing a filter restarts paging', () {
      // Page 3 of an old result set describes nothing in a new one.
      expect(screen, contains('void _resetPaging()'));
      expect(screen, contains('_loaded.clear()'));
    });
  });

  // Reported from the device, 2026-08-15: "none of the filter is working, when
  // click and apply not getting filter anything" and "when scroll down it is
  // getting reset and going to beginning again".
  group('applying a filter actually changes the list', () {
    test('every filter restarts paging, not only the dates', () {
      // The bug: only a changed date range reset `_page`. Applying a status
      // filter on page 3 requested page 3 of the *new* result set while the
      // already-accumulated rows stayed on screen — so nothing appeared to
      // change.
      final fn = screen.substring(screen.indexOf('Future<void> _openFilters('));
      final body = fn.substring(0, fn.indexOf('Widget build('));
      expect(body, contains('_resetPaging();'));
      expect(body, isNot(contains('if (result.from != _from || result.to != _to) _page = 1;')));
    });

    test('the entity type reaches the query', () {
      expect(screen, contains('_visitType = result.visitType;'));
      expect(screen, contains('visitType: _visitType,'));
    });

    test('filters that could never be sent to the server are gone', () {
      // The doctor and rep pickers offered names harvested from loaded rows,
      // while the API filters by id. Search covers both, server-side.
      expect(screen, isNot(contains('_doctor')));
      expect(screen, isNot(contains('_rep ')));
    });

    test('removing a chip restarts paging too', () {
      // It changes the result set exactly as applying it did.
      final chips = screen.substring(screen.indexOf('if (_visitType.isNotEmpty)'));
      expect(chips.substring(0, 600), contains('_resetPaging()'));
    });
  });

  group('scrolling does not throw the rep back to the top', () {
    test('the list is not rebuilt through async.when on every page', () {
      // A new page is a new provider key, so it starts in `loading`. Routing
      // that through `async.when` swapped the whole list for skeletons and
      // reset the scroll position mid-scroll.
      expect(screen, isNot(contains('child: async.when(')));
    });

    test('accumulated rows are rendered while the next page loads', () {
      expect(screen, contains('final pageData = async.valueOrNull;'));
      expect(screen, contains('if (pageData != null) _accumulate(pageData);'));
    });

    test('skeletons show only on the very first load', () {
      expect(screen, contains('final firstLoad = rows.isEmpty && async.isLoading;'));
    });

    test('an error only replaces the list when there is nothing to show', () {
      // Losing a scrolled list to a transient failure on page 4 would be the
      // same defect wearing a different hat.
      expect(screen, contains('final failed = rows.isEmpty && async.hasError;'));
    });

    test('the entrance animation does not replay on appended rows', () {
      // Re-running it as the list grows makes it flicker.
      expect(screen, contains('i < _kPageSize'));
    });
  });

  group('paging', () {
    test('scrolling loads the next page', () {
      expect(screen, contains('_loadMore(pageData)'));
      expect(screen, contains('maxScrollExtent - 400'));
    });

    test('the pager that hid itself under filters is gone', () {
      // `if (pageData.totalPages > 1 && !_hasFilter)` was the stranding bug.
      expect(screen, isNot(contains('!_hasFilter) _pager')));
      expect(screen, isNot(contains('Widget _pager(')));
    });

    test('search is debounced rather than firing per keystroke', () {
      expect(screen, contains('Duration(milliseconds: 300)'));
    });
  });

  group('the summary is the server\'s', () {
    test('it parses the grouped counts', () {
      expect(api, contains('class VisitSummary'));
      expect(api, contains("j['in_progress']"));
    });

    test('a payload without a summary does not crash the list', () {
      const page = VisitPage(items: [], page: 1, total: 0, totalPages: 1);
      expect(page.summary, isNull);
    });

    test('counts parse from the wire', () {
      final s = VisitSummary.fromJson({
        'total': 76, 'planned': 10, 'in_progress': 2, 'completed': 60, 'missed': 4,
      });
      expect(s.total, 76);
      expect(s.inProgress, 2);
      expect(s.missed, 4);
    });
  });

  group('a visit is named for what it is', () {
    test('all four entity types have a label', () {
      expect(visitEntityLabel('doctor'), 'Doctor');
      expect(visitEntityLabel('chemist'), 'Chemist');
      expect(visitEntityLabel('stockist'), 'Stockist');
      expect(visitEntityLabel('farm'), 'Farm');
    });

    test('an unknown type falls back to doctor rather than showing raw text', () {
      expect(visitEntityLabel('widget'), 'Doctor');
    });

    test('each type is visually distinct', () {
      final tones = visitEntityOptions.map(visitEntityTone).toSet();
      expect(tones.length, 4);
    });

    test('the card leads with the entity type, not a doctor-only field', () {
      expect(screen, contains('visitEntityLabel(visit.visitType)'));
    });

    test('targetType is preferred over the legacy visitType', () {
      expect(api, contains("(json['targetType'] as String?) ?? (json['visitType'] as String?)"));
    });

    test('targetName is preferred over doctorName', () {
      // `doctorName` carries whichever entity the visit points at.
      expect(api, contains("doctorName: (json['targetName'] as String?)"));
    });

    test('the client code is carried, so duplicate names are separable', () {
      expect(api, contains('final String? targetCode;'));
    });
  });
}
