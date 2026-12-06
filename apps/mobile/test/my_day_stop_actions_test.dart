// My Day's stop list: what a rep can do, and when.
//
// Four defects, all in how the day advanced and what it let the rep do:
//
//   * "Next stop" came from `fieldDay.nextStop`, the session's own counter,
//     which knows nothing about logged visits — so a stop the rep had already
//     completed stayed pinned as next and the day never moved on.
//   * Progress showed only "2 of 8 done": missed stops were invisible and the
//     rep had to work out what was left.
//   * Each stop offered navigation but not logging, so recording the one action
//     performed at every stop meant leaving My Day for the Daily Plan menu.
//   * Neither action checked whether the rep had checked in. A visit logged
//     with no active session is recorded against nothing, and the GPS trail
//     that makes it verifiable does not exist.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final source =
      File('lib/features/live/my_day_route_section.dart').readAsStringSync();
  final code = source
      .split('\n')
      .where((l) =>
          !l.trimLeft().startsWith('//') && !l.trimLeft().startsWith('///'))
      .join('\n');

  group('the day advances', () {
    test('the stop being worked is what the card offers', () {
      // Once a visit is logged the *plan* calls the stop completed while the
      // *session* still wants a Complete. Following the plan alone moved "next"
      // on to the following stop and offered Arrive there — two stops open at
      // once, which the sequential rule exists to prevent.
      expect(code, contains('inProgress ??'));
      expect(code,
          contains('route.stops.firstWhereOrNull((stop) => stop.isPending)'));
    });

    test('in-progress is judged on the session, not the plan', () {
      expect(code, contains("!fs.isFinished && fs.status != 'planned'"));
    });

    test('it no longer follows the session counter', () {
      // `fieldDay.nextStop` cannot see a completed visit.
      expect(code, isNot(contains('fieldDay?.nextStop')));
    });

    test('a completed stop cannot be next', () {
      // The status predicates live on LiveStop, in live_screen.dart.
      final model =
          File('lib/features/live/live_screen.dart').readAsStringSync();
      expect(model, contains('bool get isPending'));
      expect(model, contains("bool get isDone => status == 'completed'"));
      expect(model, contains("bool get isMissed => status == 'missed'"));
    });
  });

  group('progress covers the whole plan', () {
    test('counts done, missed and remaining', () {
      expect(code, contains("'\$done of \$total done'"));
      expect(code, contains("if (missed > 0) '\$missed missed'"));
      expect(code, contains("if (remaining > 0) '\$remaining left'"));
    });

    test('counts come from the plan, not the session', () {
      expect(code, contains('route.stops.where((s) => s.isDone).length'));
      expect(code, contains('route.stops.where((s) => s.isMissed).length'));
      expect(code, isNot(contains('fieldDay?.completedStops')));
    });

    test('the bar advances on missed stops too', () {
      // Otherwise a day with a skipped clinic can never reach full.
      expect(code, contains('(done + missed) / total'));
    });

    test('the day reads as complete only when nothing is open', () {
      expect(code, contains('total > 0 && remaining == 0'));
    });
  });

  group('logging is available at the stop', () {
    test('Log visit is a labelled stage action once checked in', () {
      // The stage button carries the label; the row icon is only for stops that
      // are not the one being worked, so there are never two ways to do it.
      expect(code, contains("label: 'Log visit'"));
      expect(code, contains("_nextAction?.action != 'log'"));
    });

    test('it reuses the existing visit screen rather than a new form', () {
      expect(code, contains('AppRoutes.logVisit'));
    });

    test('every stop preselects its own client, by id and type', () {
      // Not by name: two chemists in a town can share one, and logging a visit
      // against the wrong client is worse than a search.
      expect(code, contains('targetId=\${Uri.encodeComponent(widget.stop.id)}'));
      expect(code, contains('targetType=\${Uri.encodeComponent(widget.stop.type)}'));
    });
  });

  group('check-in gates both actions', () {
    test('there is one shared gate, not a check per button', () {
      expect(
          code, contains('bool canWorkStops(FieldDaySessionModel? fieldDay)'));
      expect(code, contains('void warnNotCheckedIn(BuildContext context)'));
    });

    test('navigation from the next-stop card is gated', () {
      // The card delegates to _NextStopActions, which carries the gate.
      expect(code, contains('active: _active'));
      expect(code, contains('onPressed: active'));
    });

    test('both per-stop actions are gated', () {
      expect('warnNotCheckedIn(context)'.allMatches(code).length,
          greaterThanOrEqualTo(3));
    });

    test('the rep is told why, in check-in terms', () {
      expect(source, contains('Check in to start your day'));
    });
  });

