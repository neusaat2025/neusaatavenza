// What the user is told when a request fails.
//
// Two defects, both of which made real server explanations invisible:
//
//   1. `_message` only accepted a String, but Zod rejections arrive as
//      `{error: {formErrors, fieldErrors}}` — an object. Every validation
//      failure therefore fell through to Dio's own text and surfaced as
//      "Request failed", naming no field.
//   2. `userMessage` mapped *every* 409 to "This record changed elsewhere",
//      discarding the specific business rule the API had just explained —
//      "Reassign child units and members first", "Only draft/revising plans
//      can be submitted". A genuine dependency rule became a generic
//      concurrency message about something that had not happened.
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/api_failure.dart';

void main() {
  ApiFailure failureFrom(int status, dynamic body) => ApiFailure.from(
        DioException(
          requestOptions: RequestOptions(path: '/x'),
          response: Response<dynamic>(
            requestOptions: RequestOptions(path: '/x'),
            statusCode: status,
            data: body,
          ),
          type: DioExceptionType.badResponse,
        ),
      );

  group('server business rules survive to the user', () {
    test('a 409 shows the rule the API explained, not a concurrency guess', () {
      // DELETE /org/:id sends exactly this when a unit still has children.
      final failure = failureFrom(409, {
        'error': 'not_empty',
        'message': 'Reassign child units and members first.',
      });
      expect(failure.userMessage, 'Reassign child units and members first.');
      expect(failure.userMessage, isNot(contains('changed elsewhere')));
    });

    test('a 409 with no explanation still gets the generic line', () {
      expect(failureFrom(409, null).userMessage, contains('changed elsewhere'));
    });

    test('the tour-plan lock rule reaches the user verbatim', () {
      final failure = failureFrom(409, {
        'error': 'locked',
        'message': 'Plan is submitted/approved and cannot be edited.',
      });
      expect(failure.userMessage, contains('cannot be edited'));
    });
  });

  group('Zod validation detail', () {
    test('names the offending field instead of "Request failed"', () {
      final failure = failureFrom(400, {
        'error': {
          'formErrors': <String>[],
          'fieldErrors': {
            'email': ['Invalid email address'],
          },
        },
      });
      expect(failure.userMessage, 'Email: Invalid email address');
    });

    test('humanises camelCase field names', () {
      final failure = failureFrom(400, {
        'error': {
          'fieldErrors': {
            'contactName': ['Required'],
          },
        },
      });
      expect(failure.userMessage, 'Contact name: Required');
    });

    test('reports at most two fields, so the message stays actionable', () {
      final failure = failureFrom(400, {
        'error': {
          'fieldErrors': {
            'a': ['Required'],
            'b': ['Required'],
            'c': ['Required'],
            'd': ['Required'],
          },
        },
      });
      expect(failure.userMessage.split('. '), hasLength(2));
    });

    test('falls back to formErrors when no field is named', () {
      final failure = failureFrom(400, {
        'error': {
          'formErrors': ['End date must be after start date'],
          'fieldErrors': <String, dynamic>{},
        },
      });
      expect(failure.userMessage, 'End date must be after start date');
    });

    test('an empty flatten does not produce a blank message', () {
      final failure = failureFrom(400, {
        'error': {'formErrors': <String>[], 'fieldErrors': <String, dynamic>{}},
      });
      expect(failure.userMessage.trim(), isNotEmpty);
    });

    test('a plain string error is still used directly', () {
      expect(failureFrom(400, {'error': 'Batch number already exists'}).userMessage,
          'Batch number already exists');
    });
  });

  group('provenance', () {
    test('a server-authored message is marked as such', () {
      expect(failureFrom(409, {'message': 'Reassign first.'}).serverExplained, isTrue);
    });

    test('a Dio-authored message is not', () {
      // Without this distinction there is no way to tell a real explanation
      // from a fallback, and the 409 branch cannot decide which to show.
      expect(failureFrom(409, null).serverExplained, isFalse);
    });

    test('a hand-constructed failure defaults to not-explained', () {
      const failure = ApiFailure(ApiFailureKind.conflict, 'x');
      expect(failure.serverExplained, isFalse);
      expect(failure.userMessage, contains('changed elsewhere'));
    });
  });
}
