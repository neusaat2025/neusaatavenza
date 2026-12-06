import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import 'dio_client.dart';

/// How often a course recurs. Drives the shape of [Course.periodLabel].
enum LearningPeriod { monthly, quarterly, yearly }

extension LearningPeriodX on LearningPeriod {
  String get wire => name;

  String get label => switch (this) {
        LearningPeriod.monthly => 'Monthly',
        LearningPeriod.quarterly => 'Quarterly',
        LearningPeriod.yearly => 'Yearly',
      };

  static LearningPeriod fromWire(String? v) => switch (v) {
        'quarterly' => LearningPeriod.quarterly,
        'yearly' => LearningPeriod.yearly,
        _ => LearningPeriod.monthly,
      };

  /// The machine-sortable key the API validates, e.g. `2026-08`, `2026-Q3`,
  /// `2026`. Mirrors `buildPeriodLabel` in apps/web/lib/api.ts, which mirrors
  /// `PERIOD_LABEL_RE` in apps/api/src/routes/elearning.ts.
  String keyFor(DateTime date) => switch (this) {
        LearningPeriod.yearly => '${date.year}',
        LearningPeriod.quarterly =>
          '${date.year}-Q${((date.month - 1) ~/ 3) + 1}',
        LearningPeriod.monthly =>
          '${date.year}-${date.month.toString().padLeft(2, '0')}',
      };
}

/// Render a stored period key back into something readable.
String formatPeriodLabel(String? label) {
  if (label == null || label.isEmpty) return '';
  final month = RegExp(r'^(\d{4})-(0[1-9]|1[0-2])$').firstMatch(label);
  if (month != null) {
    return DateFormat('MMM yyyy')
        .format(DateTime(int.parse(month.group(1)!), int.parse(month.group(2)!)));
  }
  final quarter = RegExp(r'^(\d{4})-Q([1-4])$').firstMatch(label);
  if (quarter != null) return 'Q${quarter.group(2)} ${quarter.group(1)}';
  return label;
}

enum LearningAudience { all, mr, manager }

extension LearningAudienceX on LearningAudience {
  String get wire => name;

  String get label => switch (this) {
        LearningAudience.all => 'Everyone',
        LearningAudience.mr => 'Field reps (MR)',
        LearningAudience.manager => 'Managers',
      };

  static LearningAudience fromWire(String? v) => switch (v) {
        'mr' => LearningAudience.mr,
        'manager' => LearningAudience.manager,
        _ => LearningAudience.all,
      };
}

enum LearningContentType { pdf, ppt, video }

extension LearningContentTypeX on LearningContentType {
  String get wire => name;

  String get label => switch (this) {
        LearningContentType.pdf => 'PDF',
        LearningContentType.ppt => 'Slides',
        LearningContentType.video => 'Video',
      };

  static LearningContentType fromWire(String? v) => switch (v) {
        'ppt' => LearningContentType.ppt,
        'video' => LearningContentType.video,
        _ => LearningContentType.pdf,
      };
}

/// The learner's standing on a course, as `myStatus` reports it.
enum LearningStatus { notStarted, inProgress, passed, failed }

extension LearningStatusX on LearningStatus {
  String get wire => switch (this) {
        LearningStatus.notStarted => 'not_started',
        LearningStatus.inProgress => 'in_progress',
        LearningStatus.passed => 'passed',
        LearningStatus.failed => 'failed',
      };

  String get label => switch (this) {
        LearningStatus.notStarted => 'Not started',
        LearningStatus.inProgress => 'In progress',
        LearningStatus.passed => 'Passed',
        LearningStatus.failed => 'Retry',
      };

  static LearningStatus fromWire(String? v) => switch (v) {
        'in_progress' => LearningStatus.inProgress,
        'passed' => LearningStatus.passed,
        'failed' => LearningStatus.failed,
        _ => LearningStatus.notStarted,
      };
}

