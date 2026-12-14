import 'dart:async';
import 'dart:convert';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/api/dio_client.dart';
import '../../core/api/detailing_api.dart';
import '../../core/api/doctor_inventory_api.dart';
import '../../core/api/prescription_api.dart';
import '../../core/api/rcpa_api.dart';
import '../../core/api/samples_api.dart';
import '../../core/models/product_units.dart';
import '../../core/api/visits_api.dart';
import '../../core/api/field_day_api.dart';
import '../../core/db/offline_queue.dart';
import '../../core/location/geofence_validator.dart';
import '../../core/location/location_integrity_service.dart';
import '../../core/location/field_day_tracking_service.dart';
import '../../core/location/location_trail_service.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/location_permission_gate.dart';
import '../../shared/widgets/fake_location_help_dialog.dart';
import '../../shared/widgets/pr_step_indicator.dart';
import 'visit_outcome_ai_sheet.dart';
import '../orders/quick_customer_order.dart';
import 'visit_detailing_step.dart';
import 'visit_steps.dart';
import '../auth/auth_notifier.dart';
import '../field_day/field_day_controller.dart';

// ── Draft value types ─────────────────────────────────────────────────────────

class _SampleDraft {
  ProductSummary? product;
  int qty = 1;
  int plannedQty = 0;
  int territoryAvailable = 0;

  String get productName => product?.name ?? '';
  String get productId => product?.id ?? '';
  bool get isPlanned => plannedQty > 0;
  int get maxAvailable => plannedQty + territoryAvailable;
}

/// Samples to embed in the `POST /visits` payload.
///
/// These used to go out as a separate `POST /samples`, a route that does not
/// exist; the 404 was swallowed by a `.catchError` at the call site, so samples
/// handed out on a visit were silently discarded. `POST /visits` validates and
/// persists a `samples` array (visits.ts:66 and :363), and sending them there
/// also means they survive offline queueing, since the whole visit is enqueued
/// as one operation.
///
/// Entries without a product id are dropped: the API filters on `productId`,
/// and the old code substituted the product *name* when the id was blank, which
/// could never have matched a row.
List<Map<String, dynamic>> buildVisitSamplesPayload(
  Iterable<({String productId, int qty})> samples,
) =>
    [
      for (final s in samples)
        if (s.productId.isNotEmpty && s.qty > 0)
          {'productId': s.productId, 'qty': s.qty},
    ];

class VisitFlowResult {
  const VisitFlowResult({
    required this.visitSaved,
    required this.queuedOffline,
    required this.orderSaved,
    this.visitId,
    this.orderKind,
  });

  final bool visitSaved;
  final String? visitId;
  final bool queuedOffline;
  final bool orderSaved;
  final String? orderKind;
}

class _RcpaDraft {
  String brand = '';
  String company = '';
  int qty = 0;
}

class _PrescriptionDraft {
  String productName = '';
  IntentLevel level = IntentLevel.likely;
}

// ── Screen ────────────────────────────────────────────────────────────────────

class VisitLoggingScreen extends ConsumerStatefulWidget {
  const VisitLoggingScreen({
    this.doctorId,
    this.targetType,
    this.targetId,
    this.targetName,
    this.plan = false,
    super.key,
  });

  /// Preselects a non-doctor client — chemist, stockist or farm.
  ///
  /// `doctorId` fetches the record to fill in specialty and city. These carry
  /// the name straight from the caller instead, because the only caller is My
  /// Day, whose stop came from the same API a fetch would hit — so a round trip
  /// would buy nothing and could fail at the door of a clinic.
  final String? targetType;
  final String? targetId;
  final String? targetName;

  /// Preselects a doctor so the rep does not search for someone they just
  /// tapped. Arrives from `/visits/new?doctorId=…`.
  final String? doctorId;

  /// Schedule a future visit rather than record one that happened.
  ///
  /// Web's `/visits/new` is literally "Plan a visit" — it rejects past times
  /// and creates the visit as `planned` with no DCR. Mobile only ever logged
  /// completed visits, so planning was web-only.
  final bool plan;

  @override
  ConsumerState<VisitLoggingScreen> createState() => _VisitLoggingScreenState();
}

class _VisitLoggingScreenState extends ConsumerState<VisitLoggingScreen> {
  // Created at first build, after initState may have moved past the picker.
  late final _pageCtrl = PageController(initialPage: _step);
  int _step = 0;
  bool _allowRoutePop = false;
  bool _takeOrderAfterSubmit = false;

  /// Samples, RCPA and prescription intent are all doctor concepts, so a
  /// chemist/stockist/farm visit is a shorter flow rather than one with dead
  /// steps in it.
  ///
  /// A *planned* visit has none of them either — there is no outcome to record
  /// for something that has not happened yet.
  bool get _isDoctorVisit => _visitType == VisitTargetType.doctor;
  PermissionState? get _perms => ref.read(permissionsProvider).valueOrNull;

  /// Steps follow the company's plan and the user's role (see visit_steps.dart).
  List<VisitStep> get _flow => visitStepsFor(
        plan: widget.plan,
        doctorVisit: _isDoctorVisit,
        canDetailing: _perms?.can('detailing') ?? false,
        canSamples: _perms?.can('samples', AccessLevel.write) ?? false,
        canRcpa: _perms?.can('rcpa', AccessLevel.write) ?? false,
      );
  int get _steps => _flow.length;
  VisitStep get _current => _flow[_step.clamp(0, _flow.length - 1)];
  bool _has(VisitStep step) => _flow.contains(step);
  bool get _canOrder => _perms?.can('secondary_orders', AccessLevel.write) ?? false;

  // Core
  VisitTargetType _visitType = VisitTargetType.doctor;
  VisitTarget? _target;
  Doctor? _doctor;
  String _doctorQuery = '';
  DateTime _date = DateTime.now();
  TimeOfDay _time = TimeOfDay.now();
  String _outcome = 'positive';
  String _purpose = 'promotion';
  Colleague? _accompaniedBy;
  final _notesCtrl = TextEditingController();
  bool _capturingLocation = false;
  double? _lat;
  double? _lng;
  bool _submitting = false;

  // New — optional additional data
  final List<_SampleDraft> _samples = [];
  final List<VisitDetailingDraft> _detailings = [];

  String? get _detailingDraftKey {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    final target = _target;
    if (user == null || target == null) return null;
    return 'visit_detailing_draft.v1.${user.tenantId}.${user.id}.${target.type.wire}.${target.id}.${DateFormat('yyyy-MM-dd').format(_date)}';
  }

  Future<void> _restoreDetailingDraft() async {
    final key = _detailingDraftKey;
    if (key == null || _detailings.isNotEmpty) return;
    final raw = (await SharedPreferences.getInstance()).getString(key);
    if (raw == null) return;
    try {
      final rows = (jsonDecode(raw) as List).whereType<Map>()
        .map((row) => VisitDetailingDraft.fromStoredJson(Map<String, dynamic>.from(row))).toList();
      if (mounted && _detailingDraftKey == key) setState(() => _detailings.addAll(rows));
    } catch (_) {}
  }

  Future<void> _persistDetailingDraft() async {
    final key = _detailingDraftKey;
    if (key == null) return;
    final prefs = await SharedPreferences.getInstance();
    if (_detailings.isEmpty) {
      await prefs.remove(key);
    } else {
      await prefs.setString(key, jsonEncode(_detailings.map((item) => item.toStoredJson()).toList()));
    }
  }

  Future<void> _clearDetailingDraft() async {
    final key = _detailingDraftKey;
    if (key != null) await (await SharedPreferences.getInstance()).remove(key);
  }
  final List<_RcpaDraft> _rcpaItems = [];
  _PrescriptionDraft? _prescription;

  @override
  void initState() {
    super.initState();
    if (widget.plan) {
      // A planned visit defaults to tomorrow: the API rejects a past time, and
      // "now" would be in the past by the time the form is submitted.
      _date = DateTime.now().add(const Duration(days: 1));
    }
    if (widget.doctorId != null) {
      unawaited(_preselectDoctor(widget.doctorId!));
    } else if (widget.targetId != null && widget.targetType != null) {
      _preselectTarget(widget.targetType!, widget.targetId!, widget.targetName);
    }
  }

  /// Resolves the doctor a deep link named, so the rep lands on step 1 instead
  /// of searching for someone they just tapped.
  /// Preselect any client type from what the caller already knew.
  void _preselectTarget(String type, String id, String? name) {
    final parsed = switch (type) {
      'chemist' => VisitTargetType.chemist,
      'stockist' => VisitTargetType.stockist,
      'farm' => VisitTargetType.farm,
      'doctor' => VisitTargetType.doctor,
      // An unrecognised type leaves the picker open rather than guessing —
      // logging a visit against the wrong kind of client is worse than a search.
      _ => null,
    };
    if (parsed == null) return;

    // The visit *type* has to move too, not just the target.
    //
    // `_visitType` defaults to doctor and drives both `_isDoctorVisit` and the
    // picker itself, so setting only `_target` left the screen believing it was
    // a doctor visit: the chemist was ignored and the doctor picker still shown.
    // Doctors appeared to work only because the default already matched.
    //
    // Assigned directly rather than through `_onTypeChanged`, which clears the
    // target it is about to be given.
    _visitType = parsed;

    _onTargetPicked(VisitTarget(
      type: parsed,
      id: id,
      name: name ?? 'Selected client',
    ));
    // Straight to the details, since the client is already decided. Leaving the
    // rep on the picker with the answer filled in makes them tap Continue to
    // confirm a choice they did not make.
    setState(() => _step = 1);
    unawaited(_completeTarget(parsed, id));
  }

