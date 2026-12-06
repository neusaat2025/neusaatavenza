import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/coverage_api.dart';
import '../../core/api/tour_plan_api.dart';
import '../../core/api/visits_api.dart';
import '../../core/theme/tokens.dart';
import '../auth/auth_notifier.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/section_header.dart';
import '../../shared/widgets/skeleton.dart';
import 'day_editor_sheet.dart';
import 'plan_review_sheet.dart';
import 'tour_calendar.dart';
import '../../core/api/samples_api.dart';

String _monthKey(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}';

String _shiftMonth(String month, int delta) {
  final parts = month.split('-');
  final y = int.tryParse(parts.first) ?? DateTime.now().year;
  final m = parts.length > 1 ? (int.tryParse(parts[1]) ?? 1) : 1;
  return _monthKey(DateTime(y, m + delta, 1));
}

class TourPlanScreen extends ConsumerStatefulWidget {
  const TourPlanScreen({this.initialMonth, this.planToOpen, super.key});

  final String? initialMonth;
  final String? planToOpen;

  @override
  ConsumerState<TourPlanScreen> createState() => _TourPlanScreenState();
}

class _TourPlanScreenState extends ConsumerState<TourPlanScreen> {
  late String _month = widget.initialMonth ?? _monthKey(DateTime.now());
  List<TourPlanDay> _days = [];
  bool _dirty = false;