// Arriving away from a stop's checkpoint is normal — the clinic moved, the pin
// is wrong, the rep parked round the corner. The API answers 422 with
// "A reason is required outside the checkpoint area.", which is actionable.
//
// The rep saw none of it: the catch printed `error.toString()`, a raw
// DioException — several lines of framework text with the real sentence buried
// inside. And a dead-end error is the wrong response to a server *asking a
// question*.
  group('arriving away from the checkpoint', () {
    test('closing the focused reason field cannot race a disposed controller',
        () {
      final askReason =
          code.substring(code.indexOf('Future<String?> _askReason('));
      final body =
          askReason.substring(0, askReason.indexOf('Future<void> _run('));

      expect(body, contains('onChanged: (value) => reason = value'));
      expect(body, isNot(contains('TextEditingController')));
      expect(body, isNot(contains('controller.dispose()')));
    });

    test('the raw exception is no longer shown', () {
      expect(code, isNot(contains('showAppSnack(context, error.toString()')));
    });

    test("the server's own wording reaches the rep", () {
      expect(code, contains('ApiFailure.from(error)'));
      expect(code, contains('failure.userMessage'));
    });

    test('a reason is asked for and the action retried', () {
      // Anchored on `if (` so a disabled guard — `if (false && ...)` — fails
      // here rather than matching the substring and passing.
      expect(code,
          contains('if (_needsReason(error, failure) && reason == null'));
      expect(code,
          contains('return _run(stop, action, reason: given, prepared: draft)'));
    });

    test('it re-prompts only for that one case', () {
      // Re-prompting on any validation failure would loop the rep through a
      // dialog that cannot fix the actual problem.
      expect(code, contains('failure.statusCode == 422'));
      expect(code, contains("contains('reason is required')"));
    });

    test('cancelling the prompt abandons the action', () {
      // Liveness moved into _askReason, which now returns null when the row is
      // gone — so the caller only has to handle the null.
      expect(code, contains('if (given == null) return;'));
    });
  });

// One stop at a time: Arrive → Check-in → Log Visit → Complete.
//
// Nothing stopped a rep starting three stops at once, which produces a day
// whose visits cannot be attributed to a place or a time — someone "arrived" at
// three clinics simultaneously.
  group('stops run one at a time', () {
    test('the stop mid-flow is identified', () {
      expect(code, contains('final inProgress = route.stops.firstWhereOrNull'));
      expect(code, contains("!fs.isFinished && fs.status != 'planned'"));
    });

    test('every other pending stop is locked while one is open', () {
      // Scoped to pending stops: a finished one is not waiting for anything.
      expect(code, contains('locked: stop.isPending &&'));
      expect(code, contains('inProgress.id != stop.id'));
    });

    test('a locked stop offers no next action', () {
      expect(code, contains('if (widget.locked) return null;'));
    });

    test('navigate and log are both blocked when locked', () {
      // Two gated buttons; the row's primary action is gated separately by
      // `_nextAction` returning null.
      expect('_warnLocked(context)'.allMatches(code).length,
          greaterThanOrEqualTo(2));
    });

    test('the block names the stop holding it up', () {
      // A disabled control that does not say why is the same dead end as an
      // unexplained error.
      expect(
          source, contains('Finish \$blocker before starting another stop.'));
    });
  });

