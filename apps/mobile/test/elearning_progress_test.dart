// E-learning: what the client now takes from the server rather than inventing.
//
// Three things changed shape, and each failed silently before:
//   - Per-content progress lived only in SharedPreferences, so a reinstall
//     wiped it and web and mobile disagreed about the same course.
//   - `myStatus` was the *latest* attempt, so passing and then retaking and
//     failing erased the pass.
//   - Whether the assessment was open was decided on the client, so the button
//     could offer what submit would refuse.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/elearning_api.dart';

Map<String, dynamic> courseJson({
  List<Map<String, dynamic>>? contents,
  List<Map<String, dynamic>>? attempts,
  Object? maxAttempts,
  Object? attemptsLeft,
  bool requireContent = false,
  bool canTakeQuiz = true,
  String? blockedReason,
  String myStatus = 'not_started',
  int? myScore,
  int viewedCount = 0,
}) =>
    {
      'id': 'c1',
      'title': 'Compliance',
      'period': 'monthly',
      'periodLabel': '2026-08',
      'passScore': 60,
      'audience': 'all',
      'isPublished': true,
      'contents': contents ?? const [],
      'questions': const [],
      'myStatus': myStatus,
      'myScore': myScore,
      'maxAttempts': maxAttempts,
      'attemptsLeft': attemptsLeft,
      'requireContent': requireContent,
      'canTakeQuiz': canTakeQuiz,
      'quizBlockedReason': blockedReason,
      'viewedCount': viewedCount,
      'attemptCount': (attempts ?? const []).length,
      'myAttempts': attempts ?? const [],
    };