class LearningContentItem {
  const LearningContentItem({
    required this.id,
    required this.title,
    required this.type,
    required this.order,
    this.viewed = false,
    this.completed = false,
    this.position = 0,
  });

  final String id;
  final String title;
  final LearningContentType type;
  final int order;

  /// Opened at least once. Server-held now — this used to live only in
  /// SharedPreferences, so a reinstall wiped it and web disagreed with mobile.
  final bool viewed;

  /// Reached the end, as opposed to merely opened.
  final bool completed;

  /// Where to resume a video, in whole seconds. Always 0 for a document.
  final int position;

  factory LearningContentItem.fromJson(Map<String, dynamic> j) =>
      LearningContentItem(
        id: (j['id'] ?? '').toString(),
        title: (j['title'] as String?) ?? 'Untitled',
        type: LearningContentTypeX.fromWire(j['type'] as String?),
        order: (j['order'] as num?)?.toInt() ?? 0,
        viewed: j['viewed'] == true,
        completed: j['completed'] == true,
        position: (j['position'] as num?)?.toInt() ?? 0,
      );
}

/// One past sitting of a course assessment.
class LearningAttempt {
  const LearningAttempt({
    required this.id,
    required this.score,
    required this.status,
    this.submittedAt,
  });

  final String id;
  final int score;
  final LearningStatus status;
  final DateTime? submittedAt;

  factory LearningAttempt.fromJson(Map<String, dynamic> j) => LearningAttempt(
        id: (j['id'] ?? '').toString(),
        score: (j['score'] as num?)?.toInt() ?? 0,
        status: LearningStatusX.fromWire(j['status'] as String?),
        submittedAt:
            DateTime.tryParse((j['submittedAt'] ?? '').toString())?.toLocal(),
      );
}

/// One question as it appeared on a submitted attempt, with what was chosen.
class ReviewedQuestion {
  const ReviewedQuestion({
    required this.id,
    required this.text,
    required this.options,
    required this.correctIndex,
    required this.correct,
    this.chosenIndex,
  });

  final String id;
  final String text;
  final List<String> options;
  final int correctIndex;
  final bool correct;

  /// Null when the question was left unanswered — distinct from picking wrong.
  final int? chosenIndex;

  factory ReviewedQuestion.fromJson(Map<String, dynamic> j) => ReviewedQuestion(
        id: (j['id'] ?? '').toString(),
        text: (j['text'] as String?) ?? '',
        options: j['options'] is List
            ? (j['options'] as List).map((o) => o.toString()).toList()
            : const [],
        correctIndex: (j['correctIndex'] as num?)?.toInt() ?? 0,
        correct: j['correct'] == true,
        chosenIndex: (j['chosenIndex'] as num?)?.toInt(),
      );
}

/// A submitted attempt, question by question.
///
/// Failing used to say only *that* you failed: the chosen answers were stored
/// but never returned, so there was no way to know what to study.
class AttemptReview {
  const AttemptReview({
    required this.attemptId,
    required this.courseTitle,
    required this.score,
    required this.passScore,
    required this.status,
    required this.questions,
    this.submittedAt,
  });

  final String attemptId;
  final String courseTitle;
  final int score;
  final int passScore;
  final LearningStatus status;
  final List<ReviewedQuestion> questions;
  final DateTime? submittedAt;

  int get correctCount => questions.where((q) => q.correct).length;

  factory AttemptReview.fromJson(Map<String, dynamic> j) => AttemptReview(
        attemptId: (j['attemptId'] ?? '').toString(),
        courseTitle: (j['courseTitle'] as String?) ?? 'Course',
        score: (j['score'] as num?)?.toInt() ?? 0,
        passScore: (j['passScore'] as num?)?.toInt() ?? 60,
        status: LearningStatusX.fromWire(j['status'] as String?),
        submittedAt:
            DateTime.tryParse((j['submittedAt'] ?? '').toString())?.toLocal(),
        questions: j['questions'] is List
            ? (j['questions'] as List)
                .whereType<Map>()
                .map((q) => ReviewedQuestion.fromJson(Map<String, dynamic>.from(q)))
                .toList()
            : const [],
      );
}

