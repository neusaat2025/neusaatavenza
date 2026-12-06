// The DCR list opens on what needs action, and the rep can submit from it.
//
// Reported from the device: the filters were stale next to the Visits screen,
// the list opened unfiltered, there was no day summary, and paging was a
// prev/next control. Underneath all of that sat a worse problem — submission
// lived only inside the detail sheet, so the rep had to find today's report
// among every other one and open it before the action existed at all.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dcr_api.dart';

void main() {
  final screen = File('lib/features/dcr/dcr_screen.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');
  final api = File('lib/core/api/dcr_api.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');

  group('the list opens on what needs a decision', () {
    test('reviewers default to awaiting review while reps retain actionable drafts', () {
      expect(screen, contains('late DcrStatus? _status;'));
      expect(screen, contains("_status = widget.initialStatus ?? (role == 'mr' ? null : DcrStatus.pending);"));
    });

    test('quick filters cover the statuses worth one tap', () {
      for (final s in ['Awaiting review', 'Ready to submit', 'Approved', 'Rejected', 'All']) {
        expect(screen, contains("label: '$s'"), reason: '$s missing');
      }
    });

    test('the advanced sheet is still there for everything else', () {
      expect(screen, contains('_filterBar()'));
    });

    test('changing a quick filter restarts paging', () {
      // Page 3 of an old result set describes nothing in a new one.
      final fn = screen.substring(screen.indexOf('Widget _quickFilters()'));
      expect(fn.substring(0, 1200), contains('_resetPaging()'));
    });

    test('selection is cleared when the filter changes', () {
      // A bulk decision must not carry over to rows that are no longer listed.
      final fn = screen.substring(screen.indexOf('Widget _quickFilters()'));
      expect(fn.substring(0, 1200), contains('_selected.clear()'));
    });
  });

  // Reported from the device: a report was approved, the detail said approved,
  // and the banner above it still said Pending — with pull-to-refresh doing
  // nothing about it.
  group('refresh actually refreshes', () {
    test('it invalidates the banner, not just the list', () {
      final fn = screen.substring(screen.indexOf('void _refresh()'));
      final body = fn.substring(0, fn.indexOf('}'));
      expect(body, contains('dcrTodayProvider(_todayKey)'));
    });

    test('it returns to page 1 before refetching', () {
      // `_accumulate` only takes a page it has not seen, so refreshing while
      // scrolled past page 1 refetched that page and then discarded it.
      final fn = screen.substring(screen.indexOf('void _refresh()'));
      final body = fn.substring(0, fn.indexOf('ref.invalidate'));
      expect(body, contains('setState(_resetPaging)'));
    });

    test('it also refreshes the pending count', () {
      final fn = screen.substring(screen.indexOf('void _refresh()'));
      expect(fn.substring(0, 400), contains('dcrPendingCountProvider'));
    });

    test('pull-to-refresh goes through the same path', () {
      expect(screen, contains('onRefresh: () async => _refresh()'));
    });

    test('an empty list names the status that is hiding things', () {
      // Approving the last pending report empties a list filtered to Pending;
      // without saying so the screen reads as broken.
      expect(screen, contains(r"'No ${_status!.label.toLowerCase()} reports'"));
    });
  });

  group('paging', () {
    test('rows accumulate instead of replacing the page', () {
      expect(screen, contains('final rows = _accumulate(pageData);'));
    });

    test('scrolling loads the next page', () {
      expect(screen, contains('_loadMore(pageData)'));
      expect(screen, contains('maxScrollExtent - 400'));
    });

    test('the prev/next pager is gone', () {
      expect(screen, isNot(contains('Widget _pager(')));
    });

    test('the rows rendered are the accumulated ones', () {
      // Rendering `pageData.items` while counting `rows` would disagree.
      expect(screen, contains('i < rows.length'));
      expect(screen, isNot(contains('pageData.items[i]')));
    });
  });

  group('the banner is where the day is submitted', () {
    test('it exists at the top of the list', () {
      expect(screen, contains('_todayBanner()'));
    });

    test('it carries the day summary the brief asked for', () {
      for (final s in ['Planned', 'Done', 'Additional', 'Missed']) {
        expect(screen, contains("stat('$s'"), reason: '$s missing from the banner');
      }
    });

    test('submit is offered on the banner, not only in the detail sheet', () {
      expect(screen, contains('_submitToday(report)'));
      expect(screen, contains("Text(report.isRejected ? 'Resubmit DCR' : 'Submit DCR')"));
    });

    test('eligibility is the server\'s decision, not the client\'s', () {
      // So the button and the endpoint cannot disagree about what is allowed.
      expect(screen, contains('report.canSubmit'));
    });

    test('a rejection reason sits with the action to fix it', () {
      expect(screen, contains('report.isRejected'));
      expect(screen, contains('Returned: '));
    });

    test('gaps are shown but do not disable submit', () {
      // A rep who genuinely could not check out must still be able to file.
      final banner = screen.substring(screen.indexOf('Widget _todayBanner()'));
      final body = banner.substring(0, banner.indexOf('bool _busySubmit'));
      expect(body, contains('day.gaps.first'));
      expect(body, contains('onPressed: _busySubmit ? null : () => _submitToday(report)'));
    });

    test('a failed banner does not imply the list failed', () {
      final banner = screen.substring(screen.indexOf('Widget _todayBanner()'));
      expect(banner.substring(0, 900), contains('error: (_, __) => const SizedBox.shrink()'));
    });
  });

  // The sheet offered a doctor picker and nothing else — and that one filter
  // never worked: the API resolved it through `visit.doctorId`, the legacy
  // per-visit link, which is null on every day-level report. Choosing a doctor
  // always returned an empty list.
  group('the client filter covers all four types', () {
    final sheet =
        File('lib/features/dcr/dcr_filters_sheet.dart').readAsStringSync();

    test('the dead doctorId filter is gone', () {
      // Code only: the comment above the replacement names the old field on
      // purpose, so matching the raw file would assert against its own history.
      final code = sheet
          .split('\n')
          .where((l) => !l.trimLeft().startsWith('//') && !l.trimLeft().startsWith('///'))
          .join('\n');
      expect(code, isNot(contains('doctorId')));
      expect(screen, isNot(contains('_doctorId')));
    });

    test('every entity type can be chosen', () {
      expect(sheet, contains('for (final t in VisitTargetType.values)'));
    });

    test('it reuses the existing target search rather than a new endpoint', () {
      expect(sheet, contains('visitTargetsProvider'));
      expect(sheet, contains('VisitTargetQuery(_entityType!, _entityQuery)'));
    });

    test('the client list is searched server-side, not capped at what loaded', () {
      expect(sheet, contains('onChanged: (v) => setState(() => _entityQuery = v.trim())'));
    });

    test('switching type drops the chosen client', () {
      // An id from one table means nothing in another.
      expect(sheet, contains('_draft = _draft.copyWith(clearEntity: true)'));
    });

    test('both type and id go to the server', () {
      expect(screen, contains('entityType: _entityType?.wire'));
      expect(screen, contains('entityId: _entityId'));
    });

    test('the applied client shows as a removable chip', () {
      expect(screen, contains('if (_entityId != null)'));
      expect(screen, contains('onDeleted:'));
    });

    test('removing the chip restarts paging', () {
      final chip = screen.substring(screen.indexOf('if (_entityId != null)'));
      expect(chip.substring(0, 700), contains('_resetPaging()'));
    });
  });

  group('the day report parses', () {
    test('it reads the report, its status and whether it can be submitted', () {
      final r = DcrDayReport.fromJson({
        'date': '2026-08-15',
        'canSubmit': true,
        'dcr': {'id': 'd1', 'status': 'rejected', 'approverComment': 'Fix the GPS'},
        'day': {'date': '2026-08-15', 'counts': {'completed': 3}},
      });
      expect(r.dcrId, 'd1');
      expect(r.isRejected, isTrue);
      expect(r.canSubmit, isTrue);
      expect(r.approverComment, 'Fix the GPS');
      expect(r.day.completed, 3);
    });

    test('a day with no report yet still carries the day', () {
      // The report is opened at check-in, but an unsynced check-in or a day
      // never started leaves it null — and the work is still real.
      final r = DcrDayReport.fromJson({
        'date': '2026-08-15',
        'dcr': null,
        'canSubmit': false,
        'day': {'date': '2026-08-15', 'counts': {'plannedStops': 4}},
      });
      expect(r.dcrId, isNull);
      expect(r.status, isNull);
      expect(r.canSubmit, isFalse);
      expect(r.day.plannedStops, 4);
    });

    test('the provider is keyed by date so a day boundary refetches', () {
      expect(api, contains('dcrTodayProvider = FutureProvider.family<DcrDayReport, String>'));
    });
  });
}
