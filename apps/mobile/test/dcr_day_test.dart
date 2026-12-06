// The DCR shows the day it reports on.
//
// `Dcr` stores counts and a status, nothing more. The detail endpoint returned
// those counts plus `visit` — the legacy per-visit link, which the schema
// documents as null on every day-level report — and the client read samples and
// expenses off that null. That is the whole reason the screen looked empty.
//
// The day is now derived server-side from Visit, FieldDaySession, Sample,
// RcpaEntry, Expense, SecondaryOrder and CmeEvent, so nothing here is a second
// copy that can drift.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dcr_api.dart';

Map<String, dynamic> dayJson({
  Map<String, dynamic>? session,
  List<Map<String, dynamic>>? visits,
  List<String>? gaps,
}) =>
    {
      'date': '2026-08-15',
      'session': session,
      'counts': {
        'plannedStops': 4,
        'completedPlanned': 3,
        'visits': 5,
        'completed': 4,
        'missed': 1,
        'additional': 1,
        'completedAdditional': 1,
        'notAttempted': 0,
      },
      'visits': visits ?? const [],
      'samples': const [],
      'expenses': const [],
      'orders': const [
        {'id': 'o1'}
      ],
      'rcpa': const [
        {'id': 'r1'},
        {'id': 'r2'}
      ],
      'events': const [],
      'expenseTotal': 250.0,
      'gaps': gaps ?? const [],
    };