class LearningQuestion {
  const LearningQuestion({
    required this.id,
    required this.text,
    required this.options,
    required this.order,
    this.correctIndex,
  });

  final String id;
  final String text;
  final List<String> options;
  final int order;

  /// Only sent to admins — the learner payload omits it entirely.
  final int? correctIndex;

  factory LearningQuestion.fromJson(Map<String, dynamic> j) => LearningQuestion(
        id: (j['id'] ?? '').toString(),
        text: (j['text'] as String?) ?? '',
        // `options` is a Json column, so it arrives as a bare list of whatever
        // was stored. Coerce rather than cast.
        options: (j['options'] is List)
            ? (j['options'] as List).map((o) => o.toString()).toList()
            : const [],
        order: (j['order'] as num?)?.toInt() ?? 0,
        correctIndex: (j['correctIndex'] as num?)?.toInt(),
      );
}

class Course {
  const Course({
    required this.id,
    required this.title,
    required this.period,
    required this.periodLabel,
    required this.passScore,
    required this.audience,
    required this.isPublished,
    this.description,
    this.contentCount = 0,
    this.questionCount = 0,
    this.createdAt,
    this.myStatus = LearningStatus.notStarted,
    this.myScore,
    this.contents = const [],
    this.questions = const [],
    this.maxAttempts,
    this.attemptsLeft,
    this.requireContent = false,
    this.attemptCount = 0,
    this.viewedCount = 0,
    this.completedCount = 0,
    this.canTakeQuiz = true,
    this.quizBlockedReason,
    this.myAttempts = const [],
    this.audiences = const [LearningAudience.all],
  });

  final String id;
  final String title;
  final String? description;
  final LearningPeriod period;
  final String periodLabel;
  final int passScore;
  final LearningAudience audience;
  final bool isPublished;

  /// Counts come from the list endpoint; the detail endpoint sends the arrays
  /// instead, so [materialCount] reads whichever is populated.
  final int contentCount;
  final int questionCount;
  final DateTime? createdAt;

  final LearningStatus myStatus;
  final int? myScore;

  final List<LearningContentItem> contents;
  final List<LearningQuestion> questions;

  /// Null means unlimited sittings.
  final int? maxAttempts;

  /// Null when unlimited; otherwise how many sittings remain.
  final int? attemptsLeft;

  /// Every piece of material must be opened before the assessment unlocks.
  final bool requireContent;

  final int attemptCount;

  /// Materials opened / finished, counted server-side.
  final int viewedCount;
  final int completedCount;

  /// Whether the assessment is open, and the server's own sentence for why not.
  /// Taken rather than re-derived, so both clients say the same thing and
  /// neither can disagree with what submit will actually allow.
  final bool canTakeQuiz;
  final String? quizBlockedReason;

  /// Every past sitting, newest first.
  final List<LearningAttempt> myAttempts;

  /// Who the course is for. `[all]` means everybody.
  ///
  /// A list because one course routinely targets reps *and* their managers,
  /// which the single [audience] value could not express — an author had to
  /// duplicate the course. [audience] is kept in sync by the server as the
  /// first entry, for older clients.
  final List<LearningAudience> audiences;

  String get audienceLabel => audiences.contains(LearningAudience.all)
      ? LearningAudience.all.label
      : audiences.map((a) => a.label).join(' + ');

  int get materialCount => contents.isNotEmpty ? contents.length : contentCount;

  /// How far through the material, for a progress ring.
  double get materialFraction {
    final total = materialCount;
    if (total <= 0) return 0;
    return (viewedCount / total).clamp(0.0, 1.0);
  }
  int get quizLength => questions.isNotEmpty ? questions.length : questionCount;

