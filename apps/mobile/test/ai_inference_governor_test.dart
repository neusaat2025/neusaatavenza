// Whether the phone should run the model right now.
//
// The failure this prevents is not a crash and would never show up in a bug
// report as one. It is the app that visibly cooks the handset or drains the
// battery across a ten-hour field day, and gets uninstalled for it — by a rep
// who needs that phone for navigation and calls far more than for prose.
//
// The assertions that matter most are the ones about *not* refusing: an unknown
// battery must not read as an empty one, and a warm phone must get a shorter
// answer rather than none. A governor that is too eager is a broken feature,
// and reads as one.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/agent_models.dart';
import 'package:pharmarep_mobile/features/ai/inference_governor.dart';
import 'package:pharmarep_mobile/features/ai/model_manager/device_profiler.dart';

DeviceProfile phone({int thermal = 0, int battery = 80}) => DeviceProfile(
      totalRamGb: 6,
      availableRamGb: 3,
      cpuCores: 8,
      freeStorageGb: 12,
      batteryPercent: battery,
      thermalStatus: thermal,
    );

void main() {
  group('a healthy phone', () {
    test('runs normally', () {
      expect(governInference(phone()).allowance, InferenceAllowance.full);
    });

    test('is given no reason to show, because nothing was refused', () {
      expect(governInference(phone()).reason, isNull);
    });

    test('keeps its full budget', () {
      expect(governedBudget(256, InferenceAllowance.full), 256);
    });
  });

  group('a warm phone', () {
    test('gets a shorter answer rather than no answer', () {
      // The cliff this avoids: one threshold that flips the feature from
      // working to unavailable makes it feel broken on exactly the afternoons
      // it is most needed.
      expect(
        governInference(phone(thermal: kThermalModerate)).allowance,
        InferenceAllowance.reduced,
      );
    });

    test('still answers at severe, one step below critical', () {
      expect(
        governInference(phone(thermal: kThermalCritical - 1)).allowance,
        InferenceAllowance.reduced,
      );
    });

    test('keeps the greeting-versus-analysis distinction when throttled', () {
      // Both come down, and the analytical budget stays the larger one. A flat
      // floor would give "hi" and a coverage question the same allowance.
      final greeting = governedBudget(48, InferenceAllowance.reduced);
      final analysis = governedBudget(256, InferenceAllowance.reduced);

      expect(analysis, greaterThan(greeting));
      expect(analysis, lessThan(256));
    });

    test('never shrinks a budget below a usable sentence', () {
      expect(governedBudget(48, InferenceAllowance.reduced), greaterThanOrEqualTo(32));
    });

    test('does not inflate a budget that was already tiny', () {
      // The floor clamps upward, so a caller asking for 16 must not get 32.
      expect(governedBudget(16, InferenceAllowance.reduced), lessThanOrEqualTo(16));
    });
  });

  group('a hot phone', () {
    test('does not run the model', () {
      expect(
        governInference(phone(thermal: kThermalCritical)).allowance,
        InferenceAllowance.blocked,
      );
    });

    test('says what still works and that this passes', () {
      // A bare "unavailable" reads as a broken feature and gets reported as one.
      final reason = governInference(phone(thermal: kThermalCritical)).reason;

      expect(reason, isNotNull);
      expect(reason, contains('cools down'));
      expect(reason, contains('visits'));
    });

    test('is blocked even on a full battery', () {
      // Heat and charge are independent problems, and a full battery is not
      // permission to make a throttling phone hotter.
      expect(
        governInference(phone(thermal: kThermalCritical, battery: 100)).allowance,
        InferenceAllowance.blocked,
      );
    });

    test('generates nothing if a caller ignores the verdict', () {
      expect(governedBudget(256, InferenceAllowance.blocked), 0);
    });
  });

  group('battery', () {
    test('is not precious about a charge the rep has not noticed', () {
      // One turn costs a fraction of a percent. Refusing at a comfortable
      // charge would be the app inventing a problem.
      expect(governInference(phone(battery: 40)).allowance, InferenceAllowance.full);
    });

    test('shortens the turn when it is getting low', () {
      expect(
        governInference(phone(battery: kBatteryLowPercent)).allowance,
        InferenceAllowance.reduced,
      );
    });

    test('stops generating when the rep needs the phone more', () {
      expect(
        governInference(phone(battery: kBatteryCriticalPercent)).allowance,
        InferenceAllowance.blocked,
      );
    });

    test('names the actual level, so the message is checkable', () {
      expect(governInference(phone(battery: 3)).reason, contains('3%'));
    });

    test('an unknown battery is not an empty one', () {
      // The platform channel reports -1 when it cannot read the level, and
      // every non-Android build takes the fallback profile. Treating that as
      // empty would block the model everywhere the channel failed — the most
      // likely way this whole file causes an outage.
      expect(governInference(phone(battery: -1)).allowance, InferenceAllowance.full);
    });

    test('an unknown battery on a warm phone is still governed by heat', () {
      expect(
        governInference(phone(battery: -1, thermal: kThermalModerate)).allowance,
        InferenceAllowance.reduced,
      );
    });
  });

  group('thresholds', () {
    test('are ordered so a level cannot be both low and critical', () {
      expect(kBatteryCriticalPercent, lessThan(kBatteryLowPercent));
      expect(kThermalModerate, lessThan(kThermalCritical));
    });

    test('match the Android thermal constants they are named for', () {
      // PowerManager.THERMAL_STATUS_MODERATE = 2, _CRITICAL = 4. Drifting from
      // these silently changes when the app throttles on every device.
      expect(kThermalModerate, 2);
      expect(kThermalCritical, 4);
    });

    test('agree with the profile helper about what counts as limited', () {
      // `DeviceProfile.thermallyLimited` predates this file. If the two ever
      // disagree, the UI and the governor tell the rep different stories.
      expect(phone(thermal: kThermalCritical).thermallyLimited, isTrue);
      expect(phone(thermal: kThermalCritical - 1).thermallyLimited, isFalse);
    });
  });

  group('what the rep is actually shown', () {
    test('a refusal reaches the screen as its sentence, not as a crash', () {
      // Every refusal in `ask` is a StateError whose message is written for a
      // rep. `toString()` prefixes all of them with "Bad state: ", so careful
      // copy arrived looking like a stack trace.
      expect(
        agentErrorText(StateError('This phone is too hot to run the AI right now.')),
        'This phone is too hot to run the AI right now.',
      );
      expect(agentErrorText(StateError('x')), isNot(contains('Bad state')));
    });

    test('a genuine fault does not leak a type name into the UI', () {
      final shown = agentErrorText(const FormatException('unexpected token </'));

      expect(shown, isNot(contains('FormatException')));
      expect(shown, contains('try again'));
    });
  });

  group('the agent consults the governor', () {
    // Source-level for the wiring only: `ask()` needs a loaded GGUF, and the
    // decisions themselves are exercised above against real profiles.
    final agent = File('lib/features/agent/local_role_agent.dart').readAsStringSync();

    test('before paying to load a model it may then decline to use', () {
      final verdictAt = agent.indexOf('governInference(await DeviceProfiler.profile())');
      final loadAt = agent.indexOf('await manager.ensureModelLoaded()');

      expect(verdictAt, greaterThan(0));
      expect(loadAt, greaterThan(0));
      expect(verdictAt, lessThan(loadAt));
    });

    test('after Tier 0, so a hot phone still answers from its own data', () {
      // The refusal covers the expensive half of the agent, not the agent. A
      // rep on a hot phone must still get their visit count.
      final routedAt = agent.indexOf('final routed = routeIntent(question);');
      final verdictAt = agent.indexOf('governInference(await DeviceProfiler.profile())');

      expect(routedAt, greaterThan(0));
      expect(routedAt, lessThan(verdictAt));
    });

    test('reads a fresh profile rather than the one captured at startup', () {
      // `ModelManagerState.deviceProfile` is read once at init. A thermal status
      // from app launch says nothing about whether the phone is hot now, which
      // is the only question this asks.
      expect(agent, contains('await DeviceProfiler.profile()'));
      expect(agent, isNot(contains('state.deviceProfile')));
    });

    test('puts the answer budget through the governor', () {
      expect(agent, contains('governedBudget(conversational ? 48 : 256, verdict.allowance)'));
    });
  });
}