void main() {
  group('per-content progress comes from the server', () {
    test('viewed, completed and resume position are read off the payload', () {
      final course = Course.fromJson(courseJson(contents: [
        {'id': 'ct1', 'title': 'Deck', 'type': 'pdf', 'order': 0, 'viewed': true, 'completed': true, 'position': 0},
        {'id': 'ct2', 'title': 'Video', 'type': 'video', 'order': 1, 'viewed': true, 'completed': false, 'position': 137},
      ]));
      expect(course.contents[0].viewed, isTrue);
      expect(course.contents[0].completed, isTrue);
      expect(course.contents[1].position, 137);
      expect(course.contents[1].completed, isFalse);
    });

    test('an untouched material reads as unviewed rather than crashing', () {
      final course = Course.fromJson(courseJson(contents: [
        {'id': 'ct1', 'title': 'Deck', 'type': 'pdf', 'order': 0},
      ]));
      expect(course.contents[0].viewed, isFalse);
      expect(course.contents[0].position, 0);
    });

    test('the progress fraction is server-counted, not derived from the device', () {
      final course = Course.fromJson(courseJson(
        viewedCount: 2,
        contents: [
          {'id': 'ct1', 'title': 'A', 'type': 'pdf', 'order': 0},
          {'id': 'ct2', 'title': 'B', 'type': 'pdf', 'order': 1},
          {'id': 'ct3', 'title': 'C', 'type': 'pdf', 'order': 2},
        ],
      ));
      expect(course.materialFraction, closeTo(2 / 3, 0.001));
    });

    test('a course with no material reports zero rather than dividing by zero', () {
      expect(Course.fromJson(courseJson()).materialFraction, 0);
    });
  });

  group('the assessment gate is the server\'s decision', () {
    test('an open course can be taken', () {
      final course = Course.fromJson(courseJson());
      expect(course.canTakeQuiz, isTrue);
      expect(course.quizBlockedReason, isNull);
    });

    test('a blocked course carries the reason to show', () {
      final course = Course.fromJson(courseJson(
        canTakeQuiz: false,
        blockedReason: 'Open every piece of material before taking the assessment.',
      ));
      expect(course.canTakeQuiz, isFalse);
      expect(course.quizBlockedReason, contains('every piece of material'));
    });

    test('attempts left is null when the course is unlimited', () {
      expect(Course.fromJson(courseJson()).attemptsLeft, isNull);
      expect(Course.fromJson(courseJson()).maxAttempts, isNull);
    });

    test('attempts left is carried when the course is capped', () {
      final course = Course.fromJson(courseJson(maxAttempts: 3, attemptsLeft: 1));
      expect(course.maxAttempts, 3);
      expect(course.attemptsLeft, 1);
    });

    test('the list payload, which omits the gate, does not read as locked', () {
      // `canTakeQuiz` is only sent on the detail. Defaulting it to false would
      // show every course on the list as locked.
      final course = Course.fromJson({
        'id': 'c1', 'title': 'X', 'period': 'monthly', 'periodLabel': '2026-08',
        'passScore': 60, 'audience': 'all', 'isPublished': true,
      });
      expect(course.canTakeQuiz, isTrue);
    });
  });

  group('attempt history', () {
    test('past sittings are parsed newest-first as the API sends them', () {
      final course = Course.fromJson(courseJson(attempts: [
        {'id': 'a2', 'score': 40, 'status': 'failed', 'submittedAt': '2026-08-12T00:00:00.000Z'},
        {'id': 'a1', 'score': 90, 'status': 'passed', 'submittedAt': '2026-08-10T00:00:00.000Z'},
      ]));
      expect(course.myAttempts, hasLength(2));
      expect(course.myAttempts.first.id, 'a2');
      expect(course.myAttempts.first.status, LearningStatus.failed);
      expect(course.myAttempts.last.score, 90);
    });

    test('a course never sat has no history', () {
      expect(Course.fromJson(courseJson()).myAttempts, isEmpty);
    });

    test('the standing is whatever the server decided, not recomputed here', () {
      // Both clients must ask the same question the same way. Re-deriving
      // best-vs-latest on the client is how the two drift apart.
      final course = Course.fromJson(courseJson(
        myStatus: 'passed',
        myScore: 90,
        attempts: [
          {'id': 'a2', 'score': 40, 'status': 'failed', 'submittedAt': '2026-08-12T00:00:00.000Z'},
          {'id': 'a1', 'score': 90, 'status': 'passed', 'submittedAt': '2026-08-10T00:00:00.000Z'},
        ],
      ));
      expect(course.myStatus, LearningStatus.passed);
      expect(course.myScore, 90);
      expect(course.isPassed, isTrue);
    });
  });

  group('reviewing an attempt', () {
    final review = AttemptReview.fromJson({
      'attemptId': 'a1',
      'courseId': 'c1',
      'courseTitle': 'Compliance',
      'score': 50,
      'passScore': 60,
      'status': 'failed',
      'submittedAt': '2026-08-16T10:00:00.000Z',
      'questions': [
        {'id': 'q1', 'text': 'One?', 'options': ['a', 'b'], 'order': 0, 'correctIndex': 0, 'chosenIndex': 0, 'correct': true},
        {'id': 'q2', 'text': 'Two?', 'options': ['a', 'b'], 'order': 1, 'correctIndex': 1, 'chosenIndex': 0, 'correct': false},
        {'id': 'q3', 'text': 'Three?', 'options': ['a', 'b'], 'order': 2, 'correctIndex': 0, 'chosenIndex': null, 'correct': false},
      ],
    });

    test('says what was chosen against what was right', () {
      expect(review.questions[1].chosenIndex, 0);
      expect(review.questions[1].correctIndex, 1);
      expect(review.questions[1].correct, isFalse);
    });

    test('an unanswered question is null, not a wrong index', () {
      // Running out of time reads differently from misunderstanding the
      // material, and 0 would silently mean "picked the first option".
      expect(review.questions[2].chosenIndex, isNull);
      expect(review.questions[2].correct, isFalse);
    });

    test('counts what was right', () {
      expect(review.correctCount, 1);
      expect(review.questions, hasLength(3));
    });

    test('carries the pass mark, so the score can be judged against it', () {
      expect(review.score, 50);
      expect(review.passScore, 60);
      expect(review.status, LearningStatus.failed);
    });
  });

  group('the client is wired to the server, not to itself', () {
    final api = File('lib/core/api/elearning_api.dart').readAsStringSync();
    final store = File('lib/features/elearning/learning_progress_store.dart').readAsStringSync();
    final detail = File('lib/features/elearning/course_detail_screen.dart').readAsStringSync();

    test('progress is pushed to the server, not only to SharedPreferences', () {
      expect(api, contains('saveProgress('));
      expect(api, contains("'/elearning/courses/\$courseId/progress'"));
      expect(store, contains('_push('));
    });

    test('a failed progress sync does not interrupt the learner', () {
      // A rep reading a PDF on a train has no use for an error about
      // bookkeeping, and the server upserts, so the next write carries it.
      final push = store.substring(store.indexOf('Future<void> _push('));
      expect(push.substring(0, 500), contains('catch (_)'));
    });

    test('the detail screen prefers the server\'s read state over the local mirror', () {
      expect(detail, contains('course.contents[i].viewed ||'));
      expect(detail, contains('course.contents[i].position > 0'));
    });

    test('the exam button honours the server gate rather than re-deriving it', () {
      expect(detail, contains('course.quizBlockedReason'));
      expect(detail, contains('onPressed: canTake ?'));
    });

    test('a streaming ticket is requested rather than embedding a bearer token', () {
      // A player cannot send an Authorization header; a token in the query is
      // the mechanism e-detailing already uses.
      expect(api, contains('contentStreamUrl('));
      expect(api, contains('file-token'));
      expect(api, isNot(contains('Authorization: Bearer')));
    });

    test('past attempts can be opened for review from the course', () {
      expect(detail, contains('AttemptReviewScreen(attemptId:'));
      expect(api, contains('reviewAttempt('));
    });
  });
}