void main() {
  group('the day parses', () {
    test('counts come off the nested counts object', () {
      final d = DcrDay.fromJson(dayJson());
      expect(d.plannedStops, 4);
      expect(d.completedPlanned, 3);
      expect(d.completed, 4);
      expect(d.missed, 1);
      expect(d.additional, 1);
      expect(d.completedAdditional, 1);
    });

    test('activity that is not a visit is still counted', () {
      final d = DcrDay.fromJson(dayJson());
      expect(d.orderCount, 1);
      expect(d.rcpaCount, 2);
      expect(d.expenseTotal, 250.0);
    });

    test('a day with no field session parses rather than throwing', () {
      // A rep can log visits without a session on record.
      expect(DcrDay.fromJson(dayJson()).session, isNull);
    });

    test('check-in, check-out and travel parse when present', () {
      final d = DcrDay.fromJson(dayJson(session: {
        'checkInAt': '2026-08-15T03:30:00.000Z',
        'checkOutAt': null,
        'distanceKm': 22.8,
        'minutesWorked': 480,
      }));
      expect(d.session!.isOpen, isTrue, reason: 'no checkout yet');
      expect(d.session!.distanceKm, 22.8);
      // Rendered as a clock time, so it must be in device time.
      expect(d.session!.checkInAt.isUtc, isFalse);
    });

    test('gaps are carried so the rep sees what is unfinished', () {
      final d = DcrDay.fromJson(dayJson(gaps: ['Not checked out yet.']));
      expect(d.gaps, ['Not checked out yet.']);
    });

    test('sample evidence stays linked to the visit that handed it over', () {
      final d = DcrDay.fromJson({
        ...dayJson(),
        'samples': [
          {
            'visitId': 'visit-1',
            'quantity': 2,
            'product': {'name': 'MG Para'},
          },
        ],
      });
      expect(d.samples.single.visitId, 'visit-1');
      expect(d.samples.single.productName, 'MG Para');
      expect(d.samples.single.quantity, 2);
    });
  });

  group('a visit is reported as its own entity type', () {
    final v = DcrDayVisit.fromJson({
      'id': 'v1',
      'targetType': 'chemist',
      'targetName': 'Velachery Pharma',
      'targetCode': 'MGCH000001',
      'city': 'Chennai',
      'status': 'completed',
      'isPlanned': false,
      'scheduledAt': '2026-08-15T05:00:00.000Z',
      'completedAt': '2026-08-15T05:20:00.000Z',
      'durationMinutes': 20,
      'hasLocation': false,
      'sampleCount': 3,
    });

    test('it keeps its type rather than defaulting to doctor', () {
      expect(v.targetType, 'chemist');
      expect(v.targetName, 'Velachery Pharma');
    });

    test('planned and additional are distinguished', () {
      // The distinction an approver reads a deviation for.
      expect(v.isPlanned, isFalse);
    });

    test('a completed visit with no GPS is detectable', () {
      // Worth stating on an anti-fraud product, not quietly omitted.
      expect(v.isCompleted && !v.hasLocation, isTrue);
    });

    test('timestamps are device-local', () {
      expect(v.completedAt!.isUtc, isFalse);
    });
  });

  group('the detail model carries the day', () {
    final detail = DcrDetailModel.fromJson({
      'id': 'd1',
      'date': '2026-08-15T00:00:00.000Z',
      'status': 'rejected',
      'visitsCount': 4,
      'plannedCount': 4,
      'missedCount': 1,
      'rep': {'id': 'rep-1', 'name': 'Rep One'},
      'visit': null,
      'approverComment': 'Missing GPS on two calls',
      'day': dayJson(),
    });

    test('the day survives a null legacy visit link', () {
      // The exact payload that rendered an empty screen.
      expect(detail.day, isNotNull);
      expect(detail.day!.completed, 4);
    });

    test('counts the API stored but never returned are now read', () {
      expect(detail.plannedCount, 4);
      expect(detail.missedCount, 1);
    });

    test('a rejection reason is carried back for correction', () {
      expect(detail.status, DcrStatus.rejected);
      expect(detail.approverComment, 'Missing GPS on two calls');
    });

    test('an API without the day does not break the model', () {
      // Mid-deploy, the client may see the old payload.
      final old = DcrDetailModel.fromJson({
        'id': 'd1',
        'date': '2026-08-15T00:00:00.000Z',
        'status': 'draft',
        'visitsCount': 0,
        'rep': {'id': 'rep-1', 'name': 'Rep One'},
        'visit': null,
      });
      expect(old.day, isNull);
      expect(old.plannedCount, 0);
    });
  });

  group('the sheet renders the day, not a synthesised timeline', () {
    final sheet = File('lib/features/dcr/dcr_detail_sheet.dart')
        .readAsStringSync()
        .replaceAll('\r\n', '\n');

    test('the invented "Visit completed" entry is gone', () {
      // It was read from the legacy link and was always the same two rows.
      expect(sheet, isNot(contains("label: 'Visit completed'")));
    });

    test('it walks the day\'s visits', () {
      expect(sheet, contains('day?.visits ?? const <DcrDayVisit>[]'));
    });

    test('planned versus additional is on each row', () {
      expect(sheet, contains("v.isPlanned ? 'Planned' : 'Additional'"));
    });

    test('a rejected report can be resubmitted by its owner', () {
      // Submit accepted only `draft`, so rejection was a dead end.
      expect(sheet, contains('d.status == DcrStatus.rejected'));
    });

    test('expenses and their total come from the same list', () {
      // The guard checked one list while the body rendered another, so the
      // empty state and the rows could disagree.
      expect(sheet, contains('final items = d.day?.expenses ?? d.expenses;'));
      expect(sheet, contains('for (final e in items)'));
      expect(sheet, contains('d.day?.expenseTotal ?? d.expenseTotal'));
    });

    test('overview and visit rows use the same day-level sample evidence', () {
      expect(sheet, contains("'Samples handed over'"));
      expect(sheet, contains('samplesByVisit'));
      expect(sheet, isNot(contains("_sectionLabel('Samples', scheme)")));
      expect(sheet, isNot(contains("Text('No samples logged.'")));
    });

    test('work date is date-only instead of displaying UTC midnight as 5:30 AM',
        () {
      expect(sheet, contains("DateFormat('EEE, d MMM yyyy').format(d.date)"));
    });
  });
}
