// The update check itself — when it runs, what it asks, and what it does with
// the answer.
//
// The failure modes here all take the app away from a rep who has done nothing
// wrong: a network blip reading as "unsupported build", a check that throws
// during startup, or a prompt on a device Play cannot actually update. Each is
// pinned below.
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:in_app_update/in_app_update.dart';
import 'package:pharmarep_mobile/core/update/app_release_api.dart';
import 'package:pharmarep_mobile/core/update/release_policy.dart';
import 'package:pharmarep_mobile/core/update/update_service.dart';

import 'support/update_fakes.dart';

void main() {
  ProviderContainer harness({
    required FakePlayClient play,
    required FakeReleaseApi api,
    int versionCode = 3,
  }) {
    final container = ProviderContainer(overrides: [
      // Pretend we are on Android so the flows run; the Play client is fake.
      updateSupportedProvider.overrideWithValue(true),
      playUpdateClientProvider.overrideWithValue(play),
      appReleaseApiProvider.overrideWithValue(api),
      buildIdentityProvider.overrideWith(
        (ref) async => BuildIdentity(version: '1.0.0', versionCode: versionCode),
      ),
    ]);
    addTearDown(container.dispose);
    return container;
  }

  group('what the check asks for', () {
    test('Play is asked even when the policy expects nothing', () async {
      // This used to assert the opposite — that a "current" build asks Play
      // nothing — on the reasoning that the server already said the build was
      // fine. That inverted the authority: **Play** is what knows whether a
      // newer build exists; the release policy only knows whether upgrading is
      // compulsory. With no `AppRelease` row configured, which is the state
      // every tenant starts in, the policy returns `none` and Play was never
      // consulted, so an ordinary Play Store update was never offered at all.
      final play = FakePlayClient(availability: UpdateAvailability.updateAvailable);
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 1, latestVersionCode: 3),
      );
      final container = harness(play: play, api: api, versionCode: 3);

      await container.read(updateControllerProvider.notifier).check();

      expect(play.checks, 1, reason: 'Play was never asked');
      // Play has one, so it is offered — as an optional prompt, not a block.
      expect(container.read(updateControllerProvider).action, UpdateAction.optional);
      expect(container.read(updateControllerProvider).showsOptionalPrompt, isTrue);
    });

    test('and stays silent when Play has nothing either', () async {
      // The guard against the opposite overcorrection: asking Play always must
      // not mean prompting always.
      final play = FakePlayClient(availability: UpdateAvailability.updateNotAvailable);
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 1, latestVersionCode: 3),
      );
      final container = harness(play: play, api: api, versionCode: 3);

      await container.read(updateControllerProvider.notifier).check();
      final state = container.read(updateControllerProvider);

      expect(play.checks, 1);
      expect(state.action, UpdateAction.none);
      expect(state.showsOptionalPrompt, isFalse);
    });

    test('an unconfigured policy still surfaces a Play update', () async {
      // The exact reported case: nothing set up server-side, a newer build on
      // the Play track, and the app said nothing.
      final play = FakePlayClient(availability: UpdateAvailability.updateAvailable);
      final container = harness(
        play: play,
        api: FakeReleaseApi(remote: ReleasePolicy.permissive),
        versionCode: 3,
      );

      await container.read(updateControllerProvider.notifier).check();

      expect(container.read(updateControllerProvider).action, UpdateAction.optional);
    });

    test('a mandatory policy still blocks, and is not downgraded by Play', () async {
      // The policy decides the treatment; Play only decides whether there is
      // anything to treat. A build below the minimum must stay blocking.
      final play = FakePlayClient(availability: UpdateAvailability.updateAvailable);
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 9, latestVersionCode: 10),
      );
      final container = harness(play: play, api: api, versionCode: 3);

      await container.read(updateControllerProvider.notifier).check();
      final state = container.read(updateControllerProvider);

      expect(state.action, UpdateAction.mandatory);
      expect(state.blocks, isTrue);
    });

    test('an optional verdict asks Play, and prompts when Play agrees', () async {
      final play = FakePlayClient(availability: UpdateAvailability.updateAvailable);
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 1, latestVersionCode: 10),
      );
      final container = harness(play: play, api: api);

      await container.read(updateControllerProvider.notifier).check();
      final state = container.read(updateControllerProvider);

      expect(state.action, UpdateAction.optional);
      expect(play.checks, 1);
      expect(state.showsOptionalPrompt, isTrue);
    });

    test('Play disagreeing keeps the prompt away', () async {
      // The staged-rollout case: the server has published a build this device
      // is not eligible for yet. Prompting would send the rep to a Play flow
      // that immediately fails.
      final play = FakePlayClient(availability: UpdateAvailability.updateNotAvailable);
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 1, latestVersionCode: 10),
      );
      final container = harness(play: play, api: api);

      await container.read(updateControllerProvider.notifier).check();

      expect(container.read(updateControllerProvider).showsOptionalPrompt, isFalse);
    });

    test('a Play check that throws is not an error state', () async {
      // Development builds, emulators and sideloads throw here every time.
      final play = FakePlayClient(checkThrows: true);
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 1, latestVersionCode: 10),
      );
      final container = harness(play: play, api: api);

      await container.read(updateControllerProvider.notifier).check();
      final state = container.read(updateControllerProvider);

      expect(state.action, UpdateAction.optional);
      expect(state.playHasUpdate, isFalse);
      expect(state.lastError, isNull);
    });
  });

  group('mandatory updates', () {
    test('start the blocking flow without being asked', () async {
      final play = FakePlayClient(availability: UpdateAvailability.updateAvailable);
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 9, latestVersionCode: 10),
      );
      final container = harness(play: play, api: api, versionCode: 3);

      await container.read(updateControllerProvider.notifier).check();
      // The immediate flow is fired without awaiting, so let it land.
      await Future<void>.delayed(Duration.zero);

      expect(container.read(updateControllerProvider).blocks, isTrue);
      expect(play.immediateCalls, 1);
    });

    test('still block when Play cannot deliver the update', () async {
      // A sideloaded build below the minimum must not simply carry on: the
      // screen stays up and tells the rep to update by hand.
      final play = FakePlayClient(checkThrows: true);
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 9, latestVersionCode: 10),
      );
      final container = harness(play: play, api: api, versionCode: 3);

      await container.read(updateControllerProvider.notifier).check();

      expect(container.read(updateControllerProvider).blocks, isTrue);
      expect(play.immediateCalls, 0);
    });
  });

  group('offline behaviour', () {
    test('falls back to the last policy, not to permissive', () async {
      // Otherwise a rep already told their build is unsupported gets back in
      // by turning wifi off.
      final api = FakeReleaseApi(
        fetchThrows: true,
        cached: const ReleasePolicy(minimumVersionCode: 9, latestVersionCode: 10),
      );
      final container = harness(play: FakePlayClient(), api: api, versionCode: 3);

      await container.read(updateControllerProvider.notifier).check();

      expect(container.read(updateControllerProvider).action, UpdateAction.mandatory);
    });

    test('offline with nothing cached blocks nobody', () async {
      // A first launch with no signal must not be an outage.
      final api = FakeReleaseApi(fetchThrows: true);
      final container = harness(play: FakePlayClient(), api: api);

      await container.read(updateControllerProvider.notifier).check();

      expect(container.read(updateControllerProvider).action, UpdateAction.none);
      expect(container.read(updateControllerProvider).blocks, isFalse);
    });

    test('a successful fetch is cached for the next offline launch', () async {
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 1, latestVersionCode: 10),
      );
      final container = harness(play: FakePlayClient(), api: api);

      await container.read(updateControllerProvider.notifier).check();
      await Future<void>.delayed(Duration.zero);

      expect(api.written, isNotNull);
    });

    test('the cached verdict is re-derived for the build now installed', () async {
      // The cache holds a policy, not a verdict: an app updated since it was
      // written must stop being told it is out of date.
      final api = FakeReleaseApi(
        fetchThrows: true,
        cached: const ReleasePolicy(
          action: UpdateAction.mandatory,
          minimumVersionCode: 5,
          latestVersionCode: 10,
        ),
      );
      final container = harness(play: FakePlayClient(), api: api, versionCode: 12);

      await container.read(updateControllerProvider.notifier).check();

      expect(container.read(updateControllerProvider).action, UpdateAction.none);
    });
  });

  group('cost control', () {
    test('repeated resumes do not re-check', () async {
      // Resume fires on every foreground — task switching, the camera coming
      // back, a permission dialog closing.
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 1, latestVersionCode: 10),
      );
      final container = harness(play: FakePlayClient(), api: api);
      final controller = container.read(updateControllerProvider.notifier);

      await controller.check();
      await controller.check();
      await controller.check();

      expect(api.fetches, 1);
    });

    test('an explicit retry ignores the throttle', () async {
      // Sign-in verification, and the "Try again" on the maintenance screen.
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 1, latestVersionCode: 10),
      );
      final container = harness(play: FakePlayClient(), api: api);
      final controller = container.read(updateControllerProvider.notifier);

      await controller.check();
      await controller.retry();

      expect(api.fetches, 2);
    });
  });

  group('never breaks the app', () {
    test('maintenance blocks regardless of how new the build is', () async {
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(
          maintenanceMode: true,
          minimumVersionCode: 1,
          latestVersionCode: 2,
        ),
      );
      final container = harness(play: FakePlayClient(), api: api, versionCode: 99);

      await container.read(updateControllerProvider.notifier).check();

      expect(container.read(updateControllerProvider).action, UpdateAction.maintenance);
      expect(container.read(updateControllerProvider).blocks, isTrue);
    });

    test('a check that fails outright leaves the app running', () async {
      // The guarantee that matters most: update checking is never why the app
      // fails to start.
      final container = ProviderContainer(overrides: [
        updateSupportedProvider.overrideWithValue(true),
        playUpdateClientProvider.overrideWithValue(FakePlayClient()),
        appReleaseApiProvider.overrideWithValue(FakeReleaseApi()),
        buildIdentityProvider.overrideWith((ref) async => throw Exception('no package info')),
      ]);
      addTearDown(container.dispose);

      await expectLater(container.read(updateControllerProvider.notifier).check(), completes);
      expect(container.read(updateControllerProvider).blocks, isFalse);
      expect(container.read(updateControllerProvider).checking, isFalse);
    });

    test('does nothing on a platform without Play in-app updates', () async {
      // iOS and web: no Play Core, so not even the policy is fetched.
      final api = FakeReleaseApi(
        remote: const ReleasePolicy(minimumVersionCode: 9, latestVersionCode: 10),
      );
      final container = ProviderContainer(overrides: [
        updateSupportedProvider.overrideWithValue(false),
        appReleaseApiProvider.overrideWithValue(api),
        buildIdentityProvider.overrideWith(
          (ref) async => const BuildIdentity(version: '1.0.0', versionCode: 3),
        ),
      ]);
      addTearDown(container.dispose);

      await container.read(updateControllerProvider.notifier).check();

      expect(api.fetches, 0);
      expect(container.read(updateControllerProvider).blocks, isFalse);
    });
  });
}