  /// Days whose sample draft has already been merged from the server.
  ///
  /// Explicit rather than inferred from "the day has no lines", because a
  /// cleared day looks identical to an unmerged one and would be refilled.
  final Set<String> _hydratedDays = {};
  bool _busy = false;
  String? _planId;
  int? _planVersion;
  bool _deleteConfirm = false;
  bool _revisionOpen = false;
  final Set<String> _approvedDayKeys = {};
  final Set<String> _addedDayDraftKeys = {};
  String? _editingAmendmentId;
  final _revisionNote = TextEditingController();
  String? _openedDeepLinkPlan;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _openDeepLinkedPlan());
  }

  @override
  void didUpdateWidget(covariant TourPlanScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.initialMonth != null && widget.initialMonth != _month && !_dirty) {
      _setMonth(widget.initialMonth!);
    }
    if (widget.planToOpen != oldWidget.planToOpen) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _openDeepLinkedPlan());
    }
  }

  Future<void> _openDeepLinkedPlan() async {
    final id = widget.planToOpen;
    if (!mounted || id == null || id.isEmpty || _openedDeepLinkPlan == id) return;
    _openedDeepLinkPlan = id;
    // Managers need the exact review sheet. Reps remain on their refreshed
    // month view, where their own latest version is merged without exposing
    // approval actions for their plan.
    if (_isManager) await _openTeamPlan(id, (_) => 'Doctor');
  }

  @override
  void dispose() {
    _revisionNote.dispose();
    super.dispose();
  }

  /// Whether to show the team-facing sections.
  ///
  /// Gated on role, not on `tour_plan: write`, because the default matrix
  /// gives *every* MR write on tour_plan — they write their own plan. Web's
  /// `can("tour_plan", "write")` check is therefore true for reps too, so a
  /// rep there fires a `/tour-plan/pending` request that 403s by design and
  /// gets a "Team plans" panel listing their own plan back to them. The
  /// endpoints are `requireRole(["manager","admin","super_admin"])`, so that
  /// is the honest gate.
  bool get _isManager {
    final role = ref.watch(authNotifierProvider).valueOrNull?.user?.role;
    return role == 'manager' || role == 'admin' || role == 'super_admin';
  }

  void _setMonth(String month) {
    setState(() {
      _month = month;
      _days = [];
      _hydratedDays.clear();
      _dirty = false;
      _planId = null;
      _planVersion = null;
      _deleteConfirm = false;
      _revisionOpen = false;
      _approvedDayKeys.clear();
      _addedDayDraftKeys.clear();
      _editingAmendmentId = null;
    });
  }

  // ── mutations ──────────────────────────────────────────────────────────

  /// Fill each day's sample draft from what the server already holds.
  ///
  /// The tour plan payload does not carry sample lines — they live in
  /// `SamplePlan`, keyed by (rep, date, doctor) rather than hung off a day, so
  /// that rebuilding a month's days does not destroy them. So they are read
  /// separately and merged in here, which is what makes re-opening a saved day
  /// show what was planned rather than an empty picker.
  ///
  /// Merged **once per day**, tracked explicitly rather than by "is it empty".
  ///
  /// Testing for empty looked equivalent and was not: a day the rep had
  /// deliberately *cleared* is also empty, so the next rebuild put the server's
  /// rows straight back and removing samples could not stick.
  void _hydrateSamples(List<PlannedSample> saved) {
    for (final day in _days) {
      final key = dateKey(day.date);
      if (!_hydratedDays.add(key)) continue;
      if (day.samplesEmbedded) continue;
      final mine = saved.where((p) => dateKey(p.plannedDate) == key);
      if (mine.isEmpty) continue;
      final grouped = <String, PlannedSampleLine>{};
      for (final p in mine) {
        final sampleKey = '${p.doctorId}:${p.productId}';
        final current = grouped[sampleKey];
        grouped[sampleKey] = PlannedSampleLine(
          doctorId: p.doctorId,
          productId: p.productId,
          productName: p.productName,
          quantity: (current?.quantity ?? 0) + p.plannedQty,
          allocations: [
            ...?current?.allocations,
            PlannedBatchAllocation(
              batchId: p.batchId,
              batchNo: p.batchNo,
              quantity: p.plannedQty,
            ),
          ],
        );
      }
      day.samplePlans = grouped.values.toList();
    }
  }

  /// Refresh compatibility sample queries after the atomic plan save.
  void _refreshSampleQueries() {
    ref.invalidate(samplePlansProvider);
    ref.invalidate(samplePlansForMonthProvider(_month));
    ref.invalidate(sampleStockProvider);
    ref.invalidate(sampleAvailabilityProvider);
  }

  /// Persist the month as a draft.
  ///
  /// [silent] suppresses the confirmation for an automatic save. A failure is
  /// never silent, and `_dirty` is deliberately left set when one happens — the
  /// Save draft button stays live so the work can be retried rather than being
  /// quietly abandoned.
  Future<bool> _save({bool silent = false}) async {
    setState(() => _busy = true);
    try {
      final plan = await ref.read(tourPlanApiProvider).save(
        _month,
        _days,
        expectedVersion: _planVersion,
      );
      _planId = plan.id;
      _planVersion = plan.version;
      _days = plan.days.map((day) => day.copy()).toList();
      _refreshSampleQueries();
      // After the plan exists, so every line can be stamped with it — that
      // stamp is what lets a rejected plan release its reservations.
      _dirty = false;
      _invalidate();
      if (mounted && !silent) showAppSnack(context, 'Draft saved');
      return true;
    } on DioException catch (e) {
      final data = e.response?.data;
      if (mounted && data is Map && data['error'] == 'reservation_blocked') {
        return _offerFefoReallocation(Map<String, dynamic>.from(data));
      } else if (mounted && e.response?.statusCode == 409) {
        // Pull the latest version without replacing the local dirty draft. The
        // build method then presents the explicit save/discard/reload choice.
        ref.invalidate(myTourPlanProvider(_month));
        try {
          await ref.read(myTourPlanProvider(_month).future);
        } catch (_) {
          // The original conflict remains the actionable error.
        }
        if (mounted) {
          showAppSnack(context, _reason(e, 'Plan updated on server'), error: true);
        }
      } else if (mounted) {
        showAppSnack(context, _reason(e, 'Save failed'), error: true);
      }
      return false;
    } catch (e) {
      if (mounted) showAppSnack(context, _reason(e, 'Save failed'), error: true);
      return false;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<bool> _offerFefoReallocation(Map<String, dynamic> error) async {
    final doctorId = error['doctorId']?.toString();
    final productId = error['productId']?.toString();
    final date = error['date']?.toString();
    final replace = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Sample batch needs reallocation'),
        content: Text(error['message']?.toString() ??
            'The saved batch is no longer usable. Release it and use the next FEFO batch?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Keep editing')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Reallocate using FEFO')),
        ],
      ),
    );
    if (replace != true || !mounted) return false;
    setState(() {
      for (final day in _days) {
        if (date != null && dateKey(day.date) != date) continue;
        day.samplePlans = [
          for (final sample in day.samplePlans)
            if ((doctorId == null || sample.doctorId == doctorId) &&
                (productId == null || sample.productId == productId))
              sample.copyWith(replaceBlockedAllocation: true)
            else
              sample,
        ];
      }
      _dirty = true;
    });
    return _save(silent: true);
  }

  Future<bool> _checkPlannedActivities(List<TourPlanDay> days,
      {bool amendmentDraft = false}) async {
    final incomplete = days.where((day) =>
        ['office', 'meeting', 'training', 'travel'].contains(day.workType) &&
        ((day.notes?.trim().length ?? 0) < 5 ||
            (day.notes?.trim().length ?? 0) > 1000)).toList()
      ..sort((a, b) => a.date.compareTo(b.date));
    if (incomplete.isEmpty) return true;
    final selected = await showDialog<TourPlanDay>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Add activity details before submitting'),
        content: SizedBox(
          width: 480,
          child: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              const Text('These days need a Planned activity comment of 5 to 1,000 characters. Tap a day, describe the planned work, save it, then submit again.'),
              const SizedBox(height: 12),
              for (final day in incomplete)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('${DateFormat('d MMM yyyy').format(day.date)} - ${workTypeLabel(day.workType)}'),
                  subtitle: Text((day.notes?.trim().isEmpty ?? true)
                      ? 'Planned activity is missing'
                      : 'Planned activity must contain 5 to 1,000 characters'),
                  trailing: const Icon(Icons.edit_outlined),
                  onTap: () => Navigator.pop(dialogContext, day),
                ),
            ]),
          ),
        ),
        actions: [TextButton(
          onPressed: () => Navigator.pop(dialogContext),
          child: const Text('Keep editing'),
        )],
      ),
    );
    if (selected != null && mounted) {
      await _openDay(selected.date, selected, true, amendmentDraft: amendmentDraft);
    }
    return false;
  }

  Future<void> _submit() async {
    if (!await _checkPlannedActivities(_days) || !mounted) return;
    setState(() => _busy = true);
    try {
      final api = ref.read(tourPlanApiProvider);
      // Save first when there are unsaved edits — the plan must exist and be
      // current before it can be submitted.
      final saved = await api.save(_month, _days, expectedVersion: _planVersion);
      final id = saved.id;
      _planId = saved.id;
      _planVersion = saved.version;
      _days = saved.days.map((day) => day.copy()).toList();
      _refreshSampleQueries();
      await api.submit(id);
      _dirty = false;
      _invalidate();
      if (mounted) showAppSnack(context, 'Plan submitted for approval');
    } on DioException catch (e) {
      final data = e.response?.data;
      if (mounted && data is Map && data['error'] == 'reservation_blocked') {
        final saved = await _offerFefoReallocation(Map<String, dynamic>.from(data));
        if (saved && mounted) await _submit();
      } else if (mounted) {
        showAppSnack(context, _reason(e, 'Submit failed'), error: true);
      }
    } catch (e) {
      if (mounted) showAppSnack(context, _reason(e, 'Submit failed'), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _deletePlan() async {
    final id = _planId;
    if (id == null) return;
    setState(() => _busy = true);
    try {
      await ref.read(tourPlanApiProvider).delete(id);
      _invalidate();
      if (mounted) {
        setState(() {
          _days = [];
          _dirty = false;
          _planId = null;
          _planVersion = null;
          _deleteConfirm = false;
        });
        showAppSnack(context, 'Plan deleted');
      }
    } catch (e) {
      if (mounted) showAppSnack(context, _reason(e, 'Delete failed'), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Runs a workflow transition and reports the server's reason on failure.
  ///
  /// The API answers 409 `bad_state` when a transition doesn't apply — only a
  /// submitted plan can be withdrawn, only an approved one can be reopened —
  /// and that message is more useful than a generic failure.
  Future<void> _transition(
    String successMessage,
    Future<TourPlan> Function(TourPlanApi api, String id) action,
  ) async {
    final id = _planId;
    if (id == null) return;
    setState(() => _busy = true);
    try {
      await action(ref.read(tourPlanApiProvider), id);
      _invalidate();
      if (mounted) showAppSnack(context, successMessage);
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not complete that action'), error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _requestRevision() async {
    final note = _revisionNote.text.trim();
    if (note.isEmpty) return;
    await _transition(
      'Revision request sent to your manager',
      (api, id) => api.requestRevision(id, comment: note),
    );
    if (mounted) {
      setState(() {
        _revisionOpen = false;
        _revisionNote.clear();
      });
    }
  }

  void _invalidate() {
    ref.invalidate(myTourPlanProvider(_month));
    ref.invalidate(teamTourPlansProvider(_month));
    ref.invalidate(pendingTourPlansProvider);
    ref.invalidate(pendingTourPlanAmendmentsProvider);
    if (_planId != null) ref.invalidate(tourPlanAmendmentsProvider(_planId!));
  }

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  // ── day editing ────────────────────────────────────────────────────────

  Future<void> _openDay(DateTime date, TourPlanDay? existing, bool editable,
      {bool amendmentDraft = false}) async {
    // Doctors booked on some *other* day this month, so the editor can flag a
    // double-booking before it is saved.
    final plannedElsewhere = {
      for (final d in _days)
        if (d.workType == 'field' && d.key != dateKey(date)) ...d.doctorIds,
    };
    final gaps = ref.read(coverageGapsForMonthProvider(_month)).valueOrNull ?? const [];

    final result = await showAdaptiveSheet<DayEditorResult>(
      guarded: true,
      context: context,
      builder: (_) => DayEditorSheet(
        date: date,
        existing: existing,
        editable: editable,
        gapIds: {for (final g in gaps) g.doctorId},
        alreadyPlannedIds: plannedElsewhere,
        persistDay: amendmentDraft ? null : _persistDayFromEditor,
      ),
    );
    if (result == null || !mounted) return;
    if (result case DaySaved(persisted: true)) return;

    setState(() {
      final key = dateKey(date);
      switch (result) {
        case DaySaved(:final day):
          // Replace by date rather than append — a day is identified by its
          // date, so editing 12 Aug must not leave two entries for it.
          final next = [..._days]..removeWhere((d) => d.key == key);
          next.add(day);
          next.sort((a, b) => a.date.compareTo(b.date));
          _days = next;
        case DayRemoved():
          _days = [..._days]..removeWhere((d) => d.key == key);
      }
      _dirty = true;
      if (amendmentDraft) {
        if (result is DayRemoved) {
          _addedDayDraftKeys.remove(dateKey(date));
        } else {
          _addedDayDraftKeys.add(dateKey(date));
        }
      }
    });

    if (amendmentDraft) return;

    // Persist straight away rather than waiting for Save draft.
    //
    // Nothing guarded `_dirty` on navigation, so adding a day and then opening
    // another menu discarded it with no warning and no save — the day was only
    // ever in local state. It also puts the reservation at the moment the day
    // is added, which is where it belongs: a sample plan reserves stock once
    // the day it belongs to actually exists.
    //
    // Silent, because this fires on every day edit and a confirmation toast per
    // edit is noise. A failure still speaks up and leaves the button live.
    final saved = await _save(silent: true);
    if (!saved && mounted) {
      TourPlanDay? latest;
      for (final day in _days) {
        if (day.key == dateKey(date)) {
          latest = day;
          break;
        }
      }
      await _openDay(date, latest, editable);
    }
  }

  Future<void> _submitAddedDays() async {
    final id = _planId;
    if (id == null || _addedDayDraftKeys.isEmpty) return;
    final additions = _days
        .where((day) => _addedDayDraftKeys.contains(day.key))
        .map((day) => day.copy())
        .toList();
    if (!await _checkPlannedActivities(additions, amendmentDraft: true) || !mounted) return;
    setState(() => _busy = true);
    try {
      final api = ref.read(tourPlanApiProvider);
      if (_editingAmendmentId != null) {
        await api.resubmitAmendment(_editingAmendmentId!, additions);
      } else {
        await api.submitAddedDays(
          id,
          additions,
          expectedVersion: _planVersion,
        );
      }
      _addedDayDraftKeys.clear();
      _editingAmendmentId = null;
      _dirty = false;
      _planVersion = null;
      _invalidate();
      if (mounted) {
        showAppSnack(context,
            '${additions.length} added day${additions.length == 1 ? '' : 's'} sent for approval');
      }
    } catch (error) {
      if (mounted) {
        showAppSnack(context, _reason(error, 'Could not submit the added days.'),
            error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _review(TourPlan plan, String Function(String) doctorName) async {
    final canAct = plan.status == TourPlanStatus.submitted ||
        plan.status == TourPlanStatus.revisionRequested;
    final outcome = await showAdaptiveSheet<ReviewOutcome>(
      guarded: true,
      context: context,
      builder: (_) => PlanReviewSheet(
        plan: plan,
        canAct: canAct,
        doctorName: doctorName,
      ),
    );
    if (outcome == null || !mounted) return;

    setState(() => _busy = true);
    try {
      final api = ref.read(tourPlanApiProvider);
      final comment = outcome.comment.isEmpty ? null : outcome.comment;
      await switch (outcome.decision) {
        ReviewDecision.approve => api.approve(plan.id, comment: comment),
        ReviewDecision.reject => api.reject(plan.id, comment: comment),
      };
      _invalidate();
      ref.invalidate(tourPlanByIdProvider(plan.id));
      if (mounted) {
        final revision = plan.status == TourPlanStatus.revisionRequested;
        showAppSnack(
          context,
          switch (outcome.decision) {
            ReviewDecision.approve =>
              revision ? 'Revision granted' : 'Plan approved',
            ReviewDecision.reject =>
              revision ? 'Revision request denied' : 'Sent back for revision',
          },
        );
      }
    } catch (e) {
      if (mounted) showAppSnack(context, _reason(e, 'Action failed'), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  // ── build ──────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(myTourPlanProvider(_month));
    final doctorsAsync = ref.watch(doctorsQueryProvider(''));
    final doctors = doctorsAsync.value ?? const <Doctor>[];
    final nameById = {for (final d in doctors) d.id: d.name};
    String doctorName(String id) =>
        nameById[id] ?? '${id.length > 6 ? id.substring(0, 6) : id}…';

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      body: RefreshIndicator(
        onRefresh: () async {
          _invalidate();
          ref.invalidate(coverageGapsForMonthProvider(_month));
        },
        child: async.when(
          loading: () => const SingleChildScrollView(
            padding: EdgeInsets.all(AppSpacing.lg),
            child: Column(children: [
              SkeletonCard(height: 72),
              SizedBox(height: AppSpacing.sm),
              SkeletonCard(height: 96),
              SizedBox(height: AppSpacing.sm),
              SkeletonCard(height: 280),
            ]),
          ),
          error: (e, _) => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              EmptyStateView(
                icon: Icons.cloud_off_outlined,
                title: 'Could not load your plan',
                description: _reason(e, 'Check your connection and pull to retry.'),
              ),
            ],
          ),
          data: (plan) => _content(plan, doctors, doctorName),
        ),
      ),
    );
  }

  Widget _content(TourPlan? plan, List<Doctor> doctors, String Function(String) doctorName) {
    // Seed local state from the server the first time a month resolves. Once
    // there are unsaved edits the local list wins, or typing would be lost on
    // every background refetch.
    if (plan != null && (_planId != plan.id || _planVersion != plan.version) && !_dirty) {
      _planId = plan.id;
      _planVersion = plan.version;
      _days = plan.days.map((d) => d.copy()).toList();
      _approvedDayKeys
        ..clear()
        ..addAll(plan.status == TourPlanStatus.approved
            ? plan.days.map((day) => day.key)
            : const <String>[]);
      _addedDayDraftKeys.clear();
      _editingAmendmentId = null;
      // A fresh set of days needs merging again.
      _hydratedDays.clear();
    }

    // Compatibility fallback for older API responses that did not embed the
    // product-level sample snapshot in each day.
    final savedSamples = ref.watch(samplePlansForMonthProvider(_month)).valueOrNull;
    if (savedSamples != null && !_dirty) _hydrateSamples(savedSamples);
    if (plan == null && _planId != null && !_dirty) {
      _planId = null;
      _planVersion = null;
      _days = [];
    }

    final status = plan?.status ?? TourPlanStatus.draft;
    final editable = plan?.editable ?? true;
    final serverChangedWhileEditing = plan != null && _dirty &&
        _planId == plan.id && _planVersion != plan.version;

    return ListView(
      padding: const EdgeInsets.fromLTRB(
          AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xl),
      children: [
        _monthNav(status),
        // What waits for the manager comes first; their own plan follows.
        if (_isManager) ...[
          const SizedBox(height: AppSpacing.md),
          _pendingAmendmentSection(),
          _pendingSection(doctorName),
        ],
        if (serverChangedWhileEditing) ...[
          const SizedBox(height: AppSpacing.md),
          _serverUpdateBanner(plan),
        ],
        if (plan != null) ...[
          const SizedBox(height: AppSpacing.md),
          _StatusBanner(plan: plan),
        ],
        if (status == TourPlanStatus.submitted) ...[
          const SizedBox(height: AppSpacing.sm),
          _withdrawCard(),
        ],
        if (status == TourPlanStatus.approved) ...[
          const SizedBox(height: AppSpacing.sm),
          _requestRevisionCard(),
          if (plan != null) ...[
            const SizedBox(height: AppSpacing.sm),
            _ownAmendmentsCard(plan.id),
          ],
        ],
        if (_days.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.md),
          _ComplianceSummary(days: _days, doctors: doctors),
        ],
        const SizedBox(height: AppSpacing.md),
        _calendarSection(plan, editable, status),
        if (plan != null && status != TourPlanStatus.draft) ...[
          const SizedBox(height: AppSpacing.lg),
          _PlanVsActual(days: _days, month: _month, doctorName: doctorName),
        ],
        if (_isManager) ...[
          const SizedBox(height: AppSpacing.lg),
          _teamSection(doctorName),
        ],
      ],
    );
  }

  Future<DaySaveIssue?> _persistDayFromEditor(
    TourPlanDay candidate, {
    required bool replaceBlockedAllocation,
  }) async {
    final next = _days.map((day) => day.copy()).toList()
      ..removeWhere((day) => day.key == candidate.key)
      ..add(candidate);
    next.sort((a, b) => a.date.compareTo(b.date));
    try {
      final plan = await ref.read(tourPlanApiProvider).save(
        _month,
        next,
        expectedVersion: _planVersion,
      );
      if (!mounted) return const DaySaveIssue(message: 'The editor was closed before the plan finished saving.');
      setState(() {
        _planId = plan.id;
        _planVersion = plan.version;
        _days = plan.days.map((day) => day.copy()).toList();
        _dirty = false;
      });
      _refreshSampleQueries();
      _invalidate();
      return null;
    } on DioException catch (error) {
      final data = error.response?.data;
      final map = data is Map ? Map<String, dynamic>.from(data) : const <String, dynamic>{};
      return DaySaveIssue(
        code: map['error']?.toString(),
        message: map['message']?.toString() ?? _reason(error, 'Could not save this working day.'),
        doctorId: map['doctorId']?.toString(),
        productId: map['productId']?.toString(),
      );
    } catch (error) {
      return DaySaveIssue(message: _reason(error, 'Could not save this working day.'));
    }
  }

  Widget _serverUpdateBanner(TourPlan serverPlan) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: AppColors.warning.withValues(alpha: 0.08),
        border: Border.all(color: AppColors.warning.withValues(alpha: 0.35)),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text('Plan updated on server', style: AppTextStyles.headingSm),
          const SizedBox(height: 4),
          Text(
            'Your unsaved edits are still here. Save them over the latest version, or discard them and reload the server copy.',
            style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
          ),
          const SizedBox(height: AppSpacing.sm),
          Wrap(
            alignment: WrapAlignment.end,
            spacing: AppSpacing.sm,
            children: [
              PrButton(
                'Discard & reload',
                variant: PrButtonVariant.ghost,
                onPressed: _busy ? null : () {
                  setState(() {
                    _planId = serverPlan.id;
                    _planVersion = serverPlan.version;
                    _days = serverPlan.days.map((day) => day.copy()).toList();
                    _hydratedDays.clear();
                    _dirty = false;
                  });
                  _refreshSampleQueries();
                },
              ),
              PrButton(
                'Save my edits',
                onPressed: _busy ? null : () {
                  setState(() => _planVersion = serverPlan.version);
                  _save();
                },
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _monthNav(TourPlanStatus status) {
    final thisMonth = _monthKey(DateTime.now());
    final scheme = Theme.of(context).colorScheme;
    return Row(
      children: [
        IconButton(
          tooltip: 'Previous month',
          icon: const Icon(Icons.chevron_left),
          onPressed: () => _setMonth(_shiftMonth(_month, -1)),
        ),
        Expanded(
          child: GestureDetector(
            onTap: _pickMonth,
            child: Column(
              children: [
                Text(formatMonth(_month),
                    textAlign: TextAlign.center, style: AppTextStyles.headingMd),
                if (_month != thisMonth)
                  GestureDetector(
                    onTap: () => _setMonth(thisMonth),
                    child: Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text('This month',
                          style: AppTextStyles.labelSm.copyWith(
                            color: AppColors.brand500,
                            fontWeight: FontWeight.w600,
                          )),
                    ),
                  )
                else
                  Text('Tap to pick a month',
                      style:
                          AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
              ],
            ),
          ),
        ),
        IconButton(
          tooltip: 'Next month',
          icon: const Icon(Icons.chevron_right),
          onPressed: () => _setMonth(_shiftMonth(_month, 1)),
        ),
        PrBadge(status.label, tone: statusTone(status)),
      ],
    );
  }

  Widget _withdrawCard() {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Need to make changes before your manager reviews? Withdraw the '
            'submission to edit, then resubmit.',
            style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
          ),
          const SizedBox(height: AppSpacing.sm),
          PrButton(
            'Withdraw & edit',
            variant: PrButtonVariant.secondary,
            loading: _busy,
            onPressed: () => _transition(
              'Plan withdrawn — you can edit it again',
              (api, id) => api.withdraw(id),
            ),
          ),
        ],
      ),
    );
  }

  Widget _requestRevisionCard() {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      accentColor: AppColors.success,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Plan locked after approval. If you need to make changes, raise a '
            'revision request — your manager will be notified.',
            style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
          ),
          const SizedBox(height: AppSpacing.sm),
          if (!_revisionOpen)
            PrButton(
              'Request revision',
              variant: PrButtonVariant.secondary,
              onPressed: () => setState(() => _revisionOpen = true),
            )
          else ...[
            TextField(
              controller: _revisionNote,
              autofocus: true,
              maxLines: 3,
              decoration: const InputDecoration(
                labelText: 'Reason',
                hintText: 'Explain what you need to change and why…',
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Expanded(
                  child: PrButton('Cancel',
                      variant: PrButtonVariant.ghost,
                      onPressed: () => setState(() {
                            _revisionOpen = false;
                            _revisionNote.clear();
                          })),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  flex: 2,
                  child: PrButton(
                    'Send request',
                    loading: _busy,
                    // Web requires a reason before this is enabled.
                    onPressed:
                        _revisionNote.text.trim().isEmpty ? null : _requestRevision,
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _calendarSection(TourPlan? plan, bool editable, TourPlanStatus status) {
    final scheme = Theme.of(context).colorScheme;
    final amendmentsEnabled = plan == null
        ? false
        : ref.watch(tourPlanAmendmentsProvider(plan.id)).valueOrNull?.enabled ?? false;
    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SectionHeader(
            title: '${_days.length} day${_days.length == 1 ? '' : 's'} planned',
          ),
          const SizedBox(height: AppSpacing.sm),
          if (_days.isEmpty && !editable)
            const EmptyStateView(
              icon: Icons.calendar_month_outlined,
              title: 'No plan for this month',
              description: 'No tour plan was filed for this period.',
            )
          else
            TourCalendar(
              month: _month,
              days: _days,
              editable: editable,
              blankEditableFrom:
                  status == TourPlanStatus.approved && amendmentsEnabled ? plan.editableFrom : null,
              lockedBefore:
                  (plan?.approvedRevision ?? 0) > 0 ? plan?.editableFrom : null,
              onDayTap: (date, existing) {
                final amendmentDraft = status == TourPlanStatus.approved &&
                    !_approvedDayKeys.contains(dateKey(date));
                final pastLocked = (plan?.approvedRevision ?? 0) > 0 &&
                    plan?.editableFrom != null &&
                    dateKey(date).compareTo(plan!.editableFrom!) < 0;
                _openDay(date, existing,
                    (editable && !pastLocked) || amendmentDraft,
                    amendmentDraft: amendmentDraft);
              },
            ),
          if (status == TourPlanStatus.approved &&
              _addedDayDraftKeys.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.md),
            Text(
              '${_addedDayDraftKeys.length} blank future day${_addedDayDraftKeys.length == 1 ? '' : 's'} ready to request. Existing approved days are unchanged.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
            ),
            const SizedBox(height: AppSpacing.sm),
            PrButton(
              'Submit added days for approval',
              loading: _busy,
              onPressed: _submitAddedDays,
            ),
          ],
          if (_days.isEmpty && editable)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.md),
              child: Text(
                'Tap any day on the calendar to add it to your plan.',
                textAlign: TextAlign.center,
                style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
              ),
            ),
          if (_deleteConfirm) ...[
            const SizedBox(height: AppSpacing.md),
            _deleteConfirmCard(),
          ],
          if (editable) ...[
            const SizedBox(height: AppSpacing.md),
            Row(
              children: [
                Expanded(
                  child: PrButton('Save draft',
                      variant: PrButtonVariant.secondary,
                      loading: _busy,
                      onPressed: _dirty ? _save : null),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  flex: 2,
                  child: PrButton('Submit for approval',
                      loading: _busy,
                      onPressed: _days.isEmpty ? null : _submit),
                ),
              ],
            ),
            // Only a saved draft/revising plan can be deleted server-side.
            if (_planId != null &&
                (status == TourPlanStatus.draft || status == TourPlanStatus.revising))
              TextButton.icon(
                icon: const Icon(Icons.delete_outline, size: 16, color: AppColors.danger),
                label: const Text('Delete draft', style: TextStyle(color: AppColors.danger)),
                onPressed: () => setState(() => _deleteConfirm = !_deleteConfirm),
              ),
          ],
        ],
      ),
    );
  }

  Widget _deleteConfirmCard() {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: AppColors.danger.withValues(alpha: 0.07),
        border: Border.all(color: AppColors.danger.withValues(alpha: 0.28)),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Delete this draft plan?',
              style: AppTextStyles.bodyMd.copyWith(
                fontWeight: FontWeight.w700,
                color: AppColors.danger,
              )),
          const SizedBox(height: 2),
          Text('All planned days will be permanently removed.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              Expanded(
                child: PrButton('Cancel',
                    variant: PrButtonVariant.ghost,
                    onPressed: () => setState(() => _deleteConfirm = false)),
              ),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                flex: 2,
                child: PrButton('Yes, delete plan',
                    variant: PrButtonVariant.destructive,
                    loading: _busy,
                    onPressed: _deletePlan),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _pendingSection(String Function(String) doctorName) {
    final async = ref.watch(pendingTourPlansProvider);
    final items = async.value ?? const <TourPlan>[];
    if (items.isEmpty) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;

    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SectionHeader(title: 'Pending approvals · ${items.length}'),
          const SizedBox(height: AppSpacing.sm),
          for (final p in items)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: CircleAvatar(
                backgroundColor: AppColors.brand500.withValues(alpha: 0.12),
                child: const Icon(Icons.person_outline, size: 18, color: AppColors.brand500),
              ),
              title: Text(p.repName ?? 'Rep',
                  style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
              subtitle: Text(
                '${formatMonth(p.month)} · ${p.days.length} day${p.days.length == 1 ? '' : 's'}'
                '${p.submittedAt != null ? ' · submitted ${DateFormat('d MMM').format(p.submittedAt!)}' : ''}',
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
              ),
              trailing: PrBadge(p.status.label, tone: statusTone(p.status)),
              onTap: _busy ? null : () => _openTeamPlan(p.id, doctorName),
            ),
        ],
      ),
    );
  }

  Widget _ownAmendmentsCard(String planId) {
    final items = ref.watch(tourPlanAmendmentsProvider(planId)).valueOrNull?.items ??
        const <TourPlanAmendment>[];
    final open = items.where((item) =>
        item.status == 'submitted' || item.status == 'returned').toList();
    if (open.isEmpty) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      accentColor: AppColors.warning,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text('Added-day requests', style: AppTextStyles.headingSm),
          const SizedBox(height: 4),
          for (final item in open)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    '${item.days.map((day) => DateFormat('d MMM').format(day.date)).join(', ')} · '
                    '${item.status == 'returned' ? 'Returned for correction' : 'Awaiting approval'}'
                    '${(item.reviewerComment ?? '').isNotEmpty ? ' · ${item.reviewerComment}' : ''}',
                    style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
                  ),
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton(
                      onPressed: _busy
                          ? null
                          : item.status == 'returned'
                              ? () => _editReturnedAmendment(item)
                              : () => _withdrawAmendment(item.id),
                      child: Text(item.status == 'returned' ? 'Correct & resubmit' : 'Withdraw'),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  void _editReturnedAmendment(TourPlanAmendment item) {
    setState(() {
      final keys = item.days.map((day) => day.key).toSet();
      _days = [
        ..._days.where((day) => !keys.contains(day.key)),
        ...item.days.map((day) => day.copy()),
      ]..sort((a, b) => a.date.compareTo(b.date));
      _addedDayDraftKeys
        ..clear()
        ..addAll(keys);
      _editingAmendmentId = item.id;
      _dirty = true;
    });
  }

  Future<void> _withdrawAmendment(String id) async {
    setState(() => _busy = true);
    try {
      await ref.read(tourPlanApiProvider).withdrawAmendment(id);
      _invalidate();
      if (mounted) showAppSnack(context, 'Added-day request withdrawn');
    } catch (error) {
      if (mounted) showAppSnack(context, _reason(error, 'Could not withdraw the request.'), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _pendingAmendmentSection() {
    final items = ref.watch(pendingTourPlanAmendmentsProvider).valueOrNull ??
        const <TourPlanAmendment>[];
    if (items.isEmpty) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.lg),
      child: PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SectionHeader(title: 'Added days awaiting approval · ${items.length}'),
            const SizedBox(height: AppSpacing.sm),
            for (final item in items)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(item.repName ?? 'Rep',
                        style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
                    Text(
                      '${formatMonth(item.month)} · ${item.days.map((day) => DateFormat('d MMM').format(day.date)).join(', ')}',
                      style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                    ),
                    const SizedBox(height: 6),
                    Row(children: [
                      Expanded(
                        child: PrButton(
                          'Return',
                          variant: PrButtonVariant.secondary,
                          loading: _busy,
                          onPressed: () => _decideAmendment(item.id, approve: false),
                        ),
                      ),
                      const SizedBox(width: AppSpacing.sm),
                      Expanded(
                        child: PrButton(
                          'Approve',
                          loading: _busy,
                          onPressed: () => _decideAmendment(item.id, approve: true),
                        ),
                      ),
                    ]),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _decideAmendment(String id, {required bool approve}) async {
    setState(() => _busy = true);
    try {
      final api = ref.read(tourPlanApiProvider);
      if (approve) {
        await api.approveAmendment(id);
      } else {
        await api.returnAmendment(id, comment: 'Please revise the added days.');
      }
      _invalidate();
      if (mounted) showAppSnack(context, approve ? 'Added days approved' : 'Added days returned');
    } catch (error) {
      if (mounted) showAppSnack(context, _reason(error, 'Could not review added days.'), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _teamSection(String Function(String) doctorName) {
    final async = ref.watch(teamTourPlansProvider(_month));
    final pending = ref.watch(pendingTourPlansProvider).valueOrNull ?? const <TourPlan>[];
    final pendingIds = {for (final p in pending) p.id};
    // The pending block above already lists these.
    final items = (async.value ?? const <TourPlan>[])
        .where((p) => !pendingIds.contains(p.id) && p.id != _planId)
        .toList();
    if (items.isEmpty) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;

    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.lg),
      child: PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SectionHeader(title: 'Team plans · ${formatMonth(_month)}'),
            const SizedBox(height: AppSpacing.sm),
            for (final p in items)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(Icons.assignment_outlined,
                    size: 20, color: scheme.onSurfaceVariant),
                title: Text(p.repName ?? 'Rep',
                    style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
                subtitle: p.approvedAt == null
                    ? null
                    : Text('Approved ${DateFormat('d MMM').format(p.approvedAt!)}',
                        style:
                            AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
                trailing: PrBadge(p.status.label, tone: statusTone(p.status)),
                // The list endpoint omits days, so fetch the full plan first.
                onTap: _busy ? null : () => _openTeamPlan(p.id, doctorName),
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _openTeamPlan(String id, String Function(String) doctorName) async {
    setState(() => _busy = true);
    try {
      final full = await ref.read(tourPlanApiProvider).byId(id);
      if (mounted) {
        setState(() => _busy = false);
        await _review(full, doctorName);
      }
    } catch (e) {
      if (mounted) {
        setState(() => _busy = false);
        showAppSnack(context, _reason(e, 'Could not open that plan'), error: true);
      }
    }
  }

  Future<void> _pickMonth() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: DateTime.parse('$_month-01'),
      firstDate: DateTime(now.year - 1),
      lastDate: DateTime(now.year + 1, 12),
      helpText: 'Pick any day in the month',
    );
    if (picked == null || !mounted) return;
    _setMonth(_monthKey(picked));
  }
}

/// Contextual explanation of what the current status means and what happens
/// next — web shows one for every state except draft.
class _StatusBanner extends StatelessWidget {
  const _StatusBanner({required this.plan});
  final TourPlan plan;

  @override
  Widget build(BuildContext context) {
    if (plan.status == TourPlanStatus.draft) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;

    final (Color color, IconData icon, String message) = switch (plan.status) {
      TourPlanStatus.submitted => (
          AppColors.brand500,
          Icons.schedule_outlined,
          'Your plan is submitted and awaiting manager approval. You cannot make '
              'changes until it has been reviewed.',
        ),
      TourPlanStatus.approved => (
          AppColors.success,
          Icons.check_circle_outline,
          'Plan approved${plan.approvedAt != null ? ' on ${DateFormat('d MMM').format(plan.approvedAt!)}' : ''}. '
              "You're all set for ${formatMonth(plan.month)}.",
        ),
      TourPlanStatus.revising => (
          AppColors.warning,
          Icons.error_outline,
          'Manager requested revision'
              '${(plan.approverComment ?? '').isNotEmpty ? ': "${plan.approverComment}"' : ''}. '
              'Update your plan and resubmit.',
        ),
      TourPlanStatus.rejected => (
          AppColors.danger,
          Icons.error_outline,
          plan.approverComment ?? 'Plan was sent back for revision.',
        ),
      TourPlanStatus.revisionRequested => (
          AppColors.warning,
          Icons.error_outline,
          'Revision request sent to your manager for ${formatMonth(plan.month)}.'
              '${(plan.repRevisionNote ?? '').isNotEmpty ? ' Your note: "${plan.repRevisionNote}"' : ''}'
              " You'll be notified once they respond.",
        ),
      TourPlanStatus.draft => (AppColors.brand500, Icons.info_outline, ''),
    };

    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.07),
        border: Border.all(color: color.withValues(alpha: 0.24)),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 17, color: color),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Text(message,
                style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
          ),
        ],
      ),
    );
  }
}

/// Six at-a-glance counts for the month, matching web's compliance strip.
class _ComplianceSummary extends StatelessWidget {
  const _ComplianceSummary({required this.days, required this.doctors});
  final List<TourPlanDay> days;
  final List<Doctor> doctors;

  @override
  Widget build(BuildContext context) {
    final tierById = {for (final d in doctors) d.id: d.tier};
    final fieldDays = days.where((d) => d.workType == 'field').toList();
    final uniqueDocs = {for (final d in fieldDays) ...d.doctorIds};

    var a = 0, b = 0, c = 0;
    for (final id in uniqueDocs) {
      // Web buckets anything that isn't A or C into B, including unknowns.
      switch (tierById[id]) {
        case 'A':
          a++;
        case 'C':
          c++;
        default:
          b++;
      }
    }
    final otherWork = days
        .where((d) => ['office', 'meeting', 'training', 'travel'].contains(d.workType))
        .length;

    return SizedBox(
      height: 104,
      child: ListView(
        scrollDirection: Axis.horizontal,
        children: [
          PrKpiCard(
              label: 'Field days',
              value: '${fieldDays.length}',
              icon: Icons.directions_walk,
              color: AppColors.brand500),
          const SizedBox(width: AppSpacing.sm),
          PrKpiCard(
              label: 'Other work days',
              value: '$otherWork',
              icon: Icons.work_outline,
              color: AppColors.warning),
          const SizedBox(width: AppSpacing.sm),
          PrKpiCard(
              label: 'Doctors planned',
              value: '${uniqueDocs.length}',
              icon: Icons.people_alt_outlined,
              color: AppColors.info),
          const SizedBox(width: AppSpacing.sm),
          PrKpiCard(
              label: 'Category A', value: '$a', icon: Icons.star_outline, color: AppColors.brand500),
          const SizedBox(width: AppSpacing.sm),
          PrKpiCard(
              label: 'Category B', value: '$b', icon: Icons.star_half, color: AppColors.sales500),
          const SizedBox(width: AppSpacing.sm),
          PrKpiCard(
              label: 'Category C',
              value: '$c',
              icon: Icons.star_border,
              color: AppColors.textMutedLight),
        ],
      ),
    );
  }
}

/// Which planned doctors have actually been visited this month.
///
/// A doctor still listed as a coverage gap has not been seen yet; for a future
/// month nothing has happened at all, so the chips stay neutral.
class _PlanVsActual extends ConsumerWidget {
  const _PlanVsActual({
    required this.days,
    required this.month,
    required this.doctorName,
  });

  final List<TourPlanDay> days;
  final String month;
  final String Function(String) doctorName;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final fieldDays =
        days.where((d) => d.workType == 'field' && d.doctorIds.isNotEmpty).toList();
    if (fieldDays.isEmpty) return const SizedBox.shrink();

    final scheme = Theme.of(context).colorScheme;
    final gapsAsync = ref.watch(coverageGapsForMonthProvider(month));
    final gapIds = {for (final g in gapsAsync.value ?? const []) g.doctorId};
    final isFuture = month.compareTo(
            '${DateTime.now().year}-${DateTime.now().month.toString().padLeft(2, '0')}') >
        0;

    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SectionHeader(
            title: 'Plan vs actual',
            subtitle: isFuture
                ? 'Plan scheduled for a future month'
                : 'Based on completed visits this calendar month',
          ),
          const SizedBox(height: AppSpacing.sm),
          if (gapsAsync.isLoading)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: AppSpacing.md),
              child: Center(
                child: SizedBox(
                    width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
              ),
            )
          else
            for (final d in fieldDays)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(DateFormat('EEE, d MMM').format(d.date),
                        style: AppTextStyles.labelSm.copyWith(
                          fontWeight: FontWeight.w700,
                          color: scheme.onSurfaceVariant,
                        )),
                    const SizedBox(height: 4),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        for (final id in d.doctorIds)
                          _visitChip(
                            context,
                            doctorName(id),
                            isFuture ? null : !gapIds.contains(id),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
          if (!isFuture && !gapsAsync.isLoading)
            Text(
              'Ticked = completed visit found this month · crossed = not yet visited',
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
            ),
        ],
      ),
    );
  }

  /// [visited] null means "future month — outcome unknown".
  Widget _visitChip(BuildContext context, String label, bool? visited) {
    final scheme = Theme.of(context).colorScheme;
    final color = visited == null
        ? scheme.onSurfaceVariant
        : visited
            ? AppColors.success
            : AppColors.warning;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(AppRadius.sm),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (visited != null) ...[
            Icon(visited ? Icons.check : Icons.close, size: 11, color: color),
            const SizedBox(width: 3),
          ],
          Text(label,
              style: AppTextStyles.labelSm
                  .copyWith(color: color, fontWeight: FontWeight.w600)),
        ],
      ),
    );
  }
}
