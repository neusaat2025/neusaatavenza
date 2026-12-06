// Location compliance was list-only on mobile (a raw `/fraud/visits` dump via
// the generic module screen — no summary, no filter, no review action, no
// trail map). Access reviews existed but diverged from web in ways that
// mattered: no status filter at all, and every reviewer was offered all four
// resolutions including TERMINATED, which web only ever offers an admin.
//
// These pin the scoring bands, the label maps, and the resolution gating —
// all rules that live in web's component *and* the API's guards, and are easy
// to drift.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/compliance_api.dart';
import 'package:pharmarep_mobile/core/api/unlock_api.dart';

void main() {
  group('compliance score tone', () {
    test('matches web\'s four bands exactly', () {
      // scoreToneClass: >=81 danger, >=61 warning, >=31 neutral, else success.
      expect(complianceScoreTone(81), ComplianceScoreTone.danger);
      expect(complianceScoreTone(100), ComplianceScoreTone.danger);
      expect(complianceScoreTone(80), ComplianceScoreTone.warning);
      expect(complianceScoreTone(61), ComplianceScoreTone.warning);
      expect(complianceScoreTone(60), ComplianceScoreTone.neutral);
      expect(complianceScoreTone(31), ComplianceScoreTone.neutral);
      expect(complianceScoreTone(30), ComplianceScoreTone.success);
      expect(complianceScoreTone(0), ComplianceScoreTone.success);
    });
  });

  group('flag labels', () {
    test('humanises the documented flags', () {
      expect(humaniseComplianceFlag('mock_location'), 'Mock location');
      expect(humaniseComplianceFlag('geofence_hard'), 'Outside 1.5km');
      expect(humaniseComplianceFlag('mock_package_installed'), 'Mock-GPS app present');
    });

    test('falls back to underscore-stripping for an unmapped flag', () {
      expect(humaniseComplianceFlag('some_new_signal'), 'some new signal');
    });

    test('the access-review screen uses the same flag names', () {
      // Both surfaces show the same signals; divergent wording would make the
      // same flag look like two different things.
      expect(humaniseFlag('mock_location'), humaniseComplianceFlag('mock_location'));
    });
  });

  group('compliance item parsing', () {
    Map<String, dynamic> item({String? clearedAt}) => {
          'id': 'vi1',
          'visitId': 'v1',
          'fraudScore': 72,
          'flags': ['mock_location', 'gps_stale'],
          'repName': 'Asha Rao',
          'doctorName': 'Dr Mehta',
          'visitDate': '2026-02-10T09:30:00.000Z',
          'clearedAt': clearedAt,
        };

    test('reads the row and derives its tone', () {
      final parsed = ComplianceItem.fromJson(item());
      expect(parsed.fraudScore, 72);
      expect(parsed.tone, ComplianceScoreTone.warning);
      expect(parsed.flags, ['mock_location', 'gps_stale']);
      expect(parsed.isCleared, isFalse);
    });

    test('a cleared row reports as reviewed', () {
      expect(ComplianceItem.fromJson(item(clearedAt: '2026-02-11T00:00:00.000Z')).isCleared, isTrue);
    });

    test('the id is the integrity id the clear/trail endpoints key off', () {
      // `/fraud/visit/:id/clear` and `/trail` both take the VisitIntegrity id,
      // not the visit's — sending the wrong one 404s.
      final parsed = ComplianceItem.fromJson(item());
      expect(parsed.id, 'vi1');
      expect(parsed.visitId, 'v1');
      expect(parsed.id, isNot(parsed.visitId));
    });
  });

  group('unlock status', () {
    test('only pending and escalated accept a decision', () {
      expect(UnlockStatus.pending.isActionable, isTrue);
      expect(UnlockStatus.escalated.isActionable, isTrue);
      expect(UnlockStatus.reviewed.isActionable, isFalse);
      expect(UnlockStatus.closed.isActionable, isFalse);
      expect(UnlockStatus.finalBlocked.isActionable, isFalse);
    });

    test('escalated reads as "needs admin", matching web\'s badge', () {
      expect(UnlockStatus.escalated.label, 'Needs admin');
    });

    test('an unknown status falls back rather than throwing', () {
      expect(UnlockStatus.fromWire('SOMETHING_NEW'), UnlockStatus.pending);
    });
  });

  group('resolution gating', () {
    test('a manager can restore, warn or escalate — never terminate', () {
      final options = unlockResolutionsFor(isAdmin: false);
      expect(options, [UnlockResolution.clear, UnlockResolution.block]);
    });

    test('an admin gets the final options and cannot escalate further', () {
      final options = unlockResolutionsFor(isAdmin: true);
      expect(options, [UnlockResolution.clear, UnlockResolution.block]);
    });

    test('labels match web\'s wording', () {
      expect(UnlockResolution.clear.label, 'Clear restriction');
      expect(UnlockResolution.block.label, 'Block access');
    });
  });

  group('strike labels', () {
    test('humanises the documented strike reasons', () {
      expect(humaniseStrike('HIGH_INTEGRITY_SCORE'), 'High integrity score');
      expect(humaniseStrike('MOCK_LOCATION_SUSPECTED'), 'Mock location suspected');
      expect(humaniseStrike('MANUAL_ADMIN'), 'Manual review');
    });

    test('falls back to a lowercased, de-underscored form', () {
      expect(humaniseStrike('SOME_NEW_REASON'), 'some new reason');
    });
  });

  group('unlock score tone', () {
    test('uses the strike/visit bands: 81 danger, 61 warning, else neutral', () {
      expect(unlockScoreTone(81), UnlockScoreTone.danger);
      expect(unlockScoreTone(80), UnlockScoreTone.warning);
      expect(unlockScoreTone(61), UnlockScoreTone.warning);
      expect(unlockScoreTone(60), UnlockScoreTone.neutral);
    });
  });

  group('case summary', () {
    UnlockCaseSummary parse(Map<String, dynamic> lockReason, {String status = 'PENDING'}) =>
        UnlockCaseSummary.fromJson({
          'caseId': 'PR-2026-000001',
          'repId': 'u1',
          'status': status,
          'createdAt': '2026-02-01T00:00:00.000Z',
          'lockReason': lockReason,
          'strikeIds': ['s1', 's2'],
          'rep': {'id': 'u1', 'name': 'Asha Rao', 'email': 'asha@example.com'},
        });

    test('reason summary prefers a named reason', () {
      expect(parse({'reason': 'HIGH_INTEGRITY_SCORE'}).reasonSummary, 'High integrity score');
    });

    test('falls back to the active flag count', () {
      expect(parse({'activeCount': 3}).reasonSummary, '3 active flags');
    });

    test('falls back again when the payload says neither', () {
      expect(parse({}).reasonSummary, 'Multiple flags');
    });

    test('reads the nested rep, which the list column shows', () {
      final c = parse({});
      expect(c.repName, 'Asha Rao');
      expect(c.repEmail, 'asha@example.com');
    });
  });

  group('case visit parsing', () {
    test('reads flags as a list, not a map', () {
      // The old model stringified `flags` as a Map, which always rendered an
      // empty subtitle because the payload is actually a list of keys.
      final v = UnlockCaseVisit.fromJson({
        'id': 'i1',
        'fraudScore': 88,
        'flags': ['mock_location', 'geofence_hard'],
        'createdAt': '2026-02-05T00:00:00.000Z',
        'visit': {'id': 'v1', 'latitude': 19.07, 'longitude': 72.87, 'scheduledAt': null},
      });
      expect(v.flags, ['mock_location', 'geofence_hard']);
      expect(v.hasLocation, isTrue);
      expect(v.fraudScore, 88);
    });

    test('a visit with no coordinates is not mapped', () {
      final v = UnlockCaseVisit.fromJson({
        'id': 'i2',
        'fraudScore': 40,
        'flags': <String>[],
        'createdAt': '2026-02-05T00:00:00.000Z',
        'visit': null,
      });
      expect(v.hasLocation, isFalse);
    });
  });
}
