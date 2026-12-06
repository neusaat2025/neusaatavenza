import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/unlock_api.dart';

void main() {
  Map<String, dynamic> caseJson() => {
        'caseId': 'PR-test',
        'repId': 'rep',
        'status': 'PENDING',
        'currentStage': 1,
        'reviewSteps': [
          {'level': 1, 'label': 'Manager review', 'status': 'PENDING'},
          {'level': 2, 'label': 'Final administrator review', 'status': 'PENDING'},
        ],
      };

  test('administrator can finalize before the last assigned stage', () {
    final review = UnlockCaseSummary.fromJson({...caseJson(), 'availableActions': ['FORWARD', 'CLEAR', 'BLOCK']});
    expect(review.isFinalStage, isFalse);
    expect(review.canMakeFinalDecision, isTrue);
    expect(review.canRecordDecision, isTrue);
  });

  test('higher manager records a recommendation and unauthorized viewers cannot act', () {
    final manager = UnlockCaseSummary.fromJson({...caseJson(), 'availableActions': ['FORWARD']});
    final viewer = UnlockCaseSummary.fromJson({...caseJson(), 'availableActions': []});
    expect(manager.canRecordDecision, isTrue);
    expect(manager.canMakeFinalDecision, isFalse);
    expect(viewer.canRecordDecision, isFalse);
    expect(viewer.canMakeFinalDecision, isFalse);
  });

  test('older APIs retain stage-based behavior', () {
    expect(UnlockCaseSummary.fromJson(caseJson()).canMakeFinalDecision, isFalse);
    expect(UnlockCaseSummary.fromJson({...caseJson(), 'currentStage': 2}).canMakeFinalDecision, isTrue);
  });
}
