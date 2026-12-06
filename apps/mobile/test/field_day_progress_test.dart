// Feedback for check-in and check-out.
//
// The operation waits on a GPS fix, runs integrity checks, opens the camera,
// uploads a photo and posts a session — several seconds, during which the
// button showed nothing at all. Reps read that as a dead control and tapped
// again, and each extra tap raced to open another work segment.
//
// The guard is deliberately in the state, not only in the widget: disabling a
// button stops the ordinary second tap but not one that lands in the same
// frame, and not a caller reached from another screen.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/field_day_api.dart';
import 'package:pharmarep_mobile/features/field_day/field_day_action_button.dart';
import 'package:pharmarep_mobile/features/field_day/field_day_controller.dart';
import 'package:pharmarep_mobile/features/field_day/field_day_progress.dart';

FieldDaySessionModel session({required String status}) => FieldDaySessionModel(
      id: 'fd1',
      status: status,
      startedAt: DateTime.parse('2026-08-03T03:30:00Z').toLocal(),
      stops: const [],
      segments: [
        FieldDaySegmentModel(
          id: 'seg-1',
          sequence: 1,
          status: status == 'active' ? 'active' : 'completed',
          startedAt: DateTime.parse('2026-08-03T03:30:00Z').toLocal(),
          endedAt: status == 'active' ? null : DateTime.parse('2026-08-03T07:30:00Z').toLocal(),
          distanceKm: 12,
        ),
      ],
      lastSequence: 10,
      trackingHealth: 'healthy',
      requiresReview: false,
    );

