// In-app updates.
//
// The risky parts are not the happy paths — they are the ways this feature can
// take the app away from a rep who has done nothing wrong: a network blip
// reading as "unsupported build", a sideloaded or development build being told
// to update through a Play flow that cannot run, or a mandatory prompt that can
// be dismissed. Each of those is pinned below.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:in_app_update/in_app_update.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/core/update/app_release_api.dart';
import 'package:pharmarep_mobile/core/update/release_policy.dart';
import 'package:pharmarep_mobile/core/update/update_service.dart';
import 'package:pharmarep_mobile/shared/widgets/update_gate.dart';

import 'support/update_fakes.dart';

void main() {
  group('decideAction — the one rule both platforms share', () {
    UpdateAction decide(int? code, {int? min = 5, int? latest = 10, bool maintenance = false}) =>
        decideAction(
          versionCode: code,
          minimumVersionCode: min,
          latestVersionCode: latest,
          maintenanceMode: maintenance,
        );

    test('a current build carries on', () {
      expect(decide(10), UpdateAction.none);
      expect(decide(11), UpdateAction.none);
    });

    test('between minimum and latest is an offer, not an order', () {
      expect(decide(5), UpdateAction.optional);
      expect(decide(9), UpdateAction.optional);
    });

    test('below the minimum is mandatory', () {
      expect(decide(4), UpdateAction.mandatory);
    });

    test('maintenance outranks any version verdict', () {
      expect(decide(99, maintenance: true), UpdateAction.maintenance);
      expect(decide(1, maintenance: true), UpdateAction.maintenance);
    });

    test('an unconfigured policy blocks nobody', () {
      expect(decide(1, min: null, latest: null), UpdateAction.none);
    });

    test('an unknown build version blocks nobody', () {
      // `package_info` failing must not read as "ancient build".
      expect(decide(null), UpdateAction.none);
    });

    test('only mandatory and maintenance take the app away', () {
      expect(UpdateAction.none.blocksApp, isFalse);
      expect(UpdateAction.optional.blocksApp, isFalse);
      expect(UpdateAction.mandatory.blocksApp, isTrue);
      expect(UpdateAction.maintenance.blocksApp, isTrue);
    });
  });

  group('ReleasePolicy', () {
    test('re-derives the action for the build actually running', () {
      // A cached policy carries the verdict for whichever build was installed
      // when it was stored; an app updated since must not keep being nagged.
      const policy = ReleasePolicy(
        action: UpdateAction.mandatory,
        minimumVersionCode: 5,
        latestVersionCode: 10,
      );
      expect(policy.actionFor(3), UpdateAction.mandatory);
      expect(policy.actionFor(12), UpdateAction.none);
    });

    test('round-trips through JSON, which is how it is cached', () {
      const original = ReleasePolicy(
        action: UpdateAction.optional,
        latestVersion: '1.2.0',
        latestVersionCode: 10,
        minimumVersion: '1.1.0',
        minimumVersionCode: 5,
        updateMessage: 'Fixes DCR submission.',
        releaseNotes: '• Faster sync',
      );
      final restored = ReleasePolicy.fromJson(original.toJson());
      expect(restored.action, UpdateAction.optional);
      expect(restored.latestVersionCode, 10);
      expect(restored.updateMessage, 'Fixes DCR submission.');
    });

    test('an unrecognised action from a newer server reads as "do nothing"', () {
      final policy = ReleasePolicy.fromJson({'action': 'something_new'});
      expect(policy.action, UpdateAction.none);
    });

    test('the fallback policy blocks nobody', () {
      expect(ReleasePolicy.permissive.action, UpdateAction.none);
      expect(ReleasePolicy.permissive.isEmpty, isTrue);
    });
  });

  group('UpdateState — what the UI is allowed to show', () {
    UpdateState state({
      UpdateAction action = UpdateAction.optional,
      bool playHasUpdate = true,
      bool dismissed = false,
      FlexibleStage stage = FlexibleStage.idle,
    }) =>
        UpdateState(
          action: action,
          playHasUpdate: playHasUpdate,
          dismissed: dismissed,
          stage: stage,
        );

    test('prompts for an optional update Play can actually deliver', () {
      expect(state().showsOptionalPrompt, isTrue);
    });

    test('stays silent when Play has nothing to offer', () {
      // Telling a rep to update when the Play flow will fail — sideload, no
      // Play Services, staged rollout they are not in — is worse than nothing.
      expect(state(playHasUpdate: false).showsOptionalPrompt, isFalse);
    });

    test('stays silent once dismissed', () {
      expect(state(dismissed: true).showsOptionalPrompt, isFalse);
    });

    test('stops prompting once the download has started', () {
      expect(state(stage: FlexibleStage.downloading).showsOptionalPrompt, isFalse);
    });

    test('asks for a restart only once the download finished', () {
      expect(state(stage: FlexibleStage.downloaded).awaitingRestart, isTrue);
      expect(state(stage: FlexibleStage.downloading).awaitingRestart, isFalse);
    });

    test('never offers the optional prompt for a mandatory action', () {
      expect(state(action: UpdateAction.mandatory).showsOptionalPrompt, isFalse);
      expect(state(action: UpdateAction.mandatory).blocks, isTrue);
    });
  });

  group('dismissing', () {
    ProviderContainer containerWith(UpdateAction action) {
      final container = ProviderContainer();
      addTearDown(container.dispose);
      final notifier = container.read(updateControllerProvider.notifier);
      // Drive the state directly: `check()` is a no-op off Android, and the
      // rule being tested is about `dismiss`, not about how state got there.
      notifier.state = UpdateState(action: action, playHasUpdate: true);
      return container;
    }

    test('a rep can put an optional update off', () {
      final container = containerWith(UpdateAction.optional);
      container.read(updateControllerProvider.notifier).dismiss();
      expect(container.read(updateControllerProvider).dismissed, isTrue);
    });

    test('a mandatory update cannot be dismissed', () {
      // The only guarantee that matters for a forced release.
      final container = containerWith(UpdateAction.mandatory);
      container.read(updateControllerProvider.notifier).dismiss();
      expect(container.read(updateControllerProvider).dismissed, isFalse);
      expect(container.read(updateControllerProvider).blocks, isTrue);
    });

    test('maintenance cannot be dismissed either', () {
      final container = containerWith(UpdateAction.maintenance);
      container.read(updateControllerProvider.notifier).dismiss();
      expect(container.read(updateControllerProvider).blocks, isTrue);
    });
  });

  group('Play flows never throw at the caller', () {
    ProviderContainer containerWith(FakePlayClient play) {
      final container = ProviderContainer(
        overrides: [playUpdateClientProvider.overrideWithValue(play)],
      );
      addTearDown(container.dispose);
      return container;
    }

    test('an immediate update that Play refuses reports, rather than crashing', () async {
      final play = FakePlayClient(immediateResult: AppUpdateResult.inAppUpdateFailed);
      final container = containerWith(play);
      await container.read(updateControllerProvider.notifier).startImmediate();
      expect(play.immediateCalls, 1);
      expect(container.read(updateControllerProvider).lastError, isNotNull);
    });

    test('a Play call that throws — the off-Play case — is not an error to show', () async {
      // Development builds, emulators and sideloads throw on every Play call.
      final play = FakePlayClient(startThrows: true);
      final container = containerWith(play);
      await expectLater(
        container.read(updateControllerProvider.notifier).startFlexible(),
        completes,
      );
      expect(container.read(updateControllerProvider).stage, FlexibleStage.failed);
    });

    test('a denied flexible update is treated as "later", not as a failure', () async {
      final play = FakePlayClient(flexibleResult: AppUpdateResult.userDeniedUpdate);
      final container = containerWith(play);
      await container.read(updateControllerProvider.notifier).startFlexible();
      final state = container.read(updateControllerProvider);
      expect(state.stage, FlexibleStage.idle);
      expect(state.dismissed, isTrue);
      expect(state.lastError, isNull);
    });

    test('a successful flexible download ends waiting for a restart', () async {
      final play = FakePlayClient();
      final container = containerWith(play);
      await container.read(updateControllerProvider.notifier).startFlexible();
      expect(container.read(updateControllerProvider).awaitingRestart, isTrue);
    });

    test('completing an install that fails leaves a message, not an exception', () async {
      final play = FakePlayClient(startThrows: true);
      final container = containerWith(play);
      await expectLater(
        container.read(updateControllerProvider.notifier).completeFlexible(),
        completes,
      );
    });
  });

  group('UpdateGate', () {
    Widget host(UpdateState state, {Widget? child}) {
      final container = ProviderContainer();
      addTearDown(container.dispose);
      container.read(updateControllerProvider.notifier).state = state;
      return UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: AppTheme.light(),
          home: UpdateGate(child: child ?? const Scaffold(body: Text('the app'))),
        ),
      );
    }

    testWidgets('shows the app when there is nothing to do', (tester) async {
      await tester.pumpWidget(host(const UpdateState()));
      await tester.pump();
      expect(find.text('the app'), findsOneWidget);
      expect(find.text('Update required'), findsNothing);
    });

    testWidgets('replaces the app entirely for a mandatory update', (tester) async {
      await tester.pumpWidget(host(const UpdateState(
        action: UpdateAction.mandatory,
        playHasUpdate: true,
        policy: ReleasePolicy(latestVersion: '1.3.0', minimumVersion: '1.2.0'),
        build: BuildIdentity(version: '1.0.0', versionCode: 3),
      )));
      await tester.pump();

      expect(find.text('Update required'), findsOneWidget);
      // Not merely covered — the app must not keep running underneath.
      expect(find.text('the app'), findsNothing);
      expect(find.text('Update now'), findsOneWidget);
      // No escape hatch, which is the whole point of a forced release.
      expect(find.text('Later'), findsNothing);
    });

    testWidgets('explains why, and shows what the rep is moving between', (tester) async {
      await tester.pumpWidget(host(const UpdateState(
        action: UpdateAction.mandatory,
        policy: ReleasePolicy(
          latestVersion: '1.3.0',
          updateMessage: 'The visit API changed and this build can no longer submit.',
        ),
        build: BuildIdentity(version: '1.0.0', versionCode: 3),
      )));
      await tester.pump();

      expect(find.text('The visit API changed and this build can no longer submit.'), findsOneWidget);
      expect(find.text('1.0.0'), findsOneWidget);
      expect(find.text('1.3.0'), findsOneWidget);
    });

    testWidgets('shows a maintenance notice rather than an update button', (tester) async {
      await tester.pumpWidget(host(const UpdateState(
        action: UpdateAction.maintenance,
        policy: ReleasePolicy(
          maintenanceMode: true,
          maintenanceMessage: 'Back at 6pm IST.',
        ),
      )));
      await tester.pump();

      expect(find.text('Down for maintenance'), findsOneWidget);
      expect(find.text('Back at 6pm IST.'), findsOneWidget);
      // Updating cannot fix a backend that is deliberately down.
      expect(find.text('Update now'), findsNothing);
      expect(find.text('Try again'), findsOneWidget);
    });

    testWidgets('keeps the app usable behind an optional prompt', (tester) async {
      await tester.pumpWidget(host(const UpdateState(
        action: UpdateAction.optional,
        playHasUpdate: true,
        policy: ReleasePolicy(latestVersion: '1.3.0', releaseNotes: '• Faster sync'),
        build: BuildIdentity(version: '1.2.0', versionCode: 8),
      )));
      await tester.pump();

      expect(find.text('Update available'), findsOneWidget);
      expect(find.text('Later'), findsOneWidget);
      expect(find.text('• Faster sync'), findsOneWidget);
      // Still there underneath — a flexible update does not stop work.
      expect(find.text('the app'), findsOneWidget);
    });

    testWidgets('tapping Later puts it away', (tester) async {
      await tester.pumpWidget(host(const UpdateState(
        action: UpdateAction.optional,
        playHasUpdate: true,
      )));
      await tester.pump();
      await tester.tap(find.text('Later'));
      await tester.pump();
      expect(find.text('Update available'), findsNothing);
      expect(find.text('the app'), findsOneWidget);
    });

    testWidgets('offers a restart once the background download finishes', (tester) async {
      await tester.pumpWidget(host(const UpdateState(
        action: UpdateAction.optional,
        playHasUpdate: true,
        stage: FlexibleStage.downloaded,
      )));
      await tester.pump();

      expect(find.text('Update ready'), findsOneWidget);
      expect(find.text('Restart'), findsOneWidget);
      // The prompt is gone; only the restart banner remains.
      expect(find.text('Update available'), findsNothing);
      expect(find.text('the app'), findsOneWidget);
    });

    testWidgets('says nothing at all when Play has no update to give', (tester) async {
      await tester.pumpWidget(host(const UpdateState(
        action: UpdateAction.optional,
        playHasUpdate: false,
      )));
      await tester.pump();
      expect(find.text('Update available'), findsNothing);
      expect(find.text('the app'), findsOneWidget);
    });
  });
}