// The camera and location failures reached the rep as raw exceptions:
// PlatformException from `pickImage` when permission is denied, and StateError
// rendered as "Bad state: ...", which reads as a crash rather than an
// instruction.
  group('check-in failures are actionable', () {
    final selfie =
        File('lib/core/selfie/selfie_service.dart').readAsStringSync();
    final controller = File('lib/features/field_day/field_day_controller.dart')
        .readAsStringSync();

    test('the front camera is preferred', () {
      expect(selfie, contains('preferredCameraDevice: CameraDevice.front'));
    });

    test('a denied camera permission says how to fix it', () {
      expect(selfie, contains('camera_access_denied'));
      // The instruction moved out of the message and into a dialog that can
      // actually open the settings page — telling a rep to "enable it in
      // Settings" without taking them there is where this used to dead-end.
      expect(selfie, contains('permissionDenied'));
    });

    test('the exception prints as its message, not "Exception: ..."', () {
      expect(selfie, contains('String toString() => message;'));
    });

    test('the stop-action path raises no StateError', () {
      // Scoped to `stopAction`. Other paths (start of day, checkout) still throw
      // StateError and are fine: the controller's own `_message` helper strips
      // the "Bad state:" prefix at those call sites.
      final fn = controller.substring(
          controller.indexOf('Future<PreparedFieldDayStopAction> prepareStopAction('));
      final body = fn.substring(
          0,
          fn.indexOf('Future<void> addUnplannedStop(') > 0
              ? fn.indexOf('Future<void> addUnplannedStop(')
              : 4000);
      expect(body, isNot(contains('throw StateError(')));
      expect(body, contains('SelfieCaptureException'));
    });

    test('cancelling the camera still asks for the photo plainly', () {
      expect(
          controller, contains('A check-in photo is required for this stop.'));
    });
  });

// "arrived" tells a rep where they are; it does not tell them what to do next,
// which is what they need standing at a clinic door.
  group('each stop says what it is waiting for', () {
    test('arrived asks for the check-in photo', () {
      expect(
          source, contains("'arrived' => 'Arrived · check in with a photo'"));
    });

    test('checked in asks for the visit log, then for completion', () {
      // Two stages, not one line: the rep owes a visit first, and only then is
      // the stop completable.
      expect(source, contains("'Checked in · log the visit'"));
      expect(source, contains("'Visit logged · mark the stop complete'"));
    });

    test('a locked stop says what it is waiting for', () {
      expect(source, contains("'Waiting for \$blocker'"));
    });
  });

