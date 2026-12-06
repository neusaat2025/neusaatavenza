// Authoring a course from the phone.
//
// Mobile could create a course and then not finish it: there was no way to
// upload material and no way to write a question — and a course cannot be
// published without at least one question, so a course started on the phone
// could only ever be completed from the web dashboard.
//
// The keyboard case is the same one the visits screens carry: this screen is
// pushed inside AppShell's navigator, so its Scaffold resized on top of the
// shell's own resize and left a blank band below any focused field.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final detail = File('lib/features/elearning/course_detail_screen.dart')
      .readAsStringSync();
  final api = File('lib/core/api/elearning_api.dart').readAsStringSync();
  final editor = File('lib/features/elearning/question_editor_sheet.dart')
      .readAsStringSync();
  final form =
      File('lib/features/elearning/new_course_sheet.dart').readAsStringSync();

  group('material can be uploaded from the phone', () {
    test('the client can send a file and attach it', () {
      expect(api, contains('uploadContentFile('));
      expect(api, contains("'/elearning/upload'"));
      expect(api, contains('Future<void> addContent('));
      expect(api, contains("/content'"));
    });

    test('bytes go through the API, not to a presigned URL', () {
      // Storage is only reachable on the API's internal network, so a
      // presigned URL would point somewhere the phone cannot reach.
      expect(api, contains('MultipartFile.fromBytes'));
      expect(api, isNot(contains('getUploadUrl')));
    });

    test('an unreadable pick is reported rather than sent as nothing', () {
      // `withData: true` normally fills bytes, but a large file on a
      // memory-pressured device can come back with a path and no bytes.
      expect(detail, contains('final bytes = file.bytes;'));
      expect(detail, contains('could not be read'));
    });

    test('the picker offers exactly what the upload route accepts', () {
      expect(detail, contains('ELearningApi.uploadExtensions'));
      expect(
          api, contains("'pdf', 'ppt', 'pptx', 'mp4', 'mov', 'm4v', 'webm'"));
    });

    test('new material is appended rather than reshuffling the course', () {
      expect(detail, contains('order: course.contents.length'));
    });

    test('material can be renamed and removed', () {
      expect(detail, contains('_renameMaterial('));
      expect(detail, contains('_deleteMaterial('));
      expect(api, contains('updateContent('));
      expect(api, contains('deleteContent('));
    });

    test('authoring actions are hidden from a learner', () {
      // Null callbacks are what hide them; the API would refuse anyway, but a
      // read-only user should not see a button that will 403.
      expect(detail, contains('onRename: _canManage'));
      expect(detail, contains('onDelete: _canManage'));
    });

    test('authoring follows e-learning access, not the user role', () {
      expect(detail, contains(".can('elearning', AccessLevel.write)"));
      expect(detail, isNot(contains('authNotifierProvider')));
      expect(detail, isNot(contains('user?.isManager')));
    });
  });

  group('questions can be written and amended from the phone', () {
    test('the course screen can add and edit', () {
      expect(detail, contains('_editQuestion(course, null)'));
      expect(detail, contains('_editQuestion(course, course.questions[i])'));
      expect(detail, contains('_deleteQuestion('));
    });

    test('the client can amend, not only add and delete', () {
      expect(api, contains('Future<int> updateQuestion('));
      expect(api, contains('addQuestion('));
      expect(api, contains('deleteQuestion('));
    });

    test('a new question is appended, not inserted at the front', () {
      expect(detail, contains('order: course.questions.length'));
    });

    test('dropping a blank option re-locates the marked answer', () {
      // Marking option 3 and leaving option 2 blank would otherwise submit an
      // index pointing at the wrong answer once the blank is dropped.
      expect(
          editor, contains('if (i == _correctIndex) correct = filled.length;'));
      expect(editor, contains('if (value.isEmpty) continue;'));
    });

    test('it refuses to save without enough options or a marked answer', () {
      expect(editor, contains('ELearningApi.minOptions'));
      expect(editor, contains('if (correct < 0) return null;'));
    });

    test('the option count stays inside what the API accepts', () {
      expect(editor, contains('ELearningApi.maxOptions'));
      expect(api, contains('static const minOptions = 2;'));
      expect(api, contains('static const maxOptions = 6;'));
    });

    test('editing a sat assessment warns before saving, not after', () {
      // A stored attempt is a record of what happened, so editing does not
      // rescore anybody — the author is told up front.
      expect(editor, contains('existingAttempts'));
      expect(editor, contains('not recalculated'));
    });
  });

  group('the keyboard does not leave a blank band', () {
    test('the course screen does not resize on top of the shell', () {
      // AppShell already resizes; this screen is pushed inside its navigator,
      // so resizing again subtracted the keyboard height twice.
      final scaffold = detail.substring(detail.indexOf('return Scaffold('));
      expect(scaffold.substring(0, 400),
          contains('resizeToAvoidBottomInset: false'));
    });

    test('every sheet with a text field clears the navigation bar too', () {
      // `viewInsets.bottom` alone is the *keyboard* inset, zero when it is
      // shut — which left the save button behind the navigation bar.
      for (final source in [editor, form]) {
        expect(source, contains('sheetBottomInset(context)'));
        // Matched against code, not prose: the comment above the padding
        // explains why `viewInsets.bottom` is *not* used, so the bare string
        // is not evidence of anything.
        expect(source, isNot(contains('MediaQuery.of(context).viewInsets')));
        expect(source, isNot(contains('MediaQuery.viewInsetsOf(context)')));
      }
    });

    test('the question editor scrolls rather than overflowing', () {
      // Six options plus the prompt does not fit above an open keyboard.
      expect(editor, contains('SingleChildScrollView'));
      expect(editor, contains('Flexible('));
    });
  });

  group('the create form carries every field web has', () {
    test('title, description, period, pass score and audience', () {
      for (final field in [
        '_title',
        '_description',
        '_period',
        '_passScore',
        '_audiences'
      ]) {
        expect(form, contains(field),
            reason: '$field is missing from the form');
      }
    });

    test('the period is derived as a valid key rather than free-typed', () {
      // The API requires `2026-08`, not "August" or "Monthly". A free-text
      // controller allowed an otherwise valid mobile course to fail with 400.
      expect(form, contains('_period.keyFor(DateTime.now())'));
      expect(form, isNot(contains('_periodLabel')));
      expect(form, isNot(contains('? _period.label :')));
    });

    test('the mobile form mirrors the API title and description limits', () {
      expect(form, contains('title.length < 2'));
      expect(form, contains('length > 2000'));
      expect(form, contains('ApiFailure.from(error).userMessage'));
    });

    test('the pass score is validated before it reaches the API', () {
      expect(form, contains('pass < 0 || pass > 100'));
    });

    test('the same sheet edits an existing course', () {
      expect(form, contains('this.initial'));
      expect(form, contains('_isEdit'));
      expect(detail, contains('NewCourseSheet(initial: course)'));
    });
  });
}