  /// A stop passes only the client's id and name. Fetch the rest (map
  /// location and geofence) so the distance check and summary have them.
  Future<void> _completeTarget(VisitTargetType type, String id) async {
    final path = switch (type) {
      VisitTargetType.doctor => 'doctors',
      VisitTargetType.chemist => 'chemists',
      VisitTargetType.stockist => 'stockists',
      VisitTargetType.farm => 'farms',
    };
    try {
      final response = await ref.read(apiClientProvider).get<dynamic>('/$path/$id');
      if (!mounted || response.data is! Map) return;
      final full = VisitTarget.fromJson(type, Map<String, dynamic>.from(response.data as Map));
      // Only if the rep has not picked someone else meanwhile.
      if (full.id != id || _target?.id != id || _target?.type != type) return;
      _onTargetPicked(full);
    } catch (_) {
      // Keep the id and name; the server still checks the visit's location.
    }
  }

  Future<void> _preselectDoctor(String id) async {
    try {
      final response =
          await ref.read(apiClientProvider).get<dynamic>('/doctors/$id');
      if (!mounted || response.data is! Map<String, dynamic>) return;
      final doctor = Doctor.fromJson(response.data as Map<String, dynamic>);
      _onTargetPicked(VisitTarget(
        type: VisitTargetType.doctor,
        id: doctor.id,
        name: doctor.name,
        subtitle:
            [doctor.specialty, doctor.city].whereType<String>().join(' · '),
        latitude: doctor.latitude,
        longitude: doctor.longitude,
        geofenceRadiusMeters: doctor.geofenceRadiusMeters,
      ));
      if (!mounted) return;
      setState(() => _step = 1);
      _pageCtrl.jumpToPage(1);
    } catch (_) {
      // Fall back to the picker rather than blocking the whole flow.
    }
  }