// A Flutter assertion the rep saw as a red error screen:
//
//   framework.dart line 6268: dependents.isEmpty is not true
//
// That fires in Element.deactivate() when something registers a dependency on
// an element that is being torn down. Every step of this flow suspends the row
// — the camera switches activity, the request is a round trip, the reason
// dialog is its own route — while the stop list rebuilds around it, because
// locks change as a stop moves through the flow. Looking up
// `ScaffoldMessenger.of(context)` after one of those awaits is the dependency
// that trips it.
  group('the flow survives its own awaits', () {
    test('messages go through the app-level messenger, not a captured one', () {
      // Capturing `ScaffoldMessenger.of(context)` before the await avoids the
      // deactivating-element lookup, but pins a State that can be replaced —
      // showing through the stale one inserts an overlay entry into a detached
      // overlay and surfaces as "Duplicate GlobalKeys detected in widget tree".
      final run = code.substring(code.indexOf('Future<void> _run('));
      final body = run.substring(0, run.indexOf('bool _needsReason('));
      expect(body, isNot(contains('ScaffoldMessenger.of(context)')));
      expect(body, contains('showGlobalSnack'));
    });

    test('no snack is raised through a stale context after an await', () {
      final run = code.substring(code.indexOf('Future<void> _run('));
      final body = run.substring(0, run.indexOf('bool _needsReason('));
      expect(body, isNot(contains('showAppSnack(context')));
    });

    test('dialogs are shown from the root navigator, not a list row', () {
      // `showDialog` captures the inherited widgets of the context it is given
      // and re-applies them in the overlay. Passing a row's context means the
      // dialog depends on inherited elements that are torn down when that row is
      // rebuilt away — which this list does constantly, because lock state
      // changes as a stop moves through the flow. That is what trips
      // `_dependents.isEmpty` in InheritedElement.debugDeactivated().
      expect(code, contains('rootNavigatorKey.currentContext'));
      // No dialog in this file may be raised from a row's own context.
      expect('context: context,'.allMatches(code), isEmpty);
    });

    test('opening maps needs no context after the await', () {
      // Launching maps backgrounds the app entirely, so the caller can be gone.
      final fn = code.substring(code.indexOf('Future<void> openMapsTo'));
      final body = fn.substring(0, 900);
      expect(body, contains('showGlobalSnack'));
      expect(body, isNot(contains('context.mounted')));
    });

    test('the app owns one messenger for the whole tree', () {
      final snack =
          File('lib/shared/widgets/app_snack.dart').readAsStringSync();
      final main = File('lib/main.dart').readAsStringSync();
      expect(
          snack,
          contains(
              'final rootScaffoldMessengerKey = GlobalKey<ScaffoldMessengerState>()'));
      expect(main, contains('scaffoldMessengerKey: rootScaffoldMessengerKey'));
    });

    test('the global snack no-ops rather than throwing when the app is not up',
        () {
      final snack =
          File('lib/shared/widgets/app_snack.dart').readAsStringSync();
      expect(snack, contains('if (messenger == null) return;'));
    });
  });

// The card used to offer navigation and nothing else, so the action the rep
// actually owed — Arrive, then check in, then log the visit — was reachable
// only as a small icon further down the list.
group('the current stop leads with what it needs', () {
  test('the card renders the stage action, not just navigation', () {
    expect(code, contains('_NextStopActions('));
    expect(code, contains('primaryOnly: true'));
  });

  test('the action comes from the same row machinery as the list', () {
    // A second implementation here would be a second visit workflow.
    final widget = code.substring(code.indexOf('class _NextStopActions'));
    expect(widget.substring(0, 1400), contains('_StopRow('));
  });

  test('card mode shows the stage label as a full button', () {
    expect(code, contains('if (widget.primaryOnly) {'));
    expect(code, contains('label: Text(_busy ? '));
  });

  test('navigation stays available alongside it', () {
    // Useful again after arriving, and it never changes the stop's state.
    final widget = code.substring(code.indexOf('class _NextStopActions'));
    expect(widget.substring(0, 1400), contains('Start navigation'));
  });

  test('nothing is rendered when the stop has no pending action', () {
    expect(code, contains('if (next == null) return const SizedBox.shrink();'));
  });
});

// Logging from the Daily Plan writes against the day's session exactly as My
// Day does, so it needs the same gate — a visit logged with no active check-in
// is recorded against nothing.
group('Daily Plan logging is gated too', () {
  final planner =
      File('lib/features/planner/day_planner_screen.dart').readAsStringSync();

  test('it uses the shared gate rather than its own check', () {
    // Anchored on the full guard so a disabled one — `if (false && ...)` —
    // fails here rather than matching the substring.
    expect(planner, contains('if (!canWorkStops(fieldDay)) {'));
    expect(planner, contains('warnNotCheckedIn(context)'));
  });

  test('it refuses before navigating to the visit form', () {
    final fn = planner.substring(planner.indexOf('void _startVisit('));
    final body = fn.substring(0, fn.indexOf('Future<void> _skipVisit('));
    expect(body.indexOf('canWorkStops'), lessThan(body.indexOf('context.push')));
  });
});

