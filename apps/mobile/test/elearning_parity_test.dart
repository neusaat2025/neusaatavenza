// E-Learning parity with the web app.
//
// Mobile had no e-learning module at all. `/elearning` fell through to the
// generic `OperationalModuleScreen`, whose presentation spec read `category`,
// `duration`, `progress` and `status` — none of which `/elearning/courses`
// returns. The result was a list of course titles with blank subtitles, no way
// to open a PDF or video, and no way to sit the assessment. Every learner-side
// endpoint (`/courses/:id`, `/content/:id/file`, `/courses/:id/submit`) had no
// client on this platform.
//
// Two API shapes bite here and are pinned below:
//   * `options` is a Prisma Json column, so it arrives as a bare list of
//     whatever was stored — not necessarily strings.
//   * `correctIndex` is sent to admins only. A learner payload omits it, and
//     reading it as 0 would have marked the first option correct on screen.
//
// On the web side: editing a course was impossible (only publish/unpublish and
// delete existed), `DELETE /elearning/questions/:id` had no client at all, and
// content titles could be reordered but never renamed.
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/elearning_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/elearning/course_detail_screen.dart';
import 'package:pharmarep_mobile/features/elearning/elearning_screen.dart';
import 'package:pharmarep_mobile/features/elearning/learning_progress_store.dart';
import 'package:pharmarep_mobile/features/elearning/quiz_screen.dart';
import 'package:pharmarep_mobile/shared/widgets/pr_badge.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _RecordingAdapter implements HttpClientAdapter {
  _RecordingAdapter(this.body);
  final String body;
  final calls = <(String method, String path, String? payload)>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<List<int>>? requestStream,
      Future<void>? cancelFuture) async {
    calls.add((options.method, options.path, options.data?.toString()));
    return ResponseBody.fromString(body, 200, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    });
  }

  @override
  void close({bool force = false}) {}
}

Dio _dioWith(_RecordingAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.test'));
  dio.httpClientAdapter = adapter;
  return dio;
}

/// Exactly what `GET /elearning/courses` returns per item.
Map<String, dynamic> courseListJson({
  String status = 'not_started',
  int? score,
  bool published = true,
  String period = 'monthly',
  String periodLabel = '2026-08',
}) =>
    {
      'id': 'c1',
      'title': 'Hypertension update',
      'description': 'Latest guidance on first-line therapy.',
      'period': period,
      'periodLabel': periodLabel,
      'passScore': 70,
      'audience': 'mr',
      'isPublished': published,
      'contentCount': 3,
      'questionCount': 5,
      'createdAt': '2026-08-01T09:00:00.000Z',
      'myStatus': status,
      'myScore': score,
    };

/// Exactly what `GET /elearning/courses/:id` returns for a learner.
Map<String, dynamic> courseDetailJson({bool asAdmin = false}) => {
      'id': 'c1',
      'title': 'Hypertension update',
      'description': 'Latest guidance on first-line therapy.',
      'period': 'monthly',
      'periodLabel': '2026-08',
      'passScore': 70,
      'audience': 'mr',
      'isPublished': true,
      'contents': [
        {'id': 'ct2', 'title': 'Slide deck', 'type': 'ppt', 'order': 1},
        {'id': 'ct1', 'title': 'Guideline PDF', 'type': 'pdf', 'order': 0},
        {'id': 'ct3', 'title': 'Case video', 'type': 'video', 'order': 2},
      ],
      'questions': [
        {
          'id': 'q1',
          'text': 'First-line therapy?',
          'options': ['ACE inhibitor', 'Beta blocker'],
          'order': 0,
          if (asAdmin) 'correctIndex': 0,
        },
      ],
      'myStatus': 'not_started',
      'myScore': null,
    };