  @override
  void dispose() {
    _pageCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  // Background GPS capture — fires when the visit target is picked
  void _onTargetPicked(VisitTarget target) {
    setState(() {
      final changedTarget =
          _target?.id != target.id || _target?.type != target.type;
      _target = target;
      // Doctor-specific steps read `_doctor`; keep it in sync so samples,
      // RCPA and prescription intent continue to work unchanged.
      _doctor = target.type == VisitTargetType.doctor
          ? Doctor(
              id: target.id,
              name: target.name,
              city: target.subtitle,
              latitude: target.latitude,
              longitude: target.longitude,
            )
          : null;
      if (changedTarget) {
        _samples.clear();
        _detailings.clear();
        _rcpaItems.clear();
        _prescription = null;
      }
    });
    unawaited(_restoreDetailingDraft());
    unawaited(_captureLocation());
  }

  void _onTypeChanged(VisitTargetType type) {
    setState(() {
      _visitType = type;
      _target = null;
      _doctor = null;
      // Optional extras belong to a doctor visit; drop anything already
      // captured so a type switch cannot smuggle them onto a chemist visit.
      _samples.clear();
      _detailings.clear();
      _rcpaItems.clear();
      _prescription = null;
      if (_step >= _steps) _step = _steps - 1;
    });
  }

  Future<void> _captureLocation() async {
    if (_capturingLocation) return;
    setState(() => _capturingLocation = true);
    try {
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        perm = await Geolocator.requestPermission();
      }
      if (perm == LocationPermission.deniedForever ||
          perm == LocationPermission.denied) {
        return;
      }
      final pos = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
            accuracy: LocationAccuracy.high, timeLimit: Duration(seconds: 15)),
      );
      if (mounted) {
        setState(() {
          _lat = pos.latitude;
          _lng = pos.longitude;
        });
      }
    } catch (_) {
    } finally {
      if (mounted) setState(() => _capturingLocation = false);
    }
  }

  Future<void> _next() async {
    if (_step == 0 && _target == null) {
      showAppSnack(context, 'Pick a ${_visitType.label.toLowerCase()} first',
          error: true);
      return;
    }
    if (_current == VisitStep.detailing) {
      final unresolved = _detailings.where((item) => item.planned && !item.resolved).toList();
      if (unresolved.isNotEmpty) {
        showAppSnack(context, 'Present or skip every planned e-detailing material before continuing.', error: true);
        return;
      }
    }
    if (_current == VisitStep.samples) {
      final invalid = _samples
          .where((sample) =>
              sample.product != null && sample.qty > sample.maxAvailable)
          .firstOrNull;
      if (invalid != null) {
        showAppSnack(context,
            '${invalid.productName} has only ${invalid.maxAvailable} available, including its planned quantity. Reduce the quantity or refresh Headquarter stock.',
            error: true);
        return;
      }
    }
    if (_step < _steps - 1) {
      setState(() => _step++);
      _pageCtrl.animateToPage(_step,
          duration: AppMotion.normal, curve: AppMotion.curveOut);
    } else {
      await _submit();
    }
  }

  void _skip() {
    if (_step < _steps - 1) {
      setState(() {
        if (_current == VisitStep.samples) {
          // Here Skip means "none handed over", not "accept the planned
          // defaults". Keep planned rows at zero so Back still explains what
          // was expected, and discard only ad-hoc additions.
          _samples.removeWhere((sample) => !sample.isPlanned);
          for (final sample in _samples) {
            sample.qty = 0;
          }
        }
        _step++;
      });
      _pageCtrl.animateToPage(_step,
          duration: AppMotion.normal, curve: AppMotion.curveOut);
    }
  }

  Future<void> _prev() async {
    if (_step == 0) {
      final presented = _detailings.where((item) => item.status == 'presented').toList();
      if (presented.isEmpty) { _popScreen(); return; }
      final choice = await showDialog<String>(context: context, builder: (context) => AlertDialog(
        title: const Text('Keep presented material?'),
        content: const Text('This draft contains completed e-detailing evidence. Resume the visit, save it as standalone activity, or explicitly discard it.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Resume visit')),
          TextButton(onPressed: () => Navigator.pop(context, 'discard'), child: const Text('Discard')),
          FilledButton(onPressed: () => Navigator.pop(context, 'standalone'), child: const Text('Save standalone')),
        ],
      ));
      if (choice == null || !mounted) return;
      if (choice == 'standalone') {
        final target = _target!;
        for (var i = 0; i < presented.length; i++) {
          final item = presented[i];
          try {
            await ref.read(detailingApiProvider).recordSession(assetId: item.asset.id,
              targetId: target.id, targetType: target.type.wire, secondsViewed: item.secondsViewed,
              slidesViewed: item.slidesViewed, reaction: item.reaction, occurredAt: item.occurredAt,
              clientMutationId: 'visit-abandon-${target.id}-${item.asset.id}-${item.occurredAt?.millisecondsSinceEpoch ?? i}');
          } catch (_) {
            final queue = await ref.read(offlineQueueProvider.future);
            await queue.enqueue(op: 'detailing.session', endpoint: '/detailing/session', method: 'POST', payload: {
              'assetId': item.asset.id, 'targetType': target.type.wire, 'targetId': target.id,
              'status': 'presented', 'secondsViewed': item.secondsViewed, 'slidesViewed': item.slidesViewed,
              'reaction': item.reaction, 'occurredAt': item.occurredAt?.toUtc().toIso8601String(),
              'clientMutationId': 'visit-abandon-${target.id}-${item.asset.id}-${item.occurredAt?.millisecondsSinceEpoch ?? i}',
            });
          }
        }
      }
      await _clearDetailingDraft();
      if (mounted) _popScreen();
      return;
    }
    setState(() => _step--);
    _pageCtrl.animateToPage(_step,
        duration: AppMotion.normal, curve: AppMotion.curveOut);
  }

  void _popScreen([Object? result]) {
    _allowRoutePop = true;
    context.pop(result);
  }

  Future<void> _submit() async {
    if (_submitting) return;
    final target = _target;
    if (target == null) return;
    final overdrawn = _samples
        .where((sample) =>
            sample.product != null && sample.qty > sample.maxAvailable)
        .firstOrNull;
    if (overdrawn != null) {
      showAppSnack(context,
          '${overdrawn.productName} has only ${overdrawn.maxAvailable} available. Refresh or correct the sample quantity.',
          error: true);
      return;
    }

    if (widget.plan) {
      final when = DateTime(
          _date.year, _date.month, _date.day, _time.hour, _time.minute);
      // Same guard web applies: a plan in the past is a logged visit that lost
      // its outcome, so reject it here rather than let the server decide.
      if (!when.isAfter(DateTime.now())) {
        showAppSnack(context, 'Pick a future date and time to plan a visit',
            error: true);
        return;
      }
    }

    // Ask before capturing, and explain why.
    //
    // `capture()` returns null on a denial and this screen treated that as
    // "no location available" and carried on — so a rep who had refused the
    // permission once logged every later visit with **no location evidence at
    // all**, silently. That is the opposite of what the integrity checks exist
    // for, and nothing ever told them or offered a way to fix it.
    //
    // Not `required`: a visit still has to be loggable when the rep genuinely
    // cannot share location, but that is now a decision they make knowingly.
    final hasLocation = await LocationPermissionGate.ensure(
      context,
      ref,
      reason: 'record where this visit took place',
      required: false,
    );
    if (!mounted) return;

    setState(() => _submitting = true);

    // `capture()` throws on `LocationServiceDisabledException` and on its own
    // 20-second timeout — there is no `isLocationServiceEnabled()` pre-check
    // inside it. Un-guarded, that exception escaped `_submit` before the
    // `finally` below could run, leaving `_submitting` true forever and
    // bricking the screen until the rep backed out and started again.
    LocationIntegrityPayload? integrity;
    if (hasLocation) {
      try {
        integrity = await ref.read(locationIntegrityServiceProvider).capture();
      } catch (_) {
        integrity = null;
      }
    }

    if (integrity != null && integrity.isMocked) {
      if (mounted) {
        setState(() => _submitting = false);
        await FakeLocationHelpDialog.show(context);
      }
      return;
    }
    if (integrity != null && integrity.vpnActive) {
      if (mounted) {
        setState(() => _submitting = false);
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text('VPN is active. Turn it off before logging a visit.'),
        ));
      }
      return;
    }
    final rules = ref.read(fieldDayConfigProvider).valueOrNull?.clientLocation ?? const ClientLocationRules();
    if (integrity != null && mounted && rules.blockOutside) {
      // The company refuses check-ins outside the client's radius. The server
      // applies the same rule, so this only saves a round trip and explains it.
      final choice = await GeofenceValidator.checkBlocking(
        context,
        repLat: integrity.latitude,
        repLng: integrity.longitude,
        clinicLat: target.latitude,
        clinicLng: target.longitude,
        clinicName: target.name,
        radiusMeters: (target.geofenceRadiusMeters ?? 300).toDouble(),
        accuracyMeters: integrity.accuracy,
        maxAccuracyMeters: rules.blockMaxAccuracy,
      );
      if (choice != GeofenceBlockChoice.allowed) {
        if (mounted) setState(() => _submitting = false);
        if (!mounted) return;
        if (choice == GeofenceBlockChoice.refresh) await _captureLocation();
        if (choice == GeofenceBlockChoice.correctPin) _openClientForPinCorrection(target);
        return;
      }
    } else if (integrity != null && mounted) {
      // A `false` result means the rep chose "Update location" rather than
      // "Continue anyway", so stop and let them re-capture. Discarding it made
      // that button do nothing.
      final proceed = await GeofenceValidator.maybeWarn(
        context,
        repLat: integrity.latitude,
        repLng: integrity.longitude,
        clinicLat: target.latitude,
        clinicLng: target.longitude,
        clinicName: target.name,
        radiusMeters: (target.geofenceRadiusMeters ?? 300).toDouble(),
        accuracyMeters: integrity.accuracy,
      );
      if (!proceed) {
        if (mounted) {
          setState(() => _submitting = false);
          await _captureLocation();
        }
        return;
      }
    }

    final dt =
        DateTime(_date.year, _date.month, _date.day, _time.hour, _time.minute);
    // Location trail evidence is useful but optional. It is stored and synced
    // by the field-day outbox independently, so a transient local database
    // failure must not strand the visit on an endless loading state.
    List<Map<String, dynamic>> trailSamples = const [];
    try {
      trailSamples =
          await ref.read(locationTrailServiceProvider).recentSamplesForVisit();
    } catch (_) {
      trailSamples = const [];
    }

    // Send only what the flow offered: a step outside the plan sends nothing.
    final sampleEntries = _has(VisitStep.samples) ? buildVisitSamplesPayload(
      _samples.map((s) => (productId: s.productId, qty: s.qty)),
    ) : <Map<String, dynamic>>[];
    for (final entry in sampleEntries) {
      final units = _samples.firstWhere((sample)=>sample.productId == entry['productId']).product?.units;
      if (units != null) entry['unitVersion'] = units.version;
    }
    final detailingEntries = !_has(VisitStep.detailing) ? <Map<String, dynamic>>[] : _detailings.where((item) => item.resolved).map((item) => item.toJson()).toList();

    final payload = <String, dynamic>{
      // visitType + the matching id field. The API has always accepted all
      // four; mobile only ever sent doctorId, so chemist, stockist and farm
      // visits could not be logged from the field at all.
      'visitType': target.type.wire,
      target.type.idField: target.id,
      // Planning schedules a future visit and records no outcome — matching
      // web, where /visits/new creates the visit as `planned` with no DCR.
      if (widget.plan) ...{
        'scheduledAt': dt.toUtc().toIso8601String(),
        'status': 'planned',
      } else ...{
        'date': dt.toUtc().toIso8601String(),
        'outcome': _outcome,
        'purpose': _purpose,
      },
      if (_accompaniedBy != null) 'accompaniedById': _accompaniedBy!.id,
      'notes': _notesCtrl.text.trim(),
      if (_lat != null) 'lat': _lat,
      if (_lng != null) 'lng': _lng,
      if (integrity != null) 'locationIntegrity': integrity.toJson(),
      if (trailSamples.isNotEmpty) 'locationTrail': trailSamples,
      // POST /visits validates and persists these (visits.ts:66 and :363).
      // They used to go out as a separate POST /samples, which does not exist
      // — the 404 was swallowed and the samples were lost. Riding in the visit
      // payload also means they survive offline queueing, since the whole
      // visit is enqueued as one operation.
      //
      // Only entries with a real product id: the API filters on productId, and
      // the old call substituted the product *name* when the id was blank,
      // which could never have matched a row.
      if (sampleEntries.isNotEmpty) 'samples': sampleEntries,
      if (detailingEntries.isNotEmpty) 'detailings': detailingEntries,
    };

    var online = false;
    try {
      final connectivity = await Connectivity().checkConnectivity();
      online = connectivity.any((c) => c != ConnectivityResult.none);
    } catch (_) {
      // Treat an unavailable connectivity plugin as offline and use the
      // durable queue. It must not leave the Submit button spinning forever.
    }

    final durableQueue = await ref.read(offlineQueueProvider.future);
    String? dependency;
    final session = ref.read(fieldDayControllerProvider).valueOrNull;
    if (session != null) {
      for (final stop in session.stops) {
        if (stop.entityType != target.type.wire || stop.entityId != target.id) continue;
        for (final op in await durableQueue.peek(limit: 10000)) {
          if (op.endpoint.startsWith('/field-days/${session.id}/stops/${stop.id}/')) dependency = op.id;
        }
      }
    }
    if (dependency != null) online = false;
    final durableId = await durableQueue.enqueue(op: 'visit.create',
        endpoint: '/visits', method: 'POST', payload: payload,
        dependsOn: dependency,
        initialDelay: online ? const Duration(seconds: 90) : Duration.zero);
    try {
      if (online) {
        final dio = ref.read(apiClientProvider);
        final r = await dio.post<dynamic>('/visits', data: payload,
            options: Options(headers: {'x-client-mutation-id': durableId}));
        if (r.statusCode != null && r.statusCode! < 300) {
          await durableQueue.discard(durableId);
          unawaited(ref.read(fieldDayControllerProvider.notifier).refresh());
          ref.invalidate(visitsListProvider);
          final visitId =
              (r.data is Map ? (r.data as Map)['id'] : null) as String?;
          // The field-day tracker holds the pending location evidence; the old
          // call drained a queue that was never filled.
          unawaited(ref.read(fieldDayTrackingServiceProvider).flush());
          unawaited(_submitSecondary(visitId));
          unawaited(_clearDetailingDraft());
          if (mounted) {
            showAppSnack(
                context, widget.plan ? 'Visit planned' : 'Visit logged');
            if (ref.read(permissionsProvider).valueOrNull?.canAi() == true) {
              await showModalBottomSheet<void>(
                context: context,
                useRootNavigator: true,
                isScrollControlled: true,
                useSafeArea: true,
                builder: (_) => VisitOutcomeAiSheet(
                  outcome: _outcome,
                  // `_doctor` is only populated for doctor visits, so `_doctor!`
                  // threw on every chemist, stockist and farm — *after* the visit
                  // had already been saved, so the rep saw a crash on work that
                  // had actually succeeded. The target is the client whatever its
                  // type, which is what this sheet is describing.
                  doctorName: _target?.name ?? _doctor?.name ?? 'this client',
                  notes: _notesCtrl.text.trim(),
                ),
              );
            }
            var orderSaved = false;
            if (_takeOrderAfterSubmit &&
                visitId != null &&
                _target != null &&
                mounted) {
              orderSaved = await openQuickCustomerOrder(
                context: context,
                ref: ref,
                customerType: _target!.type.wire,
                customerId: _target!.id,
                customerName: _target!.name,
                sourceVisitId: visitId,
              );
            }
            if (mounted) {
              _popScreen(VisitFlowResult(
                visitSaved: true,
                visitId: visitId,
                queuedOffline: false,
                orderSaved: orderSaved,
                orderKind: orderSaved
                    ? (_target!.type == VisitTargetType.stockist
                        ? 'primary'
                        : 'secondary')
                    : null,
              ));
            }
          }
          return;
        }
        throw DioException(requestOptions: r.requestOptions, response: r);
      }
    } catch (e) {
      // A check-in the company does not allow is final: queueing it offline
      // would only replay the same refusal later.
      final body = e is DioException ? e.response?.data : null;
      final code = body is Map ? body['error'] : null;
      if (code == 'outside_client_radius' || code == 'location_not_accurate') {
        await durableQueue.discard(durableId);
        if (mounted) {
          setState(() => _submitting = false);
          showAppSnack(context, (body as Map)['message'] as String? ?? 'Check-in not allowed here.', error: true);
        }
        return;
      }
      // fallthrough → enqueue offline
    }

    try {
      final queuedVisitId = durableId;
      unawaited(ref.read(fieldDayControllerProvider.notifier).refresh());
      ref.invalidate(visitsListProvider);
      unawaited(_clearDetailingDraft());
      if (mounted) {
        showAppSnack(context, 'Saved offline — will sync when online');
        var orderSaved = false;
        if (_takeOrderAfterSubmit && _target != null) {
          orderSaved = await openQuickCustomerOrder(
            context: context,
            ref: ref,
            customerType: _target!.type.wire,
            customerId: _target!.id,
            customerName: _target!.name,
            // The sync endpoint resolves this after the queued Visit has been
            // accepted. It also works when the dependent order is replayed in
            // a later sync batch.
            sourceVisitId: 'offline:$queuedVisitId',
          );
        }
        if (!mounted) return;
        _popScreen(VisitFlowResult(
          visitSaved: true,
          visitId: 'offline:$queuedVisitId',
          queuedOffline: true,
          orderSaved: orderSaved,
          orderKind: orderSaved
              ? (_target!.type == VisitTargetType.stockist
                  ? 'primary'
                  : 'secondary')
              : null,
        ));
      }
    } catch (e) {
      if (mounted) showAppSnack(context, 'Failed to save: $e', error: true);
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  /// Opens the client so the rep can move its pin; the edit goes to their
  /// manager for approval. Doctors and chemists have their own page; stockists
  /// and farms are edited from their list.
  void _openClientForPinCorrection(VisitTarget target) {
    final path = switch (target.type) {
      VisitTargetType.doctor => '/doctors/${target.id}',
      VisitTargetType.chemist => '/chemists/${target.id}',
      VisitTargetType.stockist => '/stockists',
      VisitTargetType.farm => '/farms',
    };
    unawaited(context.push(path));
  }

  Future<void> _submitSecondary(String? visitId) async {
    if (_doctor == null) return;
    final doctorId = _doctor!.id;
    final month = DateFormat('yyyy-MM').format(DateTime.now());
    await Future.wait([
      // The DCR sample trail is no longer posted here — it goes out inside the
      // visit payload, which the API already persists.
      // Doctor inventory balance — feeds carry suggestions on route planner
      ...(_rcpaItems.where((r) => _has(VisitStep.rcpa) && r.brand.isNotEmpty).map((r) => ref
          .read(rcpaApiProvider)
          .create(
            doctorId: doctorId,
            // A line captured during a visit is always a competitor read;
            // own-product entries come from the RCPA screen's product picker.
            source: RcpaSource.thirdParty,
            brand: r.brand,
            company: r.company,
            qtyPerMonth: r.qty,
            visitId: visitId,
          )
          .catchError((_) {}))),
      if (_has(VisitStep.prescription) && _prescription != null && _prescription!.productName.isNotEmpty)
        ref
            .read(prescriptionApiProvider)
            .create(
              doctorId: doctorId,
              productName: _prescription!.productName,
              level: _prescription!.level,
              month: month,
              visitId: visitId,
            )
            .catchError((_) => false),
    ]);
  }

  bool get _stepIsSkippable => _current.skippable;

  @override
  Widget build(BuildContext context) {
    // Rebuild when permissions load or change; the step list depends on them.
    ref.watch(permissionsProvider);
    final flow = _flow;
    if (_step >= flow.length) _step = flow.length - 1;
    return PopScope(
      canPop: _allowRoutePop,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) unawaited(_prev());
      },
      child: Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested Scaffold
      // resizing again subtracted the keyboard height a second time, leaving a
      // blank band that size between the content and the keyboard whenever a
      // field here was focused — the same fix visits_list_screen carries.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(
        title: Text(widget.plan ? 'Plan visit' : 'Log visit'),
        leading:
            IconButton(onPressed: _prev, icon: const Icon(Icons.arrow_back)),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
            child: PrStepIndicator(steps: [for (final s in flow) s.label], current: _step),
          ),
          Container(
            margin: const EdgeInsets.symmetric(
                horizontal: AppSpacing.lg, vertical: AppSpacing.sm),
            padding: const EdgeInsets.symmetric(
                horizontal: AppSpacing.md, vertical: AppSpacing.sm),
            decoration: BoxDecoration(
              color: (_lat != null && _lng != null)
                  ? AppColors.medicalGreenLight
                  : AppColors.warningLight,
              borderRadius: BorderRadius.circular(AppRadius.md),
              border: Border.all(
                color: (_lat != null && _lng != null)
                    ? AppColors.medicalGreen.withValues(alpha: 0.3)
                    : AppColors.warning.withValues(alpha: 0.3),
              ),
            ),
            child: Row(
              children: [
                Icon(
                  (_lat != null && _lng != null)
                      ? Icons.gps_fixed_rounded
                      : Icons.gps_not_fixed_rounded,
                  size: 16,
                  color: (_lat != null && _lng != null)
                      ? AppColors.medicalGreen
                      : AppColors.warning,
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    _capturingLocation
                        ? 'Acquiring high-precision GPS coordinates...'
                        : (_lat != null && _lng != null)
                            ? 'GPS Locked • Lat: ${_lat!.toStringAsFixed(4)}, Lng: ${_lng!.toStringAsFixed(4)} (Accuracy ~5m)'
                            : 'Waiting for GPS location check-in...',
                    style: AppTextStyles.labelSm.copyWith(
                      color: (_lat != null && _lng != null)
                          ? AppColors.medicalGreen
                          : AppColors.warning,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                if (_capturingLocation)
                  const SizedBox(
                    width: 14,
                    height: 14,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
              ],
            ),
          ),
          Expanded(
            child: PageView(
              controller: _pageCtrl,
              physics: const NeverScrollableScrollPhysics(),
              children: [
                _StepTarget(
                  type: _visitType,
                  selected: _target,
                  query: _doctorQuery,
                  onType: _onTypeChanged,
                  onQuery: (q) => setState(() => _doctorQuery = q),
                  onPick: _onTargetPicked,
                ),
                _StepDetails(
                  date: _date,
                  time: _time,
                  outcome: _outcome,
                  purpose: _purpose,
                  notes: _notesCtrl,
                  onDate: (d) {
                    setState(() {
                    if (DateUtils.dateOnly(_date) != DateUtils.dateOnly(d)) {
                      _samples.clear();
                      _detailings.clear();
                    }
                    _date = d;
                    });
                    unawaited(_restoreDetailingDraft());
                  },
                  onTime: (t) => setState(() => _time = t),
                  onOutcome: (o) => setState(() => _outcome = o),
                  onPurpose: (p) => setState(() => _purpose = p),
                  accompaniedBy: _accompaniedBy,
                  onAccompaniedBy: (c) => setState(() => _accompaniedBy = c),
                ),
                if (flow.contains(VisitStep.detailing))
                  VisitDetailingStep(
                    key: ValueKey('${_target?.type.wire ?? ''}:${_target?.id ?? ''}:${DateFormat('yyyy-MM-dd').format(_date)}'),
                    targetType: _target?.type.wire ?? _visitType.wire,
                    targetId: _target?.id ?? '',
                    date: _date,
                    items: _detailings,
                    onChanged: () { setState(() {}); unawaited(_persistDetailingDraft()); },
                  ),
                // Doctor-only steps, each only when the plan includes it.
                if (flow.contains(VisitStep.samples))
                  _StepSamples(
                    key: ValueKey(
                        '${_doctor?.id ?? ''}:${DateFormat('yyyy-MM-dd').format(_date)}'),
                    samples: _samples,
                    doctorId: _doctor?.id ?? '',
                    doctorName: _doctor?.name ?? '',
                    date: _date,
                    onChanged: () => setState(() {}),
                  ),
                if (flow.contains(VisitStep.rcpa)) ...[
                  _StepRcpa(
                    items: _rcpaItems,
                    onChanged: () => setState(() {}),
                  ),
                  _StepPrescription(
                    draft: _prescription,
                    onChanged: (d) => setState(() => _prescription = d),
                  ),
                ],
                _StepConfirm(
                  blockOutside: ref.watch(fieldDayConfigProvider).valueOrNull?.clientLocation.blockOutside ?? false,
                  target: _target,
                  date: _date,
                  time: _time,
                  outcome: _outcome,
                  purpose: _purpose,
                  notes: _notesCtrl,
                  lat: _lat,
                  lng: _lng,
                  capturingLocation: _capturingLocation,
                  sampleCount: _samples
                      .where((s) => s.productName.isNotEmpty && s.qty > 0)
                      .fold<int>(0, (sum, sample) => sum + sample.qty),
                  detailingCount: _detailings.where((item) => item.status == 'presented').length,
                  detailingSkipped: _detailings.where((item) => item.status == 'skipped').length,
                  rcpaCount: _rcpaItems.where((r) => r.brand.isNotEmpty).length,
                  hasPrescription:
                      _prescription?.productName.isNotEmpty ?? false,
                  onRefreshGps: _captureLocation,
                ),
              ],
            ),
          ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.lg),
              child: Row(
                children: [
                  if (_step > 0)
                    Expanded(
                      child: OutlinedButton(
                        onPressed: _submitting ? null : _prev,
                        child: const Text('Back'),
                      ),
                    ),
                  if (_step > 0) const SizedBox(width: AppSpacing.sm),
                  if (_stepIsSkippable)
                    Expanded(
                      child: TextButton(
                        onPressed: _submitting ? null : _skip,
                        child: const Text('Skip'),
                      ),
                    ),
                  if (_stepIsSkippable) const SizedBox(width: AppSpacing.sm),
                  if (_step == _steps - 1 && !widget.plan && _canOrder) ...[
                    Expanded(
                      flex: 2,
                      child: OutlinedButton(
                        onPressed: _submitting
                            ? null
                            : () {
                                setState(() => _takeOrderAfterSubmit = true);
                                _submit();
                              },
                        child: const Text('Submit & order'),
                      ),
                    ),
                    const SizedBox(width: AppSpacing.sm),
                  ],
                  Expanded(
                    flex: _step == 0 ? 1 : 2,
                    child: FilledButton(
                      onPressed: _submitting
                          ? null
                          : () {
                              _takeOrderAfterSubmit = false;
                              _next();
                            },
                      child: _submitting
                          ? const SizedBox(
                              height: 18,
                              width: 18,
                              child: CircularProgressIndicator(
                                  strokeWidth: 2, color: Colors.white))
                          : Text(_step == _steps - 1
                              ? (!widget.plan && (ref.watch(fieldDayConfigProvider).valueOrNull?.simplifiedStops ?? false)
                                  ? 'Save & complete' : 'Submit visit') : 'Next'),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
      ),
    );
  }
}

// ── Step 0 — Doctor ───────────────────────────────────────────────────────────

IconData _iconForTargetType(VisitTargetType type) => switch (type) {
      VisitTargetType.doctor => Icons.medical_services_outlined,
      VisitTargetType.chemist => Icons.local_pharmacy_outlined,
      VisitTargetType.stockist => Icons.store_outlined,
      VisitTargetType.farm => Icons.agriculture_outlined,
    };

/// Pick what was visited: a doctor, chemist, stockist or farm.
///
/// Previously this step searched doctors only, so three of the four visit
/// types the API supports could not be logged from the field.
class _StepTarget extends ConsumerWidget {
  const _StepTarget({
    required this.type,
    required this.selected,
    required this.query,
    required this.onType,
    required this.onQuery,
    required this.onPick,
  });

  final VisitTargetType type;
  final VisitTarget? selected;
  final String query;
  final ValueChanged<VisitTargetType> onType;
  final ValueChanged<String> onQuery;
  final ValueChanged<VisitTarget> onPick;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final results =
        ref.watch(visitTargetsProvider(VisitTargetQuery(type, query)));
    final noun = type.label.toLowerCase();

    return Padding(
      padding: const EdgeInsets.all(AppSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Who did you visit?', style: AppTextStyles.headingLg),
          const SizedBox(height: AppSpacing.md),
          SizedBox(
            height: 40,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                for (final option in VisitTargetType.values)
                  Padding(
                    padding: const EdgeInsets.only(right: AppSpacing.sm),
                    child: ChoiceChip(
                      avatar: Icon(_iconForTargetType(option), size: 16),
                      label: Text(option.label),
                      selected: option == type,
                      onSelected: (_) => onType(option),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          TextField(
            decoration: InputDecoration(
              labelText: 'Search ${noun}s',
              prefixIcon: const Icon(Icons.search),
            ),
            onChanged: onQuery,
          ),
          const SizedBox(height: AppSpacing.md),
          Expanded(
            child: results.when(
              loading: () => const Center(child: CircularProgressIndicator()),
              error: (e, _) => Center(child: Text('Error: $e')),
              data: (rows) {
                if (rows.isEmpty) {
                  return Center(child: Text('No ${noun}s found'));
                }
                return ListView.separated(
                  itemCount: rows.length,
                  separatorBuilder: (_, __) => const Divider(height: 1),
                  itemBuilder: (_, i) {
                    final row = rows[i];
                    final isSel = selected?.id == row.id;
                    return ListTile(
                      title: Text(row.name),
                      subtitle:
                          row.subtitle == null ? null : Text(row.subtitle!),
                      trailing: isSel
                          ? const Icon(Icons.check_circle,
                              color: AppColors.brand500)
                          : null,
                      selectedTileColor: AppColors.brand50,
                      selected: isSel,
                      shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(AppRadius.md)),
                      onTap: () => onPick(row),
                    );
                  },
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

// ── Step 1 — Details ──────────────────────────────────────────────────────────

/// Searchable list of teammates for the joint-working field.
class _ColleaguePicker extends StatefulWidget {
  const _ColleaguePicker({required this.colleagues});
  final List<Colleague> colleagues;

  @override
  State<_ColleaguePicker> createState() => _ColleaguePickerState();
}

class _ColleaguePickerState extends State<_ColleaguePicker> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final needle = _query.trim().toLowerCase();
    final matches = needle.isEmpty
        ? widget.colleagues
        : widget.colleagues
            .where((c) => c.name.toLowerCase().contains(needle))
            .toList();

    return Padding(
      padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
          sheetBottomInset(context)),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Who accompanied you?', style: AppTextStyles.headingLg),
          const SizedBox(height: AppSpacing.md),
          TextField(
            autofocus: true,
            decoration: const InputDecoration(
              labelText: 'Search teammates',
              prefixIcon: Icon(Icons.search),
            ),
            onChanged: (v) => setState(() => _query = v),
          ),
          const SizedBox(height: AppSpacing.sm),
          Flexible(
            child: matches.isEmpty
                ? const Padding(
                    padding: EdgeInsets.all(AppSpacing.lg),
                    child: Text('No teammates match that name.'),
                  )
                : ListView.separated(
                    shrinkWrap: true,
                    itemCount: matches.length,
                    separatorBuilder: (_, __) => const Divider(height: 1),
                    itemBuilder: (_, i) {
                      final c = matches[i];
                      return ListTile(
                        title: Text(c.name),
                        subtitle: c.role.isEmpty ? null : Text(c.role),
                        onTap: () => Navigator.of(context).pop(c),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}

class _StepDetails extends ConsumerWidget {
  const _StepDetails({
    required this.date,
    required this.time,
    required this.outcome,
    required this.purpose,
    required this.notes,
    required this.onDate,
    required this.onTime,
    required this.onOutcome,
    required this.onPurpose,
    required this.accompaniedBy,
    required this.onAccompaniedBy,
  });

  /// Joint working — the manager or colleague who came along. The API has
  /// always accepted `accompaniedById` and web renders it on the visit detail
  /// as "Joint working", but nothing anywhere could set it.
  final Colleague? accompaniedBy;
  final ValueChanged<Colleague?> onAccompaniedBy;

  final DateTime date;
  final TimeOfDay time;
  final String outcome;
  final String purpose;
  final TextEditingController notes;
  final ValueChanged<DateTime> onDate;
  final ValueChanged<TimeOfDay> onTime;
  final ValueChanged<String> onOutcome;
  final ValueChanged<String> onPurpose;

  static const _emojiOutcomes = [
    ('😡', 'negative', 'Poor'),
    ('😐', 'neutral', 'Okay'),
    ('😊', 'positive', 'Good'),
    ('😁', 'very_positive', 'Great'),
  ];

  static const _purposes = [
    ('promotion', Icons.campaign_outlined, 'Promotion'),
    ('follow_up', Icons.reply_outlined, 'Follow-up'),
    ('cme', Icons.school_outlined, 'CME'),
    ('emergency', Icons.emergency_outlined, 'Emergency'),
  ];

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return ListView(
      padding: const EdgeInsets.all(AppSpacing.lg),
      children: [
        const Text('Visit details', style: AppTextStyles.headingLg),
        const SizedBox(height: AppSpacing.lg),
        // Date + Time
        Row(
          children: [
            Expanded(
              child: Card(
                child: ListTile(
                  dense: true,
                  leading: const Icon(Icons.calendar_today_outlined, size: 18),
                  title: Text(DateFormat('d MMM yy').format(date)),
                  onTap: () async {
                    final picked = await showDatePicker(
                      context: context,
                      initialDate: date,
                      firstDate:
                          DateTime.now().subtract(const Duration(days: 30)),
                      lastDate: DateTime.now(),
                    );
                    if (picked != null) onDate(picked);
                  },
                ),
              ),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Card(
                child: ListTile(
                  dense: true,
                  leading: const Icon(Icons.schedule, size: 18),
                  title: Text(time.format(context)),
                  onTap: () async {
                    final picked = await showTimePicker(
                        context: context, initialTime: time);
                    if (picked != null) onTime(picked);
                  },
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: AppSpacing.lg),
        // Feedback emojis
        Text('How did it go?',
            style: AppTextStyles.headingSm.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: AppSpacing.sm),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceAround,
          children: _emojiOutcomes.map((e) {
            final selected = outcome == e.$2;
            return GestureDetector(
              onTap: () => onOutcome(e.$2),
              child: AnimatedContainer(
                duration: AppMotion.fast,
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: selected ? AppColors.brand50 : Colors.transparent,
                  borderRadius: BorderRadius.circular(AppRadius.md),
                  border: Border.all(
                    color: selected ? AppColors.brand500 : Colors.transparent,
                    width: 1.5,
                  ),
                ),
                child: Column(
                  children: [
                    Text(e.$1, style: TextStyle(fontSize: selected ? 30 : 26)),
                    const SizedBox(height: 2),
                    Text(e.$3,
                        style: AppTextStyles.labelSm.copyWith(
                          color: selected
                              ? AppColors.brand500
                              : Theme.of(context).colorScheme.onSurfaceVariant,
                          fontWeight:
                              selected ? FontWeight.w700 : FontWeight.w500,
                        )),
                  ],
                ),
              ).animate(target: selected ? 1 : 0).scale(
                  begin: const Offset(1, 1), end: const Offset(1.06, 1.06)),
            );
          }).toList(),
        ),
        const SizedBox(height: AppSpacing.lg),
        // Purpose chips
        Text('Visit purpose',
            style: AppTextStyles.headingSm.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: AppSpacing.sm),
        Wrap(
          spacing: AppSpacing.sm,
          runSpacing: AppSpacing.xs,
          children: _purposes.map((p) {
            final sel = purpose == p.$1;
            return FilterChip(
              avatar:
                  Icon(p.$2, size: 14, color: sel ? AppColors.brand500 : null),
              label: Text(p.$3),
              selected: sel,
              onSelected: (_) => onPurpose(p.$1),
              selectedColor: AppColors.brand50,
              labelStyle: TextStyle(
                  color: sel ? AppColors.brand500 : null,
                  fontWeight: sel ? FontWeight.w600 : null),
            );
          }).toList(),
        ),
        const SizedBox(height: AppSpacing.lg),
        // Notes
        TextField(
          controller: notes,
          maxLines: 4,
          decoration: const InputDecoration(
            labelText: 'Notes',
            hintText: 'Discussion, samples shared, next steps…',
            alignLabelWithHint: true,
          ),
        ),
        const SizedBox(height: AppSpacing.lg),
        // Joint working. Optional — most visits are solo, so this stays a
        // single tile rather than a field that demands attention.
        ref.watch(colleaguesProvider).when(
              loading: () => const SizedBox.shrink(),
              // A failure here must not block logging the visit.
              error: (_, __) => const SizedBox.shrink(),
              data: (colleagues) => ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.group_outlined),
                title:
                    const Text('Joint working', style: AppTextStyles.labelMd),
                subtitle: Text(accompaniedBy?.name ?? 'Visited alone'),
                trailing: accompaniedBy == null
                    ? const Icon(Icons.chevron_right)
                    : IconButton(
                        tooltip: 'Clear',
                        icon: const Icon(Icons.close),
                        onPressed: () => onAccompaniedBy(null),
                      ),
                onTap: colleagues.isEmpty
                    ? null
                    : () async {
                        final picked = await showModalBottomSheet<Colleague>(
                          context: context,
                          useRootNavigator: true,
                          isScrollControlled: true,
                          useSafeArea: true,
                          builder: (_) =>
                              _ColleaguePicker(colleagues: colleagues),
                        );
                        if (picked != null) onAccompaniedBy(picked);
                      },
              ),
            ),
      ],
    );
  }
}

// ── Step 2 — Samples ──────────────────────────────────────────────────────────

class _StepSamples extends ConsumerStatefulWidget {
  const _StepSamples({
    super.key,
    required this.samples,
    required this.doctorId,
    required this.doctorName,
    required this.date,
    required this.onChanged,
  });
  final List<_SampleDraft> samples;
  final String doctorId;
  final String doctorName;
  final DateTime date;
  final VoidCallback onChanged;

  @override
  ConsumerState<_StepSamples> createState() => _StepSamplesState();
}

class _StepSamplesState extends ConsumerState<_StepSamples>
    with WidgetsBindingObserver {
  final _searchCtrl = TextEditingController();
  bool _showSearch = false;
  bool _planSeeded = false;
  String? _availabilitySignature;

  ({DateTime date, String? doctorId}) get _availabilityKey => (
        date: widget.date,
        doctorId: widget.doctorId,
      );

  VisitSamplePlanKey get _planKey =>
      (date: widget.date, doctorId: widget.doctorId);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      ref.invalidate(sampleAvailabilityProvider(_availabilityKey));
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _searchCtrl.dispose();
    super.dispose();
  }

  void _pickProduct(SampleShelfProduct shelfProduct) {
    final p = ProductSummary(
      units:shelfProduct.units,
      id: shelfProduct.productId,
      name: shelfProduct.productName,
      category: 'Free sample',
      stock: shelfProduct.available,
    );
    // If the same product was already added, just increment qty
    final existing = widget.samples.firstWhere(
      (s) => s.product?.id == p.id,
      orElse: () => _SampleDraft(),
    );
    if (existing.product != null) {
      if (existing.qty < existing.maxAvailable) existing.qty++;
    } else {
      widget.samples.add(_SampleDraft()
        ..product = p
        ..territoryAvailable = shelfProduct.available);
    }
    setState(() {
      _showSearch = false;
      _searchCtrl.clear();
    });
    widget.onChanged();
  }

  void _seedPlannedSamples(List<PlannedSample> plans) {
    if (_planSeeded) return;
    _planSeeded = true;
    if (plans.isEmpty) return;
    final grouped = <String, ({String name, int quantity, ProductUnits units})>{};
    for (final plan in plans) {
      final current = grouped[plan.productId];
      grouped[plan.productId] = (
        units:plan.units,
        name: plan.productName,
        quantity: (current?.quantity ?? 0) + plan.plannedQty,
      );
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      setState(() {
        for (final entry in grouped.entries) {
          final existing = widget.samples
              .where((sample) => sample.productId == entry.key)
              .firstOrNull;
          if (existing != null) {
            existing.plannedQty = entry.value.quantity;
            if (existing.qty == 0) existing.qty = entry.value.quantity;
            continue;
          }
          widget.samples.add(_SampleDraft()
            ..product = ProductSummary(
              units:entry.value.units,
              id: entry.key,
              name: entry.value.name,
              category: 'Free sample',
              stock: entry.value.quantity,
            )
            ..plannedQty = entry.value.quantity
            ..qty = entry.value.quantity);
        }
        // Availability may have arrived before the plan. Re-apply the same
        // shelf snapshot to these newly-created rows on the next build.
        _availabilitySignature = null;
      });
      widget.onChanged();
    });
  }

  void _applyAvailability(SampleAvailability availability) {
    final signature = availability.products
        .map((product) => '${product.productId}:${product.available}')
        .join('|');
    if (_availabilitySignature == signature) return;
    _availabilitySignature = signature;
    final availableByProduct = {
      for (final product in availability.products)
        product.productId: product.available,
    };
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      setState(() {
        for (final sample in widget.samples) {
          sample.territoryAvailable = availableByProduct[sample.productId] ?? 0;
        }
      });
      widget.onChanged();
    });
  }

  @override
  Widget build(BuildContext context) {
    final query = _searchCtrl.text.trim().toLowerCase();
    final availabilityAsync = ref.watch(
      sampleAvailabilityProvider(_availabilityKey),
    );
    final plansAsync = ref.watch(visitSamplePlansProvider(_planKey));
    if (plansAsync.hasValue) {
      _seedPlannedSamples(plansAsync.value ?? const []);
    }
    if (availabilityAsync.hasValue) {
      _applyAvailability(availabilityAsync.value!);
    }
    final selectedIds = widget.samples.map((s) => s.product?.id ?? '').toSet();
    final planned = widget.samples.where((sample) => sample.isPlanned).toList();

    return ListView(
      padding: const EdgeInsets.all(AppSpacing.lg),
      children: [
        const Text('Issue samples', style: AppTextStyles.headingLg),
        if (widget.doctorName.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Text(
              'For ${widget.doctorName}',
              style: AppTextStyles.bodySm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
          ),

        // Info tip
        Padding(
          padding: const EdgeInsets.only(top: AppSpacing.sm),
          child: Container(
            padding: const EdgeInsets.symmetric(
                horizontal: AppSpacing.sm, vertical: AppSpacing.xs),
            decoration: BoxDecoration(
              color: AppColors.brand50,
              borderRadius: BorderRadius.circular(AppRadius.sm),
            ),
            child: Row(
              children: [
                const Icon(Icons.lightbulb_outline,
                    size: 14, color: AppColors.brand500),
                const SizedBox(width: AppSpacing.xs),
                Expanded(
                  child: Text(
                    planned.isEmpty
                        ? 'Record only samples actually handed over during this visit.'
                        : 'Planned quantities are prefilled. Confirm the actual quantity given; reduce it to 0 when none was handed over.',
                    style: AppTextStyles.labelSm
                        .copyWith(color: AppColors.brand500),
                  ),
                ),
              ],
            ),
          ),
        ),

        const SizedBox(height: AppSpacing.md),

        if (plansAsync.isLoading && widget.samples.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: AppSpacing.md),
            child: Center(child: CircularProgressIndicator()),
          )
        else if (widget.samples.isEmpty && !_showSearch)
          Container(
            margin: const EdgeInsets.only(bottom: AppSpacing.sm),
            padding: const EdgeInsets.all(AppSpacing.md),
            decoration: BoxDecoration(
              border: Border.all(
                  color: Theme.of(context).colorScheme.outlineVariant),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Text(
              plansAsync.hasError
                  ? 'The planned samples could not be loaded. You can still record the actual handover below.'
                  : 'No samples were planned for this doctor. Add a product only if an additional sample was actually handed over.',
              style: AppTextStyles.bodySm.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant,
              ),
              textAlign: TextAlign.center,
            ),
          ),

        // Selected samples
        ...widget.samples.asMap().entries.map((entry) => _SampleRow(
              draft: entry.value,
              maxAvailable: entry.value.maxAvailable,
              onRemove: entry.value.isPlanned
                  ? null
                  : () {
                      widget.samples.removeAt(entry.key);
                      setState(() {});
                      widget.onChanged();
                    },
              onChanged: () {
                setState(() {});
                widget.onChanged();
              },
            )),

        const SizedBox(height: AppSpacing.sm),

        // Product search panel
        if (_showSearch) ...[
          TextField(
            controller: _searchCtrl,
            autofocus: true,
            decoration: InputDecoration(
              hintText: 'Search products…',
              prefixIcon: const Icon(Icons.search, size: 18),
              suffixIcon: IconButton(
                icon: const Icon(Icons.close, size: 18),
                onPressed: () => setState(() {
                  _showSearch = false;
                  _searchCtrl.clear();
                }),
              ),
            ),
            onChanged: (_) => setState(() {}),
          ),
          const SizedBox(height: AppSpacing.xs),
          availabilityAsync.when(
            loading: () => const Padding(
              padding: EdgeInsets.symmetric(vertical: AppSpacing.md),
              child: Center(
                  child: Column(
                children: [
                  CircularProgressIndicator(),
                  SizedBox(height: 8),
                  Text('Checking your Headquarter shelf…')
                ],
              )),
            ),
            error: (e, _) => Padding(
              padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
              child: Column(children: [
                const Text('Could not check your Headquarter stock.',
                    style: TextStyle(color: AppColors.danger)),
                TextButton.icon(
                  onPressed: () => ref
                      .invalidate(sampleAvailabilityProvider(_availabilityKey)),
                  icon: const Icon(Icons.refresh),
                  label: const Text('Retry'),
                ),
              ]),
            ),
            data: (availability) {
              final visible = availability.products
                  .where((p) => p.available > 0)
                  .where((p) => !selectedIds.contains(p.productId))
                  .where((p) =>
                      query.isEmpty ||
                      p.productName.toLowerCase().contains(query))
                  .take(12)
                  .toList();
              if (visible.isEmpty) {
                return Padding(
                  padding: const EdgeInsets.symmetric(vertical: AppSpacing.md),
                  child: Center(
                    child: Text(
                      availability.message ??
                          'No usable free-sample stock is available on this Headquarter shelf.',
                      style: TextStyle(
                          color:
                              Theme.of(context).colorScheme.onSurfaceVariant),
                      textAlign: TextAlign.center,
                    ),
                  ),
                );
              }
              return Column(
                children: visible
                    .map((p) => ListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          leading: const Icon(Icons.science_outlined,
                              size: 18, color: AppColors.brand500),
                          title:
                              Text(p.productName, style: AppTextStyles.bodyMd),
                          subtitle: Text(
                            '${p.units.quantity(p.available)} available for additional issue · ${p.units.quantity(p.reserved)} reserved for plans',
                            style: AppTextStyles.labelSm,
                          ),
                          trailing: const Icon(Icons.add_circle_outline),
                          onTap: () => _pickProduct(p),
                        ))
                    .toList(),
              );
            },
          ),
          const SizedBox(height: AppSpacing.sm),
        ],

        FilledButton.icon(
          onPressed: () => setState(() => _showSearch = true),
          icon: const Icon(Icons.add),
          label: Text(
              widget.samples.isEmpty ? 'Add sample' : 'Add additional sample'),
        ),

        const SizedBox(height: AppSpacing.md),
      ],
    );
  }
}

class _SampleRow extends StatelessWidget {
  const _SampleRow(
      {required this.draft,
      required this.maxAvailable,
      required this.onRemove,
      required this.onChanged});
  final _SampleDraft draft;
  final int maxAvailable;
  final VoidCallback? onRemove;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    return Card(
      margin: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: Padding(
        padding: const EdgeInsets.symmetric(
            horizontal: AppSpacing.md, vertical: AppSpacing.sm),
        child: Row(
          children: [
            const Icon(Icons.science_outlined,
                size: 16, color: AppColors.brand500),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    draft.productName.isNotEmpty ? draft.productName : '—',
                    style: AppTextStyles.bodyMd,
                  ),
                  if (draft.product != null)
                    Text(
                      draft.isPlanned
                          ? 'Planned ${draft.product!.units.quantity(draft.plannedQty)} · ${draft.product!.units.quantity(draft.territoryAvailable)} more available · Given ${draft.product!.units.quantity(draft.qty)}'
                          : 'Additional sample · ${draft.product!.units.quantity(maxAvailable)} available · Given ${draft.product!.units.quantity(draft.qty)}',
                      style: AppTextStyles.labelSm.copyWith(
                          color:
                              Theme.of(context).colorScheme.onSurfaceVariant),
                    ),
                ],
              ),
            ),
            _QtyControl(
              qty: draft.qty,
              canIncrement: draft.qty < maxAvailable,
              onDec: () {
                final minimum = draft.isPlanned ? 0 : 1;
                if (draft.qty > minimum) {
                  draft.qty--;
                  onChanged();
                }
              },
              onInc: () {
                if (draft.qty < maxAvailable) {
                  draft.qty++;
                  onChanged();
                }
              },
            ),
            if (onRemove != null)
              IconButton(
                tooltip: 'Remove additional sample',
                icon: const Icon(Icons.remove_circle_outline,
                    color: AppColors.danger, size: 20),
                onPressed: onRemove,
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(),
              ),
          ],
        ),
      ),
    );
  }
}

class _QtyControl extends StatelessWidget {
  const _QtyControl(
      {required this.qty,
      required this.canIncrement,
      required this.onDec,
      required this.onInc});
  final int qty;
  final bool canIncrement;
  final VoidCallback onDec;
  final VoidCallback onInc;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        IconButton(
            onPressed: onDec,
            icon: const Icon(Icons.remove, size: 16),
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints()),
        SizedBox(
          width: 28,
          child: Text('$qty',
              textAlign: TextAlign.center, style: AppTextStyles.headingSm),
        ),
        IconButton(
            onPressed: canIncrement ? onInc : null,
            icon: const Icon(Icons.add, size: 16),
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints()),
      ],
    );
  }
}

// ── Step 3 — RCPA ─────────────────────────────────────────────────────────────

class _StepRcpa extends StatelessWidget {
  const _StepRcpa({required this.items, required this.onChanged});
  final List<_RcpaDraft> items;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(AppSpacing.lg),
      children: [
        const Text('Competitor tracking', style: AppTextStyles.headingLg),
        Text('Record competitor prescriptions observed at this doctor.',
            style: AppTextStyles.bodySm.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: AppSpacing.md),
        ...items.asMap().entries.map((e) => _RcpaRow(
              draft: e.value,
              onRemove: () {
                items.removeAt(e.key);
                onChanged();
              },
              onChanged: onChanged,
            )),
        const SizedBox(height: AppSpacing.sm),
        OutlinedButton.icon(
          onPressed: () {
            items.add(_RcpaDraft());
            onChanged();
          },
          icon: const Icon(Icons.add),
          label: const Text('Add competitor'),
        ),
        if (items.isEmpty) ...[
          const SizedBox(height: AppSpacing.md),
          Text(
            'No competitors to log? Tap Skip to continue.',
            style: AppTextStyles.bodySm.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant),
            textAlign: TextAlign.center,
          ),
        ],
      ],
    );
  }
}