  bool get isPassed => myStatus == LearningStatus.passed;
  bool get hasAttempted =>
      myStatus == LearningStatus.passed || myStatus == LearningStatus.failed;

  /// A course cannot be published without an assessment, so a published course
  /// with no questions should not offer an exam either.
  bool get hasExam => quizLength > 0;

  String get periodDisplay {
    final formatted = formatPeriodLabel(periodLabel);
    return formatted.isEmpty ? period.label : '${period.label} · $formatted';
  }

  factory Course.fromJson(Map<String, dynamic> j) {
    final contents = j['contents'];
    final questions = j['questions'];
    return Course(
      id: (j['id'] ?? '').toString(),
      title: (j['title'] as String?) ?? 'Untitled course',
      description: j['description'] as String?,
      period: LearningPeriodX.fromWire(j['period'] as String?),
      periodLabel: (j['periodLabel'] as String?) ?? '',
      passScore: (j['passScore'] as num?)?.toInt() ?? 60,
      audience: LearningAudienceX.fromWire(j['audience'] as String?),
      isPublished: j['isPublished'] == true,
      contentCount: (j['contentCount'] as num?)?.toInt() ?? 0,
      questionCount: (j['questionCount'] as num?)?.toInt() ?? 0,
      createdAt: DateTime.tryParse((j['createdAt'] ?? '').toString())?.toLocal(),
      myStatus: LearningStatusX.fromWire(j['myStatus'] as String?),
      myScore: (j['myScore'] as num?)?.toInt(),
      maxAttempts: (j['maxAttempts'] as num?)?.toInt(),
      attemptsLeft: (j['attemptsLeft'] as num?)?.toInt(),
      requireContent: j['requireContent'] == true,
      attemptCount: (j['attemptCount'] as num?)?.toInt() ?? 0,
      viewedCount: (j['viewedCount'] as num?)?.toInt() ?? 0,
      completedCount: (j['completedCount'] as num?)?.toInt() ?? 0,
      // The list endpoint does not send this; only the detail does. Defaulting
      // to true there keeps the card's button enabled until the detail says
      // otherwise, rather than showing every course as locked.
      canTakeQuiz: j['canTakeQuiz'] as bool? ?? true,
      quizBlockedReason: j['quizBlockedReason'] as String?,
      // Falls back to the legacy scalar, so a payload from an API that predates
      // the list still renders an audience rather than defaulting to everybody.
      audiences: j['audiences'] is List && (j['audiences'] as List).isNotEmpty
          ? (j['audiences'] as List)
              .map((a) => LearningAudienceX.fromWire(a?.toString()))
              .toSet()
              .toList()
          : [LearningAudienceX.fromWire(j['audience'] as String?)],
      myAttempts: j['myAttempts'] is List
          ? (j['myAttempts'] as List)
              .whereType<Map>()
              .map((a) => LearningAttempt.fromJson(Map<String, dynamic>.from(a)))
              .toList()
          : const [],
      contents: contents is List
          ? (contents
              .whereType<Map<String, dynamic>>()
              .map(LearningContentItem.fromJson)
              .toList()
            ..sort((a, b) => a.order.compareTo(b.order)))
          : const [],
      questions: questions is List
          ? (questions
              .whereType<Map<String, dynamic>>()
              .map(LearningQuestion.fromJson)
              .toList()
            ..sort((a, b) => a.order.compareTo(b.order)))
          : const [],
    );
  }
}

class QuizResult {
  const QuizResult({
    required this.attemptId,
    required this.score,
    required this.passScore,
    required this.passed,
    required this.correct,
    required this.total,
    this.attemptsLeft,
  });

  final String attemptId;
  final int score;
  final int passScore;
  final bool passed;
  final int correct;
  final int total;

  /// Null when the course allows unlimited sittings.
  final int? attemptsLeft;