void main() {
  group('course parsing', () {
    test('carries every field the list DTO sends', () {
      final c = Course.fromJson(courseListJson(status: 'passed', score: 88));
      expect(c.id, 'c1');
      expect(c.title, 'Hypertension update');
      expect(c.period, LearningPeriod.monthly);
      expect(c.periodLabel, '2026-08');
      expect(c.passScore, 70);
      expect(c.audience, LearningAudience.mr);
      expect(c.isPublished, isTrue);
      expect(c.contentCount, 3);
      expect(c.questionCount, 5);
      expect(c.myStatus, LearningStatus.passed);
      expect(c.myScore, 88);
    });

    test('a bare row degrades rather than throwing', () {
      final c = Course.fromJson({'id': 'x'});
      expect(c.title, 'Untitled course');
      expect(c.passScore, 60, reason: 'the schema default');
      expect(c.myStatus, LearningStatus.notStarted);
      expect(c.hasExam, isFalse);
    });

    test('material is sorted by order, not by the array position', () {
      // The detail endpoint orders by `order`, but a client must not rely on
      // an incidental array order for something a manager explicitly sequenced.
      final c = Course.fromJson(courseDetailJson());
      expect(c.contents.map((x) => x.id).toList(), ['ct1', 'ct2', 'ct3']);
    });

    test('counts fall back between the list and detail shapes', () {
      // The list sends counts; the detail sends arrays. Neither shape should
      // read as zero material.
      expect(Course.fromJson(courseListJson()).materialCount, 3);
      expect(Course.fromJson(courseDetailJson()).materialCount, 3);
      expect(Course.fromJson(courseListJson()).quizLength, 5);
      expect(Course.fromJson(courseDetailJson()).quizLength, 1);
    });
  });

  group('question parsing', () {
    test('coerces the Json options column rather than casting it', () {
      // `options` is a Prisma Json column. A hard `List<String>` cast throws
      // on anything a seed or import stored as a number.
      final q = LearningQuestion.fromJson({
        'id': 'q1',
        'text': 'How many?',
        'options': [1, 2, 'three'],
        'order': 0,
      });
      expect(q.options, ['1', '2', 'three']);
    });

    test('a learner payload has no correctIndex, and none is invented', () {
      final learner = Course.fromJson(courseDetailJson());
      expect(learner.questions.single.correctIndex, isNull,
          reason: 'defaulting to 0 would show the first option as correct');

      final admin = Course.fromJson(courseDetailJson(asAdmin: true));
      expect(admin.questions.single.correctIndex, 0);
    });

    test('a question with no options does not throw', () {
      final q = LearningQuestion.fromJson({'id': 'q1', 'text': 'x'});
      expect(q.options, isEmpty);
    });
  });

  group('period keys', () {
    test('builds the exact shape PERIOD_LABEL_RE validates', () {
      final d = DateTime(2026, 8, 14);
      expect(LearningPeriod.monthly.keyFor(d), '2026-08');
      expect(LearningPeriod.quarterly.keyFor(d), '2026-Q3');
      expect(LearningPeriod.yearly.keyFor(d), '2026');
    });

    test('quarter boundaries land in the right quarter', () {
      expect(LearningPeriod.quarterly.keyFor(DateTime(2026, 1, 1)), '2026-Q1');
      expect(LearningPeriod.quarterly.keyFor(DateTime(2026, 3, 31)), '2026-Q1');
      expect(LearningPeriod.quarterly.keyFor(DateTime(2026, 4, 1)), '2026-Q2');
      expect(LearningPeriod.quarterly.keyFor(DateTime(2026, 12, 31)), '2026-Q4');
    });

    test('a single-digit month is zero-padded, as the regex demands', () {
      expect(LearningPeriod.monthly.keyFor(DateTime(2026, 3, 5)), '2026-03');
    });

    test('renders a stored key back the way web does', () {
      expect(formatPeriodLabel('2026-Q3'), 'Q3 2026');
      expect(formatPeriodLabel('2026'), '2026');
      expect(formatPeriodLabel(null), '');
      expect(formatPeriodLabel('2026-08'), contains('2026'));
    });
  });

  group('status mapping', () {
    test('maps every wire value the API emits', () {
      expect(LearningStatusX.fromWire('not_started'), LearningStatus.notStarted);
      expect(LearningStatusX.fromWire('in_progress'), LearningStatus.inProgress);
      expect(LearningStatusX.fromWire('passed'), LearningStatus.passed);
      expect(LearningStatusX.fromWire('failed'), LearningStatus.failed);
    });

    test('the underscored wire values round-trip', () {
      for (final s in LearningStatus.values) {
        expect(LearningStatusX.fromWire(s.wire), s, reason: s.name);
      }
      expect(LearningStatus.notStarted.wire, 'not_started');
    });

    test('an unknown status is never treated as passed', () {
      expect(LearningStatusX.fromWire(null), LearningStatus.notStarted);
      expect(LearningStatusX.fromWire('expired'), LearningStatus.notStarted);
    });

    test('tones separate passed, retry and untouched', () {
      expect(learningStatusTone(LearningStatus.passed), PrBadgeTone.success);
      expect(learningStatusTone(LearningStatus.failed), PrBadgeTone.warning);
      expect(learningStatusTone(LearningStatus.notStarted), PrBadgeTone.neutral);
    });

    test('hasAttempted covers both decided states, not just failure', () {
      expect(Course.fromJson(courseListJson(status: 'passed')).hasAttempted, isTrue);
      expect(Course.fromJson(courseListJson(status: 'failed')).hasAttempted, isTrue);
      expect(Course.fromJson(courseListJson()).hasAttempted, isFalse);
    });
  });

  group('results roll-up', () {
    CourseResults resultsOf(List<(String user, int score, String status)> rows) =>
        CourseResults(
          passScore: 70,
          items: [
            for (final (user, score, status) in rows)
              CourseResult.fromJson({
                'id': '$user-$score',
                'userId': user,
                'userName': user,
                'score': score,
                'status': status,
              }),
          ],
        );

    test('pass rate and average are computed over attempts', () {
      final r = resultsOf([('u1', 80, 'passed'), ('u2', 40, 'failed')]);
      expect(r.attempts, 2);
      expect(r.passRate, 50);
      expect(r.averageScore, 60);
    });

    test('learners passed counts people, not attempts', () {
      // u1 passed twice — retaking an already-passed course must not inflate
      // the headline "how many of my team are trained" number.
      final r = resultsOf([
        ('u1', 80, 'passed'),
        ('u1', 90, 'passed'),
        ('u2', 75, 'passed'),
      ]);
      expect(r.attempts, 3);
      expect(r.passedCount, 3, reason: 'attempts that passed');
      expect(r.learnersPassed, 2, reason: 'distinct people who passed');
    });

    test('an empty result set does not divide by zero', () {
      expect(CourseResults.empty.passRate, 0);
      expect(CourseResults.empty.averageScore, 0);
    });
  });

  group('requests', () {
    test('the exam submits answers keyed by question id', () async {
      // The API scores by id; sending positions would score the wrong answers
      // whenever a question is reordered or deleted.
      final adapter = _RecordingAdapter(
          '{"attemptId":"a1","score":80,"passScore":70,"passed":true,"correct":4,"total":5}');
      final result =
          await ELearningApi(_dioWith(adapter)).submit('c1', {'q1': 0, 'q2': 2});
      expect(adapter.calls.single.$1, 'POST');
      expect(adapter.calls.single.$2, '/elearning/courses/c1/submit');
      expect(adapter.calls.single.$3, allOf(contains('q1'), contains('answers')));
      expect(result.passed, isTrue);
      expect(result.score, 80);
    });

    test('material bytes come from the auth-gated file route', () async {
      final adapter = _RecordingAdapter('');
      await ELearningApi(_dioWith(adapter)).contentBytes('ct1');
      expect(adapter.calls.single.$1, 'GET');
      expect(adapter.calls.single.$2, '/elearning/content/ct1/file');
    });

    test('publishing sends only isPublished, leaving the rest untouched',
        () async {
      final adapter = _RecordingAdapter('{"id":"c1","isPublished":true}');
      await ELearningApi(_dioWith(adapter)).updateCourse('c1', isPublished: true);
      final payload = adapter.calls.single.$3!;
      expect(payload, contains('isPublished'));
      expect(payload, isNot(contains('title')),
          reason: 'a publish toggle must not rewrite the course fields');
    });

    test('deleting a question hits the route web could never reach', () async {
      final adapter = _RecordingAdapter('{"ok":true}');
      await ELearningApi(_dioWith(adapter)).deleteQuestion('q1');
      expect(adapter.calls.single.$1, 'DELETE');
      expect(adapter.calls.single.$2, '/elearning/questions/q1');
    });
  });

  group('local reading progress', () {
    setUp(() => SharedPreferences.setMockInitialValues({}));

    Future<LearningProgressStore> store() async =>
        LearningProgressStore(await SharedPreferences.getInstance());

    test('round-trips the viewed set, resume point and last content', () async {
      final s = await store();
      await s.write(
        'c1',
        LearningProgress(
          viewedContentIds: const {'ct1', 'ct2'},
          lastContentId: 'ct2',
          videoPositions: const {'ct3': 125},
          lastOpenedAt: DateTime.utc(2026, 8, 14, 10),
        ),
      );
      final read = s.read('c1');
      expect(read.viewedContentIds, {'ct1', 'ct2'});
      expect(read.lastContentId, 'ct2');
      expect(read.positionFor('ct3'), 125);
      expect(read.lastOpenedAt?.toUtc(), DateTime.utc(2026, 8, 14, 10));
    });

    test('an unknown course reads as empty, not as an error', () async {
      final s = await store();
      expect(s.read('nope').viewedContentIds, isEmpty);
      expect(s.read('nope').positionFor('ct1'), 0);
    });

    test('a corrupt entry falls back to empty instead of breaking the screen',
        () async {
      SharedPreferences.setMockInitialValues({
        'elearning.progress.c1': 'not json at all',
      });
      final s = await store();
      expect(s.read('c1').viewedContentIds, isEmpty);
    });

    test('the reading fraction never exceeds one or divides by zero', () {
      const p = LearningProgress(viewedContentIds: {'a', 'b', 'c'});
      expect(p.fractionOf(0), 0);
      expect(p.fractionOf(2), 1.0, reason: 'stale ids must not overflow the bar');
      expect(p.fractionOf(6), closeTo(0.5, 0.001));
    });
  });

  group('library screen', () {
    Future<void> pumpLibrary(WidgetTester tester, List<Course> courses) async {
      tester.view.physicalSize = const Size(900, 1600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      SharedPreferences.setMockInitialValues({});

      await tester.pumpWidget(ProviderScope(
        overrides: [coursesProvider.overrideWith((ref) async => courses)],
        child: MaterialApp(theme: AppTheme.light(), home: const ELearningScreen()),
      ));
      await tester.pumpAndSettle();
    }

    testWidgets('offers the learner status filters', (tester) async {
      await pumpLibrary(tester, [Course.fromJson(courseListJson())]);
      for (final label in ['All', 'To do', 'Passed', 'Retry']) {
        expect(find.widgetWithText(ChoiceChip, label), findsOneWidget, reason: label);
      }
    });

    testWidgets('filters down to the passed courses', (tester) async {
      await pumpLibrary(tester, [
        Course.fromJson(courseListJson(status: 'passed', score: 90)),
        Course.fromJson({
          ...courseListJson(),
          'id': 'c2',
          'title': 'Diabetes basics',
        }),
      ]);
      expect(find.text('Diabetes basics'), findsOneWidget);

      final chip = find.widgetWithText(ChoiceChip, 'Passed');
      await tester.ensureVisible(chip);
      await tester.pump();
      await tester.tap(chip);
      await tester.pumpAndSettle();

      expect(find.text('Diabetes basics'), findsNothing);
      expect(find.text('Hypertension update'), findsOneWidget);
      expect(find.text('1 course'), findsOneWidget);
    });

    testWidgets('search narrows by title', (tester) async {
      await pumpLibrary(tester, [
        Course.fromJson(courseListJson()),
        Course.fromJson({
          ...courseListJson(),
          'id': 'c2',
          'title': 'Diabetes basics',
        }),
      ]);
      await tester.enterText(find.byType(TextField), 'diabet');
      await tester.pumpAndSettle();
      expect(find.text('Diabetes basics'), findsOneWidget);
      expect(find.text('Hypertension update'), findsNothing);
    });

    testWidgets('an empty library explains itself instead of showing a blank list',
        (tester) async {
      await pumpLibrary(tester, const []);
      expect(find.text('No courses yet'), findsOneWidget);
    });
  });

  group('quiz screen', () {
    Future<void> pumpQuiz(WidgetTester tester, Course course) async {
      tester.view.physicalSize = const Size(900, 1600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      await tester.pumpWidget(ProviderScope(
        child: MaterialApp(
          theme: AppTheme.light(),
          home: QuizScreen(course: course),
        ),
      ));
      await tester.pumpAndSettle();
    }

    Course twoQuestionCourse() => Course.fromJson({
          ...courseDetailJson(),
          'questions': [
            {
              'id': 'q1',
              'text': 'First-line therapy?',
              'options': ['ACE inhibitor', 'Beta blocker'],
              'order': 0,
            },
            {
              'id': 'q2',
              'text': 'Target BP?',
              'options': ['140/90', '130/80'],
              'order': 1,
            },
          ],
        });

    testWidgets('shows one question at a time with a running answered count',
        (tester) async {
      await pumpQuiz(tester, twoQuestionCourse());
      expect(find.text('QUESTION 1 OF 2'), findsOneWidget);
      expect(find.text('Target BP?'), findsNothing,
          reason: 'the second question is a page away');
      expect(find.text('0 of 2 answered'), findsOneWidget);
    });

    testWidgets('answering advances and updates the count', (tester) async {
      await pumpQuiz(tester, twoQuestionCourse());
      await tester.tap(find.text('ACE inhibitor'));
      await tester.pumpAndSettle();
      expect(find.text('1 of 2 answered'), findsOneWidget);
      expect(find.text('QUESTION 2 OF 2'), findsOneWidget);
    });

    testWidgets('review cannot be opened before anything is answered',
        (tester) async {
      await pumpQuiz(tester, twoQuestionCourse());
      final button = find.widgetWithText(InkWell, 'Review answers');
      expect(tester.widget<InkWell>(button).onTap, isNull,
          reason: 'there is nothing to review yet');
    });

    testWidgets('submit stays disabled while a question is unanswered',
        (tester) async {
      // The API scores every question, so a partial submission would be
      // scored as wrong rather than rejected — web disables Submit for the
      // same reason.
      await pumpQuiz(tester, twoQuestionCourse());
      await tester.tap(find.text('ACE inhibitor'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Review answers'));
      await tester.pumpAndSettle();

      expect(find.textContaining('still blank'), findsOneWidget);
      final submit = find.widgetWithText(InkWell, 'Submit exam');
      expect(tester.widget<InkWell>(submit).onTap, isNull);
    });

    testWidgets('the review list names the chosen answer for each question',
        (tester) async {
      await pumpQuiz(tester, twoQuestionCourse());
      await tester.tap(find.text('ACE inhibitor'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('130/80'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Review & submit'));
      await tester.pumpAndSettle();

      expect(find.text('1. First-line therapy?'), findsOneWidget);
      expect(find.text('2. Target BP?'), findsOneWidget);
      expect(find.text('2 of 2 answered'), findsOneWidget);
      expect(find.text('Not answered'), findsNothing);
    });
  });
}
