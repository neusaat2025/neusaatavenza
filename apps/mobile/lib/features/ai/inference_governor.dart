/// Whether this phone should run the model right now.
///
/// Not a performance tweak — a product-survival one. An MR's phone is their
/// navigation, their calls and their e-detailing screen across a ten-hour day
/// in the field. Being the app that visibly cooks the handset or drains the
/// battery gets uninstalled regardless of how good the answers were, and no
/// amount of model quality buys that back.
///
/// Two measured facts drive it, both from `DeviceProfiler`:
///
/// * **Thermal.** Sustained decode is the heaviest thing this app does. A phone
///   already throttling will decode slower, produce a worse answer, and get
///   hotter doing it — every part of that is a loss. A plastic-backed budget
///   phone in a Chennai summer starts thermally saturated.
/// * **Battery.** One turn is cheap; a day of turns is not. The threshold is
///   deliberately low, because refusing at a comfortable charge would be the
///   app being precious about a cost the rep has not noticed.
///
/// The important design choice is that warm is not hot. A device under moderate
/// thermal pressure gets a **shorter** answer rather than no answer — the turn
/// finishes sooner and adds less heat, and the rep still gets something. A hard
/// cliff at one threshold would make the feature feel broken on exactly the
/// afternoons it is most needed.
library;

import 'dart:math' as math;

import 'model_manager/device_profiler.dart';

/// What the model tier is allowed to do this turn.
enum InferenceAllowance {
  /// Run normally.
  full,

  /// Run, but finish sooner. Shorter answer, less heat, less battery.
  reduced,

  /// Do not run. The rep is told why, and what still works without a model.
  blocked,
}

/// Android `PowerManager.THERMAL_STATUS_MODERATE`.
///
/// The device is throttling but still usable. Adding sustained decode here is
/// what pushes it to SEVERE, so this is where the budget comes down rather than
/// where generation stops.
const int kThermalModerate = 2;

/// Android `PowerManager.THERMAL_STATUS_CRITICAL`.
///
/// The platform is already shedding load to protect the hardware. Starting a
/// generation now produces a slow answer that will hit its ceiling anyway.
const int kThermalCritical = 4;

/// Below this, a turn is worth shortening.
const int kBatteryLowPercent = 15;

/// Below this, the rep needs the phone more than they need prose.
///
/// They still have the tool tier, which costs a SQLite read and no inference at
/// all — so this refuses the expensive half of the agent, not the agent.
const int kBatteryCriticalPercent = 5;

/// A decision, with the sentence the rep should see if it is a refusal.
typedef GovernorVerdict = ({InferenceAllowance allowance, String? reason});

/// Decide from a **freshly read** profile.
///
/// Freshness is the whole point and is easy to get wrong: `ModelManagerState`
/// carries a `deviceProfile` captured once at startup, and a thermal status from
/// app launch says nothing about whether the phone is hot now. Callers must
/// re-read rather than reuse that one.
GovernorVerdict governInference(DeviceProfile profile) {
  if (profile.thermalStatus >= kThermalCritical) {
    return (
      allowance: InferenceAllowance.blocked,
      // Says what is happening, what still works, and that it will pass. A bare
      // "unavailable" reads as a broken feature and gets reported as one.
      reason: 'This phone is too hot to run the AI right now. Questions about '
          'your visits, samples, plan, expenses and sync still work, and the AI '
          'comes back once the phone cools down.',
    );
  }

  // Unknown reads as -1 from the platform channel, and an unknown battery must
  // not read as an empty one — that would block the model on every device whose
  // channel call failed, including every non-Android build.
  final battery = profile.batteryPercent;
  final batteryKnown = battery >= 0;

  if (batteryKnown && battery <= kBatteryCriticalPercent) {
    return (
      allowance: InferenceAllowance.blocked,
      reason: 'Battery is at $battery%, so the AI is paused to keep the phone '
          'going. Questions about your visits, samples, plan, expenses and sync '
          'still work.',
    );
  }

  if (profile.thermalStatus >= kThermalModerate ||
      (batteryKnown && battery <= kBatteryLowPercent)) {
    return (allowance: InferenceAllowance.reduced, reason: null);
  }

  return (allowance: InferenceAllowance.full, reason: null);
}

/// The token budget this turn actually gets.
///
/// Halved rather than floored at some small constant: the caller already sizes
/// the budget to the kind of question — 48 for a greeting, 256 for an analytical
/// answer — and that distinction should survive being throttled. A floor keeps
/// the reduced budget above the point where an answer stops being a sentence.
int governedBudget(int requested, InferenceAllowance allowance) => switch (allowance) {
      InferenceAllowance.full => requested,
      // `min` outside `max`, not `clamp`: `clamp(32, requested)` throws outright
      // when the caller asked for fewer than 32 tokens, and the floor must never
      // *raise* a budget that was deliberately set small.
      InferenceAllowance.reduced => math.min(requested, math.max(32, requested ~/ 2)),
      // Nothing should be generating; a caller reaching here has ignored the
      // verdict, and returning the full budget would hide that.
      InferenceAllowance.blocked => 0,
    };