  factory QuizResult.fromJson(Map<String, dynamic> j) => QuizResult(
        attemptId: (j['attemptId'] ?? '').toString(),
        score: (j['score'] as num?)?.toInt() ?? 0,
        passScore: (j['passScore'] as num?)?.toInt() ?? 0,
        passed: j['passed'] == true,
        attemptsLeft: (j['attemptsLeft'] as num?)?.toInt(),
        correct: (j['correct'] as num?)?.toInt() ?? 0,
        total: (j['total'] as num?)?.toInt() ?? 0,
      );
}

/// One learner's attempt, as the admin results view lists them.
class CourseResult {
  const CourseResult({
    required this.id,
    required this.userId,
    required this.userName,
    required this.score,
    required this.status,
    this.submittedAt,
  });

  final String id;
  final String userId;
  final String userName;
  final int score;
  final LearningStatus status;
  final DateTime? submittedAt;

  factory CourseResult.fromJson(Map<String, dynamic> j) => CourseResult(
        id: (j['id'] ?? '').toString(),
        userId: (j['userId'] ?? '').toString(),
        userName: (j['userName'] as String?) ?? '—',
        score: (j['score'] as num?)?.toInt() ?? 0,
        status: LearningStatusX.fromWire(j['status'] as String?),
        submittedAt: DateTime.tryParse((j['submittedAt'] ?? '').toString())?.toLocal(),
      );
}

class CourseResults {
  const CourseResults({required this.passScore, required this.items});

  final int passScore;
  final List<CourseResult> items;

  int get attempts => items.length;
  int get passedCount => items.where((r) => r.status == LearningStatus.passed).length;

  /// Distinct learners who have passed at least once.
  int get learnersPassed => items
      .where((r) => r.status == LearningStatus.passed)
      .map((r) => r.userId)
      .toSet()
      .length;

  int get passRate => items.isEmpty ? 0 : ((passedCount / items.length) * 100).round();

  int get averageScore => items.isEmpty
      ? 0
      : (items.map((r) => r.score).reduce((a, b) => a + b) / items.length).round();

  static const empty = CourseResults(passScore: 0, items: []);
}

class ELearningApi {
  ELearningApi(this._dio);
  final Dio _dio;

  /// `CourseFields` caps the description at 2000 and requires a 2-char title.
  static const maxDescriptionLength = 2000;
  static const minTitleLength = 2;

  /// `AddQuestion` takes between two and six options.
  static const minOptions = 2;
  static const maxOptions = 6;

  /// The upload route accepts exactly these extensions.
  static const uploadExtensions = [
    'pdf', 'ppt', 'pptx', 'mp4', 'mov', 'm4v', 'webm',
  ];

  Future<List<Course>> courses() async {
    final r = await _dio.get<dynamic>('/elearning/courses');
    final raw = r.data is Map ? r.data['items'] : r.data;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(Course.fromJson).toList();
  }

  Future<Course> course(String id) async {
    final r = await _dio.get<dynamic>('/elearning/courses/$id');
    return Course.fromJson(r.data as Map<String, dynamic>);
  }

  /// Course material bytes.
  ///
  /// `/elearning/content/:id/file` is auth-gated and streams from tenant
  /// storage, so the bytes have to come through the authenticated client — a
  /// plain URL would 401.
  Future<Uint8List> contentBytes(String contentId) async {
    final r = await _dio.get<List<int>>(
      '/elearning/content/$contentId/file',
      options: Options(responseType: ResponseType.bytes),
    );
    return Uint8List.fromList(r.data ?? const []);
  }

  /// A streamable URL for one piece of material.
  ///
  /// The player cannot send an `Authorization` header, so it carries a
  /// short-lived ticket in the query instead — the same mechanism e-detailing
  /// uses. This is what lets a video start on the first frame rather than after
  /// the whole file has downloaded, and lets the learner seek.
  Future<String> contentStreamUrl(String contentId) async {
    final r = await _dio.get<dynamic>('/elearning/content/$contentId/file-token');
    final token = (r.data is Map ? r.data['token'] : null)?.toString();
    if (token == null || token.isEmpty) {
      throw StateError('No streaming ticket was issued for this material.');
    }
    final base = _dio.options.baseUrl.replaceAll(RegExp(r'/+$'), '');
    return '$base/elearning/content/$contentId/file?token=$token';
  }

