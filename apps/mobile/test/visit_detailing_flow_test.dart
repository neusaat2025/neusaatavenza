import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/detailing_api.dart';
import 'package:pharmarep_mobile/core/api/tour_plan_api.dart';
import 'package:pharmarep_mobile/features/visits/visit_detailing_step.dart';

void main() {
  const asset = DetailingAsset(id: 'asset-1', title: 'Cardio deck', type: 'pdf',
    version: 4, sessionCount: 0, productId: 'product-1', productName: 'CardioMax');

  test('visit detailing evidence survives local draft persistence', () {
    final occurredAt = DateTime.utc(2026, 10, 23, 9, 30);
    final draft = VisitDetailingDraft(asset: asset, planned: true)
      ..status = 'presented'
      ..secondsViewed = 95
      ..slidesViewed = 8
      ..reaction = 'Interested'
      ..occurredAt = occurredAt;

    final restored = VisitDetailingDraft.fromStoredJson(draft.toStoredJson());
    expect(restored.planned, isTrue);
    expect(restored.status, 'presented');
    expect(restored.secondsViewed, 95);
    expect(restored.slidesViewed, 8);
    expect(restored.reaction, 'Interested');
    expect(restored.toJson()['occurredAt'], occurredAt.toIso8601String());
  });

  test('tour plan day round-trips multiple client/material selections', () {
    final day = TourPlanDay.fromJson({
      'date': '2026-10-23',
      'workType': 'field',
      'doctorIds': ['doctor-1'],
      'chemistIds': ['chemist-1'],
      'detailingSelections': [
        {'targetType': 'doctor', 'targetId': 'doctor-1', 'assetId': 'asset-1', 'assetVersion': 4, 'assetTitle': 'Cardio deck'},
        {'targetType': 'chemist', 'targetId': 'chemist-1', 'assetId': 'asset-2'},
      ],
    });
    expect(day.detailingPlans, hasLength(2));
    expect(day.toJson()['detailingSelections'], [
      {'targetType': 'doctor', 'targetId': 'doctor-1', 'assetId': 'asset-1'},
      {'targetType': 'chemist', 'targetId': 'chemist-1', 'assetId': 'asset-2'},
    ]);
  });
}