class _RcpaRow extends StatelessWidget {
  const _RcpaRow(
      {required this.draft, required this.onRemove, required this.onChanged});
  final _RcpaDraft draft;
  final VoidCallback onRemove;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    return Card(
      margin: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          children: [
            Row(
              children: [
                Expanded(
                  child: TextField(
                    decoration: const InputDecoration(
                        labelText: 'Brand', isDense: true),
                    onChanged: (v) {
                      draft.brand = v;
                      onChanged();
                    },
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: TextField(
                    decoration: const InputDecoration(
                        labelText: 'Company', isDense: true),
                    onChanged: (v) {
                      draft.company = v;
                      onChanged();
                    },
                  ),
                ),
                const SizedBox(width: AppSpacing.xs),
                IconButton(
                  icon: const Icon(Icons.remove_circle_outline,
                      color: AppColors.danger, size: 20),
                  onPressed: onRemove,
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints(),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Text('Qty/month: ${draft.qty}', style: AppTextStyles.bodySm),
                Expanded(
                  child: Slider(
                    value: draft.qty.toDouble(),
                    min: 0,
                    max: 100,
                    divisions: 20,
                    onChanged: (v) {
                      draft.qty = v.round();
                      onChanged();
                    },
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

// ── Step 4 — Prescription Intent ──────────────────────────────────────────────

class _StepPrescription extends StatelessWidget {
  const _StepPrescription({required this.draft, required this.onChanged});
  final _PrescriptionDraft? draft;
  final ValueChanged<_PrescriptionDraft> onChanged;

  @override
  Widget build(BuildContext context) {
    final d = draft ?? _PrescriptionDraft();
    return ListView(
      padding: const EdgeInsets.all(AppSpacing.lg),
      children: [
        const Text('Prescription intent', style: AppTextStyles.headingLg),
        Text('Did the doctor indicate prescribing intent for any product?',
            style: AppTextStyles.bodySm.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: AppSpacing.lg),
        TextField(
          decoration: const InputDecoration(
            labelText: 'Product / brand name',
            hintText: 'Leave blank to skip',
            prefixIcon: Icon(Icons.medication_outlined),
          ),
          textCapitalization: TextCapitalization.words,
          onChanged: (v) {
            d.productName = v;
            onChanged(d);
          },
        ),
        const SizedBox(height: AppSpacing.lg),
        const Text('Intent level', style: AppTextStyles.headingSm),
        const SizedBox(height: AppSpacing.sm),
        SegmentedButton<IntentLevel>(
          segments: const [
            ButtonSegment(value: IntentLevel.maybe, label: Text('Maybe')),
            ButtonSegment(value: IntentLevel.likely, label: Text('Likely')),
            ButtonSegment(value: IntentLevel.definite, label: Text('Definite')),
          ],
          selected: {d.level},
          onSelectionChanged: (s) {
            d.level = s.first;
            onChanged(d);
          },
        ),
        const SizedBox(height: AppSpacing.xl),
        Container(
          padding: const EdgeInsets.all(AppSpacing.md),
          decoration: BoxDecoration(
            color: AppColors.brand50,
            borderRadius: BorderRadius.circular(AppRadius.md),
          ),
          child: Row(
            children: [
              const Icon(Icons.info_outline,
                  size: 16, color: AppColors.brand500),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Text(
                  'You can also capture prescription via OCR in the Prescription Intent screen for more detail.',
                  style:
                      AppTextStyles.labelSm.copyWith(color: AppColors.brand500),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

// ── Step 5 — Confirm ──────────────────────────────────────────────────────────

class _StepConfirm extends StatelessWidget {
  const _StepConfirm({
    required this.target,
    required this.date,
    required this.time,
    required this.outcome,
    required this.purpose,
    required this.notes,
    required this.lat,
    required this.lng,
    required this.capturingLocation,
    required this.sampleCount,
    required this.detailingCount,
    required this.detailingSkipped,
    required this.rcpaCount,
    required this.hasPrescription,
    required this.onRefreshGps,
    this.blockOutside = false,
  });

  final VisitTarget? target;
  final bool blockOutside;
  final DateTime date;
  final TimeOfDay time;
  final String outcome;
  final String purpose;
  final TextEditingController notes;
  final double? lat;
  final double? lng;
  final bool capturingLocation;
  final int sampleCount;
  final int detailingCount;
  final int detailingSkipped;
  final int rcpaCount;
  final bool hasPrescription;
  final VoidCallback onRefreshGps;

  @override
  Widget build(BuildContext context) {
    final dt =
        DateTime(date.year, date.month, date.day, time.hour, time.minute);
    final hasGps = lat != null && lng != null;
    final outside = hasGps &&
        target?.latitude != null &&
        target?.longitude != null &&
        GeofenceValidator.haversineMeters(lat!, lng!, target!.latitude!, target!.longitude!) >
            (target?.geofenceRadiusMeters ?? 300);

    return ListView(
      padding: const EdgeInsets.all(AppSpacing.lg),
      children: [
        const Text('Confirm & submit', style: AppTextStyles.headingLg),
        const SizedBox(height: AppSpacing.lg),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                _kv(context, target?.type.label ?? 'Doctor',
                    target?.name ?? '—'),
                _kv(context, 'When',
                    DateFormat('EEE, d MMM · h:mm a').format(dt)),
                _kv(context, 'Outcome', outcome.replaceAll('_', ' ')),
                _kv(context, 'Purpose', purpose.replaceAll('_', ' ')),
                if (notes.text.isNotEmpty) _kv(context, 'Notes', notes.text),
              ],
            ),
          ),
        ),
        const SizedBox(height: AppSpacing.md),
        // GPS row
        Card(
          child: ListTile(
            leading: Icon(
              hasGps ? Icons.gps_fixed : Icons.gps_off,
              color: hasGps
                  ? (outside ? AppColors.warning : AppColors.success)
                  : Theme.of(context).colorScheme.onSurfaceVariant,
            ),
            title: Text(hasGps
                ? '${lat!.toStringAsFixed(4)}, ${lng!.toStringAsFixed(4)}'
                : 'GPS not captured'),
            subtitle: Text(hasGps
                ? GeofenceValidator.confirmLabel(
                    repLat: lat!,
                    repLng: lng!,
                    clinicLat: target?.latitude,
                    clinicLng: target?.longitude,
                    radiusMeters: (target?.geofenceRadiusMeters ?? 300).toDouble(),
                    blocking: blockOutside)
                : 'Tap to capture',
                style: TextStyle(
                    fontSize: 12,
                    color: Theme.of(context).colorScheme.onSurfaceVariant)),
            trailing: capturingLocation
                ? const SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.my_location, size: 18),
            onTap: capturingLocation ? null : onRefreshGps,
          ),
        ),
        if (sampleCount > 0 || detailingCount > 0 || detailingSkipped > 0 || rcpaCount > 0 || hasPrescription) ...[
          const SizedBox(height: AppSpacing.md),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(AppSpacing.md),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('Additional data', style: AppTextStyles.headingSm),
                  const SizedBox(height: AppSpacing.sm),
                  if (sampleCount > 0)
                    _AdditionalRow(
                        icon: Icons.science_outlined,
                        label: '$sampleCount sample unit${sampleCount == 1 ? '' : 's'}',
                        color: AppColors.success),
                  if (detailingCount > 0)
                    _AdditionalRow(icon: Icons.slideshow_outlined,
                      label: '$detailingCount e-detailing presented', color: AppColors.brand500),
                  if (detailingSkipped > 0)
                    _AdditionalRow(icon: Icons.skip_next_outlined,
                      label: '$detailingSkipped planned material skipped', color: AppColors.warning),
                  if (rcpaCount > 0)
                    _AdditionalRow(
                        icon: Icons.local_pharmacy_outlined,
                        label: '$rcpaCount RCPA entry(s)',
                        color: AppColors.warning),
                  if (hasPrescription)
                    const _AdditionalRow(
                        icon: Icons.medication_outlined,
                        label: 'Prescription intent captured',
                        color: AppColors.brand500),
                ],
              ),
            ),
          ),
        ],
      ],
    );
  }

  Widget _kv(BuildContext context, String k, String v) => Padding(
        padding: const EdgeInsets.only(bottom: AppSpacing.sm),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(
                width: 72,
                child: Text(k,
                    style: AppTextStyles.labelMd.copyWith(
                        color:
                            Theme.of(context).colorScheme.onSurfaceVariant))),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
                child: Text(v,
                    style: AppTextStyles.bodyMd
                        .copyWith(fontWeight: FontWeight.w600))),
          ],
        ),
      );
}

class _AdditionalRow extends StatelessWidget {
  const _AdditionalRow(
      {required this.icon, required this.label, required this.color});
  final IconData icon;
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.xs),
      child: Row(
        children: [
          Icon(icon, size: 16, color: color),
          const SizedBox(width: AppSpacing.sm),
          Text(label, style: AppTextStyles.bodyMd),
        ],
      ),
    );
  }
}