  /// Record that a learner opened a piece of material, and how far in.
  ///
  /// Best-effort by design: a failure here must never stop somebody reading.
  /// The server upserts, so repeating a call is not a second event.
  Future<void> saveProgress(
    String courseId, {
    required String contentId,
    int position = 0,
    bool completed = false,
  }) async {
    await _dio.put<dynamic>(
      '/elearning/courses/$courseId/progress',
      data: {'contentId': contentId, 'position': position, 'completed': completed},
    );
  }

  /// One submitted attempt, question by question.
  Future<AttemptReview> reviewAttempt(String attemptId) async {
    final r = await _dio.get<dynamic>('/elearning/attempts/$attemptId');
    return AttemptReview.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// Score an attempt. `answers` is keyed by question id — the API scores by
  /// id, not by position.
  Future<QuizResult> submit(String courseId, Map<String, int> answers) async {
    final r = await _dio.post<dynamic>(
      '/elearning/courses/$courseId/submit',
      data: {'answers': answers},
    );
    return QuizResult.fromJson(r.data as Map<String, dynamic>);
  }

  // ── admin ────────────────────────────────────────────────────────────────

  Future<String?> createCourse({
    required String title,
    String? description,
    required LearningPeriod period,
    required String periodLabel,
    int passScore = 60,
    List<LearningAudience> audiences = const [LearningAudience.all],
  }) async {
    final r = await _dio.post<dynamic>('/elearning/courses', data: {
      'title': title,
      if (description != null && description.isNotEmpty) 'description': description,
      'period': period.wire,
      'periodLabel': periodLabel,
      'passScore': passScore,
      // The list is authoritative; the server derives the legacy scalar from
      // it, so sending both here would just be two sources for one fact.
      'audiences': (audiences.isEmpty ? [LearningAudience.all] : audiences)
          .map((a) => a.wire)
          .toList(),
    });
    return r.data is Map ? r.data['id']?.toString() : null;
  }

  Future<void> updateCourse(
    String id, {
    String? title,
    String? description,
    LearningPeriod? period,
    String? periodLabel,
    int? passScore,
    List<LearningAudience>? audiences,
    bool? isPublished,
  }) async {
    await _dio.patch<dynamic>('/elearning/courses/$id', data: {
      if (title != null) 'title': title,
      if (description != null) 'description': description,
      if (period != null) 'period': period.wire,
      if (periodLabel != null) 'periodLabel': periodLabel,
      if (passScore != null) 'passScore': passScore,
      // Omitted unless the caller actually changed it — sending it on a publish
      // toggle would reset a manager-only course to everybody.
      if (audiences != null && audiences.isNotEmpty)
        'audiences': audiences.map((a) => a.wire).toList(),
      if (isPublished != null) 'isPublished': isPublished,
    });
  }

  Future<void> deleteCourse(String id) =>
      _dio.delete<dynamic>('/elearning/courses/$id');

  Future<void> addQuestion(
    String courseId, {
    required String text,
    required List<String> options,
    required int correctIndex,
    int order = 0,
  }) async {
    await _dio.post<dynamic>('/elearning/courses/$courseId/questions', data: {
      'text': text,
      'options': options,
      'correctIndex': correctIndex,
      'order': order,
    });
  }

  /// Amend a question.
  ///
  /// Only delete existed before, so fixing a typo meant deleting and retyping —
  /// which lost the question's place in the paper. Editing does not rescore
  /// past attempts; the server returns how many exist so the caller can warn.
  Future<int> updateQuestion(
    String questionId, {
    String? text,
    List<String>? options,
    int? correctIndex,
  }) async {
    final r = await _dio.patch<dynamic>('/elearning/questions/$questionId', data: {
      if (text != null) 'text': text,
      if (options != null) 'options': options,
      if (correctIndex != null) 'correctIndex': correctIndex,
    });
    return (r.data is Map ? (r.data['existingAttempts'] as num?)?.toInt() : null) ?? 0;
  }

  Future<void> deleteQuestion(String questionId) =>
      _dio.delete<dynamic>('/elearning/questions/$questionId');

  /// Upload one piece of material and return its storage key plus the type the
  /// server derived from the extension.
  ///
  /// Storage (MinIO) is only reachable on the API's internal network, so the
  /// bytes go through the API rather than to a presigned URL — the same reason
  /// `/detailing/upload` works this way.
  Future<({String key, LearningContentType type})> uploadContentFile({
    required List<int> bytes,
    required String filename,
  }) async {
    final form = FormData.fromMap({
      'file': MultipartFile.fromBytes(bytes, filename: filename),
    });
    final r = await _dio.post<dynamic>('/elearning/upload', data: form);
    final data = r.data is Map ? Map<String, dynamic>.from(r.data as Map) : const {};
    final key = data['key']?.toString();
    if (key == null || key.isEmpty) {
      throw StateError('The file was not stored. Please try again.');
    }
    return (
      key: key,
      type: LearningContentTypeX.fromWire(data['type']?.toString()),
    );
  }

  /// Attach an uploaded file to a course as a piece of material.
  Future<void> addContent(
    String courseId, {
    required String title,
    required LearningContentType type,
    required String s3Key,
    int order = 0,
  }) async {
    await _dio.post<dynamic>('/elearning/courses/$courseId/content', data: {
      'title': title,
      'type': type.wire,
      's3Key': s3Key,
      'order': order,
    });
  }

  Future<void> updateContent(String contentId, {String? title, int? order}) async {
    await _dio.patch<dynamic>('/elearning/content/$contentId', data: {
      if (title != null) 'title': title,
      if (order != null) 'order': order,
    });
  }

  Future<void> deleteContent(String contentId) =>
      _dio.delete<dynamic>('/elearning/content/$contentId');

  Future<CourseResults> results(String courseId) async {
    final r = await _dio.get<dynamic>('/elearning/courses/$courseId/results');
    final data = r.data;
    if (data is! Map) return CourseResults.empty;
    final raw = data['items'];
    return CourseResults(
      passScore: (data['passScore'] as num?)?.toInt() ?? 0,
      items: raw is List
          ? raw.whereType<Map<String, dynamic>>().map(CourseResult.fromJson).toList()
          : const [],
    );
  }
}

/// One submitted attempt, question by question. Family-keyed on the attempt so
/// two reviews open from a history list do not share a cache entry.
final attemptReviewProvider =
    FutureProvider.autoDispose.family<AttemptReview, String>(
  (ref, attemptId) => ref.watch(elearningApiProvider).reviewAttempt(attemptId),
);

final elearningApiProvider =
    Provider<ELearningApi>((ref) => ELearningApi(ref.watch(apiClientProvider)));

final coursesProvider =
    FutureProvider<List<Course>>((ref) => ref.watch(elearningApiProvider).courses());

final courseProvider = FutureProvider.family<Course, String>(
  (ref, id) => ref.watch(elearningApiProvider).course(id),
);

/// Material bytes, kept alive so paging back to a course does not re-download
/// a file the learner already has.
final learningContentProvider =
    FutureProvider.family<Uint8List, String>((ref, contentId) {
  ref.keepAlive();
  return ref.watch(elearningApiProvider).contentBytes(contentId);
});

final courseResultsProvider = FutureProvider.family<CourseResults, String>(
  (ref, courseId) => ref.watch(elearningApiProvider).results(courseId),
);