// The stop exists to produce a visit, so Complete must not be reachable before
// one is recorded — otherwise a rep can close a stop having logged nothing, and
// the DCR counts a call that has no detail behind it.
group('Log Visit gates Complete', () {
  test('a checked-in stop with no visit offers Log visit', () {
    expect(code, contains('_ when !widget.stop.hasVisit =>'));
    expect(code, contains("action: 'log'"));
  });

  test('Complete only appears once a visit exists', () {
    final fn = code.substring(code.indexOf('get _nextAction'));
    final body = fn.substring(0, fn.indexOf('Widget build('));
    expect(body.indexOf('!widget.stop.hasVisit'), lessThan(body.indexOf("action: 'complete'")));
  });

  test('log navigates rather than posting a stop action', () {
    // There is no `log` action on the API. Posting it hits
    // `/field-days/:id/stops/:id/log`, which 404s and reaches the rep as
    // "The requested information is no longer available."
    expect(code, contains("if (action == 'log') {"));
    expect(code, contains('unawaited(_logVisit(context));'));
  });

  test('both buttons dispatch through one place', () {
    // The card handled `log` and the list row did not, so the same button in
    // two places behaved differently. Two call sites, one dispatcher.
    expect('_dispatch(context, fieldStop, next.action)'.allMatches(code),
        hasLength(2));
    expect(code, isNot(contains('_run(fieldStop, next.action)')));
    expect(code, isNot(contains('_run(fieldStop!, next.action)')));
  });

  test('the stop knows whether a visit exists', () {
    final screen = File('lib/features/live/live_screen.dart').readAsStringSync();
    expect(screen, contains('bool get hasVisit'));
    expect(screen, contains('visitId: stop.visitId'));
  });
});

// Every client type, not just doctors: arriving at a chemist used to open the
// form with an empty picker, so the rep searched for the client they had just
// tapped — at the door, with the chance of picking the wrong one.
group('the visit form opens on the right client', () {
  test('a non-doctor stop passes its type, id and name', () {
    expect(code, contains('targetType='));
    expect(code, contains('targetId='));
    expect(code, contains('targetName='));
  });

  test('doctors use the same hand-off as everything else', () {
    // The `?doctorId=` path made the screen fetch `/doctors/:id` before it
    // could preselect, so a wrong or stale id became a 404 error screen
    // instead of an open picker. Nothing is fetched now, so nothing can 404.
    expect(code, isNot(contains('?doctorId=')));
    expect(code, isNot(contains("widget.stop.type == 'doctor'")));
  });

  test('the screen accepts and maps every type', () {
    final visit =
        File('lib/features/visits/visit_logging_screen.dart').readAsStringSync();
    for (final type in ['chemist', 'stockist', 'farm']) {
      expect(visit, contains("'$type' => VisitTargetType.$type"));
    }
  });

  test('an unknown type leaves the picker open rather than guessing', () {
    final visit =
        File('lib/features/visits/visit_logging_screen.dart').readAsStringSync();
    expect(visit, contains('if (parsed == null) return;'));
  });
});

// The route is derived from `/daily-plan`, so the controller updating its own
// session state left the list, the next-stop card and the counters stale until
// the rep pulled to refresh.
group('the day updates without a pull', () {
  test('a stop action refreshes the route', () {
    expect(code, contains('ref.invalidate(todaysRouteProvider)'));
  });
});

// "The requested information is no longer available." was a 404, and this is
// where it came from.
//
// On the `/routes` fallback path a waypoint's `id` is the *RouteWaypoint's* id,
// not the doctor's. Log Visit then asked `/doctors/<waypointId>`, which does not
// exist. A stop's identity is the client it refers to, not the row that links
// them.
group('a stop is identified by its client', () {
  test('a route waypoint uses the doctor id, not the waypoint id', () {
    final screen = File('lib/features/live/live_screen.dart').readAsStringSync();
    expect(screen, contains("id: (json['doctorId'] ?? json['id'])"));
  });

  test('the plan path passes the client id straight through', () {
    final screen = File('lib/features/live/live_screen.dart').readAsStringSync();
    expect(screen, contains('id: stop.id,'));
  });
});

