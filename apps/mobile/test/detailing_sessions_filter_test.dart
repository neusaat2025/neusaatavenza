// The sessions tab can be filtered, and a presentation can be given to any
// client type.
//
// The history tab had no filter at all — it fetched the most recent 30 and
// showed them, so any question beyond "what did I present lately" was
// unanswerable. And the present sheet offered doctors only, because
// `DetailingSession.doctorId` was a required column; the column is nullable and
// typed now, so the picker has to offer the other three.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/detailing_api.dart';

void main() {
  final screen = File('lib/features/detailing/detailing_screen.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');
  final sheet = File('lib/features/detailing/present_sheet.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');
  final api = File('lib/core/api/detailing_api.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');

  group('the sessions tab filters', () {
    test('it has a search field at all', () {
      expect(screen, contains('Search asset, client or rep'));
    });

    test('the search is debounced and server-side', () {
      expect(screen, contains('void _onSearchChanged(String value)'));
      expect(api, contains("if (q != null && q.trim().isNotEmpty) 'q': q.trim()"));
    });

    test('every client class can be filtered to', () {
      expect(screen, contains('for (final t in VisitTargetType.values)'));
      expect(screen, contains("Text('\${t.label}s')"));
    });

    test('the query carries the type and the chosen client', () {
      expect(screen, contains("targetType: _targetType?.wire ?? ''"));
      expect(screen, contains('targetId: _targetId'));
    });

    test('switching class drops the chosen client', () {
      // An id from one table means nothing in another.
      final fn = screen.substring(screen.indexOf('Widget _typeFilters()'));
      expect(fn.substring(0, 1600), contains("_targetId = ''"));
    });

    test('it pages instead of showing a fixed slice', () {
      expect(screen, contains('_accumulate(page)'));
      expect(screen, contains('_loadMore(page)'));
    });

    test('the empty state distinguishes no data from no matches', () {
      expect(screen, contains("'Nothing matches these filters.'"));
    });
  });

  group('presenting to any client type', () {
    test('the picker offers all four', () {
      expect(sheet, contains('for (final t in VisitTargetType.values)'));
    });

    test('it searches the table for the chosen type', () {
      expect(sheet, contains('visitTargetsProvider(VisitTargetQuery(_targetType, _search))'));
    });

    test('switching type clears the search from the old table', () {
      final fn = sheet.substring(sheet.indexOf('Widget _doctorPicker('));
      expect(fn.substring(0, 1500), contains("_search = ''"));
    });

    test('the session is recorded with its type', () {
      expect(sheet, contains('targetType: doctor.type.wire'));
      expect(sheet, contains('targetId: doctor.id'));
    });

    test('prior history is looked up for that client, not a doctor', () {
      expect(sheet, contains('targetType: d.type.wire'));
    });

    test('the reaction is no longer labelled doctor-only', () {
      expect(sheet, contains("Text('Client reaction'"));
      expect(sheet, isNot(contains("Text('Doctor reaction'")));
    });
  });

  // Reported from the device: only one character could be typed before the
  // keyboard vanished. The field lived inside `async.when`'s `data:` branch,
  // so each debounced query change put the provider into `loading`, replaced
  // the subtree with skeletons, and disposed the TextField — taking focus and
  // the keyboard with it.
  group('the search field survives a refetch', () {
    test('neither tab routes its layout through async.when', () {
      expect(screen, isNot(contains('async.when(')));
    });

    test('the results are chosen from state the header does not depend on', () {
      expect(screen, contains('final page = async.valueOrNull;'));
      expect(screen, contains('final firstLoad = _loaded.isEmpty && async.isLoading;'));
    });

    test('an error only replaces the results, not the controls', () {
      // Losing the field to a transient failure would be the same bug wearing
      // a different hat.
      expect(screen, contains('final failed = _loaded.isEmpty && async.hasError;'));
    });

    test('both fields are controller-backed, so clearing cannot desync', () {
      expect(RegExp('controller: _searchController').allMatches(screen).length, 2);
    });
  });

  group('the keyboard does not cover the content', () {
    test('the inset is not applied twice', () {
      // `Scaffold.resizeToAvoidBottomInset` is on by default, so the body is
      // already shrunk by the keyboard height. Adding it again as padding put
      // a second empty band the size of the keyboard below the content —
      // reported from the device as a blank half-screen.
      expect(screen, isNot(contains('MediaQuery.viewInsetsOf')));
    });

    test('the nested Scaffold does not inset a second time', () {
      // The shell above already insets. A nested Scaffold doing it again
      // subtracts the keyboard height twice and leaves a blank band that size
      // between the content and the keyboard.
      expect(screen, contains('resizeToAvoidBottomInset: false'));
    });

    test('dragging the list dismisses the keyboard', () {
      expect(RegExp('ScrollViewKeyboardDismissBehavior.onDrag').allMatches(screen).length, 2);
    });
  });

  group('the api sends what the server now accepts', () {
    test('recordSession names the target and its type', () {
      expect(api, contains("'targetType': targetType"));
      expect(api, contains("'targetId': targetId"));
    });

    test('a page model carries the paging metadata', () {
      const page = DetailingSessionPage(items: [], page: 2, total: 55, totalPages: 3);
      expect(page.hasMore, isTrue);
    });

    test('the last page reports no more', () {
      const page = DetailingSessionPage(items: [], page: 3, total: 55, totalPages: 3);
      expect(page.hasMore, isFalse);
    });

    test('a malformed payload does not throw', () {
      // The list must degrade rather than crash on an unexpected response.
      expect(DetailingSessionPage.fromJson('nonsense').items, isEmpty);
      expect(DetailingAssetPage.fromJson(null).items, isEmpty);
    });
  });
}