void main() {
  group('duplicate-submit guard', () {
    late ProviderContainer container;
    late FieldDayProgressNotifier progress;

    setUp(() {
      container = ProviderContainer();
      progress = container.read(fieldDayProgressProvider.notifier);
    });

    tearDown(() => container.dispose());

    test('a second check-in is refused while the first is running', () {
      expect(progress.begin(FieldDayAction.checkIn), isTrue);
      // This is the tap that used to create a second field-day segment.
      expect(progress.begin(FieldDayAction.checkIn), isFalse);
    });

    test('a check-out is refused while a check-in is running', () {
      expect(progress.begin(FieldDayAction.checkIn), isTrue);
      expect(progress.begin(FieldDayAction.checkOut), isFalse);
    });

    test('the button frees up once the operation finishes', () {
      progress.begin(FieldDayAction.checkIn);
      progress.succeed();
      expect(container.read(fieldDayProgressProvider).busy, isFalse);
      expect(progress.begin(FieldDayAction.checkOut), isTrue);
    });

    test('a failure frees the button too, so a retry is possible', () {
      progress.begin(FieldDayAction.checkIn);
      progress.fail('No GPS');
      expect(container.read(fieldDayProgressProvider).busy, isFalse);
      expect(progress.begin(FieldDayAction.checkIn), isTrue);
    });

    test('a late callback cannot resurrect a finished spinner', () {
      progress.begin(FieldDayAction.checkIn);
      progress.succeed();
      progress.to(FieldDayPhase.uploading);
      expect(container.read(fieldDayProgressProvider).phase, FieldDayPhase.success);
    });
  });

  group('progress messages', () {
    test('every working phase names what is happening', () {
      for (final phase in [
        FieldDayPhase.locating,
        FieldDayPhase.verifying,
        FieldDayPhase.capturing,
        FieldDayPhase.uploading,
        FieldDayPhase.syncing,
        FieldDayPhase.submitting,
      ]) {
        final state = FieldDayProgress(action: FieldDayAction.checkIn, phase: phase);
        expect(state.busy, isTrue, reason: '$phase');
        expect(state.message, isNotNull, reason: '$phase');
        expect(state.message, isNotEmpty, reason: '$phase');
      }
    });

    test('an idle button has no message and no progress', () {
      expect(FieldDayProgress.idle.message, isNull);
      expect(FieldDayProgress.idle.fraction, 0);
      expect(FieldDayProgress.idle.busy, isFalse);
    });

    test('check-out words the final step differently from check-in', () {
      const inbound = FieldDayProgress(action: FieldDayAction.checkIn, phase: FieldDayPhase.submitting);
      const outbound = FieldDayProgress(action: FieldDayAction.checkOut, phase: FieldDayPhase.submitting);
      expect(inbound.message, 'Updating attendance…');
      expect(outbound.message, isNot(inbound.message));
    });

    test('the bar only ever moves forward through the steps', () {
      var previous = 0.0;
      for (final phase in [
        FieldDayPhase.locating,
        FieldDayPhase.verifying,
        FieldDayPhase.capturing,
        FieldDayPhase.uploading,
        FieldDayPhase.syncing,
        FieldDayPhase.submitting,
        FieldDayPhase.success,
      ]) {
        final value = FieldDayProgress(phase: phase).fraction;
        expect(value, greaterThan(previous), reason: '$phase');
        previous = value;
      }
      expect(previous, 1);
    });

    test('only the running action reports itself as busy', () {
      const state = FieldDayProgress(action: FieldDayAction.checkIn, phase: FieldDayPhase.locating);
      expect(state.isBusyWith(FieldDayAction.checkIn), isTrue);
      // Both buttons can be mounted during a state change; only one may spin.
      expect(state.isBusyWith(FieldDayAction.checkOut), isFalse);
    });
  });

  group('action button', () {
    Widget host(FieldDaySessionModel? value, {List<Override> overrides = const []}) => ProviderScope(
          overrides: [
            fieldDayControllerProvider.overrideWith(() => _StubController(value)),
            fieldDayConfigProvider.overrideWith((ref) async => const FieldDayConfig()),
            ...overrides,
          ],
          child: MaterialApp(
            home: Scaffold(body: FieldDayActionButton(session: value)),
          ),
        );

    testWidgets('offers Start day when nothing has begun', (tester) async {
      await tester.pumpWidget(host(null));
      await tester.pumpAndSettle();
      expect(find.text('Start day'), findsOneWidget);
    });

    testWidgets('offers Check out while a session is open', (tester) async {
      await tester.pumpWidget(host(session(status: 'active')));
      await tester.pumpAndSettle();
      expect(find.text('Check out'), findsOneWidget);
    });

    testWidgets('offers Check in again after a check-out', (tester) async {
      await tester.pumpWidget(host(session(status: 'paused')));
      await tester.pumpAndSettle();
      expect(find.text('Check in again'), findsOneWidget);
    });

    testWidgets('replaces the label with the step and disables itself while working',
        (tester) async {
      await tester.pumpWidget(host(null));
      await tester.pumpAndSettle();

      final container = ProviderScope.containerOf(
        tester.element(find.byType(FieldDayActionButton)),
      );
      container.read(fieldDayProgressProvider.notifier).begin(FieldDayAction.checkIn);
      await tester.pump();

      // The wait is named rather than silent.
      expect(find.text('Capturing GPS…'), findsOneWidget);
      expect(find.text('Start day'), findsNothing);
      // And the control visibly stops accepting input — this is what stopped
      // reps tapping a second time.
      final button = tester.widget<FilledButton>(find.byType(FilledButton));
      expect(button.onPressed, isNull);
      // Plus a spinner and the step bar.
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(find.byType(LinearProgressIndicator), findsOneWidget);
    });

    testWidgets('advances the message as the operation moves on', (tester) async {
      await tester.pumpWidget(host(null));
      await tester.pumpAndSettle();
      final container = ProviderScope.containerOf(
        tester.element(find.byType(FieldDayActionButton)),
      );
      final progress = container.read(fieldDayProgressProvider.notifier);

      progress.begin(FieldDayAction.checkIn);
      await tester.pump();
      expect(find.text('Capturing GPS…'), findsOneWidget);

      progress.to(FieldDayPhase.verifying);
      await tester.pump();
      expect(find.text('Verifying location…'), findsOneWidget);

      progress.to(FieldDayPhase.submitting);
      await tester.pump();
      expect(find.text('Updating attendance…'), findsOneWidget);
    });

    testWidgets('a check-out in flight also disables the check-out button', (tester) async {
      await tester.pumpWidget(host(session(status: 'active')));
      await tester.pumpAndSettle();
      final container = ProviderScope.containerOf(
        tester.element(find.byType(FieldDayActionButton)),
      );
      container.read(fieldDayProgressProvider.notifier).begin(FieldDayAction.checkOut);
      await tester.pump();

      expect(find.text('Capturing GPS…'), findsOneWidget);
      final button = tester.widget<OutlinedButton>(find.byType(OutlinedButton));
      expect(button.onPressed, isNull);
    });

    testWidgets('a closed day offers nothing to press', (tester) async {
      await tester.pumpWidget(host(session(status: 'auto_closed')));
      await tester.pumpAndSettle();
      expect(find.byType(FilledButton), findsNothing);
      expect(find.byType(OutlinedButton), findsNothing);
    });
  });
}

class _StubController extends FieldDayController {
  _StubController(this._value);
  final FieldDaySessionModel? _value;

  @override
  Future<FieldDaySessionModel?> build() async => _value;
}