// The visit screen decides the client from what it was handed, and opens on the
// details rather than a picker holding an answer the rep did not choose.
group('the visit form opens ready to fill in', () {
  final visit =
      File('lib/features/visits/visit_logging_screen.dart').readAsStringSync();

  test('a preselected client advances past the picker', () {
    expect(visit, contains('setState(() => _step = 1);'));
  });

  test('the visit type follows the client, not just the target', () {
    // `_visitType` defaults to doctor and gates both `_isDoctorVisit` and the
    // picker, so setting only `_target` left a chemist stop showing the doctor
    // picker — which is why auto-select appeared to work for doctors alone.
    expect(visit, contains('_visitType = parsed;'));
  });

  test('the type is set directly, not through the change handler', () {
    // `_onTypeChanged` clears the target it is about to be handed.
    final fn = visit.substring(visit.indexOf('void _preselectTarget('));
    final body = fn.substring(0, fn.indexOf('Future<void> _preselectDoctor('));
    expect(body, isNot(contains('_onTypeChanged(')));
  });

  test('the success sheet survives a non-doctor visit', () {
    // `_doctor` is only populated for doctor visits, so `_doctor!.name` threw
    // on every chemist, stockist and farm — and it threw *after* the POST
    // returned 201, so the rep saw a crash on work that had already saved.
    expect(visit, isNot(contains('doctorName: _doctor!.name')));
    expect(visit, contains('_target?.name ?? _doctor?.name'));
  });

  test('the target is built from the id and type, not a lookup', () {
    expect(visit, contains('void _preselectTarget(String type, String id, String? name)'));
    expect(visit, contains('_onTargetPicked(VisitTarget('));
  });
});

// A 34px circle can carry a number and a colour. Every pin was the same brand
// colour, so the map said nothing about how the day was going — a finished stop
// looked identical to one not started.
group("the map shows each stop's state", () {
  test('pins are coloured by status', () {
    final preview = code.substring(code.indexOf('class _MapPreview'));
    expect(preview, contains("'completed' => AppColors.success"));
    expect(preview, contains("'missed' => AppColors.danger"));
    expect(preview, contains("'in_progress' => AppColors.warning"));
  });

  test('no pin is hard-coded to one colour any more', () {
    final preview = code.substring(code.indexOf('class _MapPreview'));
    // The switch is what proves it: a bare assignment would mean one colour.
    expect(preview, contains('color: switch (stop.status) {'));
  });
});

// Three defects visible on one screen: a completed stop saying it was waiting
// for another, the same action offered twice, and no sign that a tap had done
// anything until the screen rearranged itself seconds later.
group('the day reads correctly while it is being worked', () {
  test('a finished stop reports its outcome, never a wait', () {
    // "Waiting for Dr Rekha" under a green tick is simply wrong.
    final fn = code.substring(code.indexOf('String _statusLine('));
    final body = fn.substring(0, fn.indexOf('void _warnLocked('));

    // Presence first: `indexOf` returns -1 when absent, and -1 is less than any
    // real index — so an ordering check alone passes exactly when the code is
    // missing, which is the case it is meant to catch.
    expect(body, contains("status == 'completed'"));
    expect(body, contains("status == 'skipped'"));
    expect(body.indexOf("status == 'completed'"),
        lessThan(body.indexOf('widget.locked')));
  });

  test('only a pending stop can be blocked', () {
    expect(code, contains('locked: stop.isPending &&'));
  });

  test('the current stop offers its action once, not twice', () {
    // Two identical buttons is how a check-in got performed twice: the rep taps
    // the card, sees nothing change, and taps the one in the list.
    expect(code, contains('actionOnCard: nextRouteStop?.id == stop.id'));
    expect(code, contains('final next = widget.actionOnCard ? null : _nextAction;'));
  });

  test('work in flight is visible', () {
    expect(code, contains('LinearProgressIndicator(minHeight: 2)'));
    expect(code, contains('isRefreshing'));
  });
});
}
