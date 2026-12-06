import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/events_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';
import 'event_form_sheet.dart';

final _inr = NumberFormat('#,##,###', 'en_IN');

PrBadgeTone regStatusTone(RegStatus s) => switch (s) {
      RegStatus.attended => PrBadgeTone.success,
      RegStatus.confirmed => PrBadgeTone.info,
      RegStatus.noShow => PrBadgeTone.warning,
      RegStatus.invited => PrBadgeTone.neutral,
    };

Color regStatusColor(RegStatus s) => switch (s) {
      RegStatus.attended => AppColors.success,
      RegStatus.confirmed => AppColors.brand500,
      RegStatus.noShow => AppColors.warning,
      RegStatus.invited => AppColors.textMutedLight,
    };

IconData regStatusIcon(RegStatus s) => switch (s) {
      RegStatus.attended => Icons.check_circle_outline,
      RegStatus.confirmed => Icons.event_available_outlined,
      RegStatus.noShow => Icons.cancel_outlined,
      RegStatus.invited => Icons.mail_outline,
    };

/// Attendance colour crosses at 50% and 80%, matching web's bar.
Color attendanceColor(int pct) => pct >= 80
    ? AppColors.success
    : pct >= 50
        ? AppColors.brand500
        : AppColors.warning;

class EventDetailSheet extends ConsumerStatefulWidget {
  const EventDetailSheet({required this.eventId, super.key});
  final String eventId;

  @override
  ConsumerState<EventDetailSheet> createState() => _EventDetailSheetState();
}

class _EventDetailSheetState extends ConsumerState<EventDetailSheet> {
  bool _busy = false;
  String _inviteQuery = '';
  Timer? _debounce;
  String? _expandedFeedback;
  final List<EventDoctorOption> _doctorOptions = [];
  String? _doctorCursor;
  bool _loadingDoctors = false;
  Object? _doctorLoadError;

  @override
  void initState() {
    super.initState();
    Future<void>.microtask(() => _loadDoctors(reset: true));
  }

  /// Set while a single registration is being changed, so only its own row
  /// shows a spinner rather than freezing the whole list.
  String? _pendingRegId;

  @override
  void dispose() {
    _debounce?.cancel();
    super.dispose();
  }

  bool get _canManageEvent =>
      ref.watch(permissionsProvider).valueOrNull?.can('events', AccessLevel.write) ?? false;
  bool get _canDeleteEvent =>
      ref.watch(permissionsProvider).valueOrNull?.can('events', AccessLevel.full) ?? false;

  void _refresh() {
    ref.invalidate(eventDetailProvider(widget.eventId));
    ref.invalidate(eventsListProvider('upcoming'));
    ref.invalidate(eventsListProvider('past'));
  }

  Future<void> _loadDoctors({required bool reset}) async {
    if (_loadingDoctors) return;
    setState(() { _loadingDoctors = true; _doctorLoadError = null; });
    try {
      final page = await ref.read(eventsApiProvider).doctorOptions(
        widget.eventId,
        search: _inviteQuery,
        cursor: reset ? null : _doctorCursor,
      );
      if (!mounted) return;
      setState(() {
        if (reset) _doctorOptions.clear();
        final known = _doctorOptions.map((doctor) => doctor.id).toSet();
        _doctorOptions.addAll(page.items.where((doctor) => known.add(doctor.id)));
        _doctorCursor = page.nextCursor;
      });
    } catch (error) {
      if (mounted) setState(() => _doctorLoadError = error);
    } finally {
      if (mounted) setState(() => _loadingDoctors = false);
    }
  }

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      if (error.response?.statusCode == 403) {
        return 'You do not have permission to do that.';
      }
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _rsvp(CmeEventDetail ev) async {
    setState(() => _busy = true);
    try {
      await ref.read(eventsApiProvider).rsvp(ev.id);
      _refresh();
      if (mounted) showAppSnack(context, 'RSVP confirmed — see you there!');
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not RSVP right now.'), error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _invite(String doctorId, String doctorName) async {
    setState(() => _busy = true);
    try {
      await ref.read(eventsApiProvider).invite(widget.eventId, doctorId);
      _refresh();
      if (mounted) {
        setState(() => _inviteQuery = '');
        await _loadDoctors(reset: true);
        if (!mounted) return;
        showAppSnack(context, '$doctorName invited');
      }
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not send that invite.'), error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _setStatus(EventRegistration reg, RegStatus status) async {
    if (status == reg.status) return;
    setState(() => _pendingRegId = reg.id);
    try {
      await ref.read(eventsApiProvider).updateRegistration(reg.id, status: status);
      _refresh();
      if (mounted) {
        showAppSnack(context, '${reg.displayName} · ${status.label}');
      }
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not change that status.'),
            error: true);
      }
    } finally {
      if (mounted) setState(() => _pendingRegId = null);
    }
  }

  Future<void> _saveFeedback(EventRegistration reg, String text) async {
    if (text.trim() == (reg.feedback ?? '').trim()) return;
    try {
      await ref.read(eventsApiProvider).updateRegistration(reg.id, feedback: text);
      ref.invalidate(eventDetailProvider(widget.eventId));
      if (mounted) showAppSnack(context, 'Feedback saved');
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not save that feedback.'),
            error: true);
      }
    }
  }

  Future<void> _edit(CmeEventDetail ev) async {
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => EventFormSheet(
        existing: CmeEvent(
          id: ev.id,
          title: ev.title,
          type: ev.type,
          startsAt: ev.startsAt,
          venue: ev.venue,
          principalName: ev.principalName,
          budget: ev.budget,
          registrations: ev.registrations.length,
          attended: ev.attendedCount,
          visibility: ev.visibility,
          territoryIds: ev.territoryIds,
          territoryNames: ev.territoryNames,
        ),
      ),
    );
    if (saved == true) _refresh();
  }

  Future<void> _delete(CmeEventDetail ev) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Delete this event?'),
        content: Text(
          '${ev.title}. Its ${ev.registrations.length} registration'
          '${ev.registrations.length == 1 ? '' : 's'} will be removed. '
          'This cannot be undone.',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Keep')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Yes, delete'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await ref.read(eventsApiProvider).delete(ev.id);
      ref.invalidate(eventsListProvider('upcoming'));
      ref.invalidate(eventsListProvider('past'));
      if (mounted) {
        Navigator.of(context).pop();
        showAppSnack(context, 'Event deleted');
      }
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not delete the event.'),
            error: true);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final detail = ref.watch(eventDetailProvider(widget.eventId));

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.8,
      maxChildSize: 0.95,
      builder: (_, controller) => detail.when(
        loading: () => ListView(
          controller: controller,
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: const [
            SkeletonCard(height: 90),
            SizedBox(height: AppSpacing.sm),
            SkeletonCard(height: 120),
          ],
        ),
        error: (e, _) => ListView(
          controller: controller,
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: [
            EmptyStateView(
              icon: Icons.cloud_off_outlined,
              title: "Couldn't load this event",
              description: _reason(e, 'Check your connection and try again.'),
              action: OutlinedButton(
                onPressed: () => ref.invalidate(eventDetailProvider(widget.eventId)),
                child: const Text('Retry'),
              ),
            ),
          ],
        ),
        data: (ev) => _content(ev, controller),
      ),
    );
  }

  Widget _content(CmeEventDetail ev, ScrollController controller) {
    final scheme = Theme.of(context).colorScheme;
    final myReg = ev.myRegistration;

    return ListView(
      controller: controller,
      // A DraggableScrollableSheet takes its height from the screen, not from
      // the space left above the keyboard, so nothing shrinks when the keyboard
      // opens and the feedback field below sits behind it. Padding the scroll
      // extent gives it somewhere to scroll to. `sheetBottomInset` is the
      // keyboard or the navigation bar, whichever is taller — with the keyboard
      // shut the inset is the nav bar, which would otherwise cover the last row.
      padding: EdgeInsets.fromLTRB(
        AppSpacing.lg,
        AppSpacing.lg,
        AppSpacing.lg,
        AppSpacing.lg + sheetBottomInset(context),
      ),
      children: [
        Center(
          child: Container(
            width: 36,
            height: 4,
            margin: const EdgeInsets.only(bottom: AppSpacing.md),
            decoration: BoxDecoration(
              color: Theme.of(context).dividerColor,
              borderRadius: BorderRadius.circular(2),
            ),
          ),
        ),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: Text(ev.title, style: AppTextStyles.headingLg)),
            const SizedBox(width: AppSpacing.sm),
            PrBadge(ev.type.label, tone: PrBadgeTone.sales),
          ],
        ),
        const SizedBox(height: 4),
        Text(
          DateFormat('EEE, d MMM yyyy · h:mm a').format(ev.startsAt),
          style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
        ),
        const SizedBox(height: AppSpacing.sm),
        if (ev.venue != null) _meta(Icons.place_outlined, ev.venue!, scheme),
        if (ev.principalName != null)
          _meta(Icons.business_outlined, 'Principal: ${ev.principalName}', scheme),
        if (ev.budget != null)
          _meta(Icons.currency_rupee,
              '₹${_inr.format(ev.budget!.round())} budget', scheme),
        const SizedBox(height: AppSpacing.lg),
        _attendanceCard(ev, scheme),
        if (_canManageEvent) ...[
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _busy ? null : () => _edit(ev),
                  icon: const Icon(Icons.edit_outlined, size: 16),
                  label: const Text('Edit event'),
                ),
              ),
              if (_canDeleteEvent) ...[
                const SizedBox(width: AppSpacing.sm),
                OutlinedButton.icon(
                  onPressed: _busy ? null : () => _delete(ev),
                  style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger),
                  icon: const Icon(Icons.delete_outline, size: 16),
                  label: const Text('Delete'),
                ),
              ],
            ],
          ),
        ],
        // Anyone can RSVP for themselves — `/register` defaults repId to the
        // caller. Managers are attendees too, so this is not role-gated.
        if (myReg == null) ...[
          const SizedBox(height: AppSpacing.md),
          PrButton(
            "RSVP — I'll attend",
            icon: const Icon(Icons.event_available_outlined,
                size: 18, color: Colors.white),
            fullWidth: true,
            loading: _busy,
            onPressed: _busy ? null : () => _rsvp(ev),
          ),
        ] else ...[
          const SizedBox(height: AppSpacing.md),
          _myStatusCard(myReg),
          if (myReg.status == RegStatus.invited) ...[
            const SizedBox(height: AppSpacing.sm),
            PrButton(
              'Confirm attendance',
              icon: const Icon(Icons.check_circle_outline,
                  size: 18, color: Colors.white),
              fullWidth: true,
              loading: _busy,
              onPressed: _busy ? null : () => _rsvp(ev),
            ),
          ],
        ],
        const SizedBox(height: AppSpacing.lg),
        // `POST /:id/register` is `app.authenticate`, so a rep running a camp
        // can invite doctors — exactly what the endpoint allows.
        _inviteSection(ev, scheme),
        const SizedBox(height: AppSpacing.lg),
        _sectionLabel('Registrations · ${ev.registrations.length}', scheme),
        const SizedBox(height: AppSpacing.sm),
        if (ev.registrations.isEmpty)
          Text('No registrations yet — search above to invite doctors.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
        else
          for (final r in ev.registrations)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
              child: _registrationCard(r, scheme),
            ),
      ],
    );
  }

  Widget _meta(IconData icon, String text, ColorScheme scheme) => Padding(
        padding: const EdgeInsets.only(bottom: 3),
        child: Row(
          children: [
            Icon(icon, size: 14, color: scheme.onSurfaceVariant),
            const SizedBox(width: 5),
            Expanded(
              child: Text(text,
                  style: AppTextStyles.bodySm
                      .copyWith(color: scheme.onSurfaceVariant)),
            ),
          ],
        ),
      );

  Widget _attendanceCard(CmeEventDetail ev, ColorScheme scheme) => PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.people_outline, size: 16, color: scheme.onSurfaceVariant),
                const SizedBox(width: 6),
                const Text('Attendance', style: AppTextStyles.headingSm),
                const Spacer(),
                Text(
                  '${ev.attendedCount}/${ev.registrations.length}'
                  '${ev.registrations.isEmpty ? '' : ' · ${ev.pct}%'}',
                  style: AppTextStyles.labelSm
                      .copyWith(fontWeight: FontWeight.w700, color: scheme.onSurfaceVariant),
                ),
              ],
            ),
            if (ev.registrations.isNotEmpty) ...[
              const SizedBox(height: AppSpacing.sm),
              ClipRRect(
                borderRadius: BorderRadius.circular(4),
                child: LinearProgressIndicator(
                  value: ev.attendedFraction,
                  minHeight: 6,
                  backgroundColor: Theme.of(context).dividerColor,
                  color: attendanceColor(ev.pct),
                ),
              ),
            ],
          ],
        ),
      );

  Widget _myStatusCard(MyRegistration myReg) {
    final color = regStatusColor(myReg.status);
    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: color.withValues(alpha: 0.25)),
      ),
      child: Row(
        children: [
          Icon(regStatusIcon(myReg.status), color: color, size: 20),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Text('Your status: ${myReg.status.label}',
                style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
          ),
        ],
      ),
    );
  }

  Widget _inviteSection(CmeEventDetail ev, ColorScheme scheme) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _sectionLabel('Invite doctors', scheme),
        const SizedBox(height: AppSpacing.sm),
        TextField(
          decoration: const InputDecoration(
            hintText: 'Search by name, specialty or city…',
            prefixIcon: Icon(Icons.search),
            isDense: true,
          ),
          onChanged: (v) {
            _debounce?.cancel();
            _debounce = Timer(const Duration(milliseconds: 300), () {
              if (!mounted) return;
              setState(() => _inviteQuery = v.trim());
              _loadDoctors(reset: true);
            });
          },
        ),
        const SizedBox(height: AppSpacing.sm),
        if (_loadingDoctors && _doctorOptions.isEmpty)
          const Center(child: Padding(padding: EdgeInsets.all(AppSpacing.md), child: CircularProgressIndicator()))
        else if (_doctorLoadError != null && _doctorOptions.isEmpty)
          OutlinedButton.icon(onPressed: () => _loadDoctors(reset: true), icon: const Icon(Icons.refresh), label: const Text('Retry doctor list'))
        else if (_doctorOptions.isEmpty)
          Text('No doctors are available in the event Headquarters.', style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
        else
          Container(
            decoration: BoxDecoration(border: Border.all(color: scheme.outlineVariant), borderRadius: BorderRadius.circular(AppRadius.md)),
            child: Column(children: [
              for (final doctor in _doctorOptions)
                _inviteRow(doctor.id, doctor.name,
                    [doctor.specialty, doctor.city].where((value) => value.isNotEmpty).join(' · '),
                    doctor.alreadyInvited || ev.invitedDoctorIds.contains(doctor.id), scheme),
              if (_doctorCursor != null)
                TextButton(onPressed: _loadingDoctors ? null : () => _loadDoctors(reset: false), child: Text(_loadingDoctors ? 'Loading…' : 'Load more')),
            ]),
          ),
      ],
    );
  }

  Widget _inviteRow(String id, String name, String subtitle, bool already,
          ColorScheme scheme) =>
      ListTile(
        dense: true,
        title: Text(name,
            style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w600),
            maxLines: 1,
            overflow: TextOverflow.ellipsis),
        subtitle: subtitle.isEmpty
            ? null
            : Text(subtitle,
                style: AppTextStyles.labelSm
                    .copyWith(color: scheme.onSurfaceVariant)),
        trailing: already
            // The register route upserts, so inviting again would reset a
            // confirmed doctor back to "invited".
            ? Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.check_circle_outline,
                      size: 14, color: scheme.onSurfaceVariant),
                  const SizedBox(width: 4),
                  Text('Invited',
                      style: AppTextStyles.labelSm
                          .copyWith(color: scheme.onSurfaceVariant)),
                ],
              )
            : TextButton.icon(
                onPressed: _busy ? null : () => _invite(id, name),
                icon: const Icon(Icons.person_add_alt_1_outlined, size: 14),
                label: const Text('Invite'),
              ),
      );

  Widget _registrationCard(EventRegistration r, ColorScheme scheme) {
    final expanded = _expandedFeedback == r.id;
    final pending = _pendingRegId == r.id;

    return PrCard(
      accentColor: regStatusColor(r.status),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(r.displayName,
                        style: AppTextStyles.bodyMd
                            .copyWith(fontWeight: FontWeight.w600),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis),
                    Text(r.isDoctor ? 'Doctor' : 'Rep',
                        style: AppTextStyles.labelSm
                            .copyWith(color: scheme.onSurfaceVariant)),
                  ],
                ),
              ),
              if (pending)
                const Padding(
                  padding: EdgeInsets.only(right: AppSpacing.sm),
                  child: SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(strokeWidth: 2)),
                )
              else
                PrBadge(r.status.label, tone: regStatusTone(r.status)),
              IconButton(
                tooltip: r.hasFeedback ? 'View / edit feedback' : 'Add feedback',
                visualDensity: VisualDensity.compact,
                icon: Icon(
                  r.hasFeedback
                      ? Icons.chat_bubble
                      : Icons.chat_bubble_outline,
                  size: 16,
                  color: r.hasFeedback ? AppColors.brand500 : scheme.onSurfaceVariant,
                ),
                onPressed: () =>
                    setState(() => _expandedFeedback = expanded ? null : r.id),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          // Status is changed inline. `PATCH /registrations/:regId` is
          // `app.authenticate`, so this is not manager-only.
          SizedBox(
            height: 32,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                for (final s in RegStatus.values)
                  Padding(
                    padding: const EdgeInsets.only(right: 5),
                    child: ChoiceChip(
                      label: Text(s.label),
                      selected: r.status == s,
                      showCheckmark: false,
                      visualDensity: VisualDensity.compact,
                      selectedColor: regStatusColor(s),
                      labelStyle: AppTextStyles.labelSm.copyWith(
                        fontWeight: FontWeight.w600,
                        color: r.status == s ? Colors.white : null,
                      ),
                      onSelected: pending ? null : (_) => _setStatus(r, s),
                    ),
                  ),
              ],
            ),
          ),
          if (expanded) ...[
            const SizedBox(height: AppSpacing.sm),
            _FeedbackEditor(
              key: ValueKey('fb-${r.id}'),
              initial: r.feedback ?? '',
              onSave: (text) => _saveFeedback(r, text),
            ),
          ] else if (r.hasFeedback) ...[
            const SizedBox(height: 6),
            Text(r.feedback!,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style:
                    AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
          ],
        ],
      ),
    );
  }

  Widget _sectionLabel(String text, ColorScheme scheme) => Text(
        text.toUpperCase(),
        style: AppTextStyles.labelSm.copyWith(
          fontWeight: FontWeight.w800,
          letterSpacing: 1.2,
          color: scheme.onSurfaceVariant,
        ),
      );
}

/// Post-event feedback for one attendee.
///
/// Web saves on blur. A phone keyboard dismisses without a reliable blur, so
/// this offers an explicit Save as well and still saves on focus loss.
class _FeedbackEditor extends StatefulWidget {
  const _FeedbackEditor({required this.initial, required this.onSave, super.key});
  final String initial;
  final ValueChanged<String> onSave;

  @override
  State<_FeedbackEditor> createState() => _FeedbackEditorState();
}

class _FeedbackEditorState extends State<_FeedbackEditor> {
  late final _controller = TextEditingController(text: widget.initial);
  final _focus = FocusNode();

  @override
  void initState() {
    super.initState();
    _focus.addListener(_onFocusChange);
  }

  void _onFocusChange() {
    if (!_focus.hasFocus) widget.onSave(_controller.text);
  }

  @override
  void dispose() {
    _focus.removeListener(_onFocusChange);
    _focus.dispose();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _controller,
          focusNode: _focus,
          maxLines: 3,
          maxLength: EventsApi.maxFeedbackLength,
          decoration: const InputDecoration(
            labelText: 'Post-event feedback',
            hintText: 'Notes from this attendee…',
            isDense: true,
          ),
        ),
        Align(
          alignment: Alignment.centerRight,
          child: TextButton(
            onPressed: () {
              _focus.unfocus();
              widget.onSave(_controller.text);
            },
            child: const Text('Save feedback'),
          ),
        ),
        Text('Also saves when you tap away.',
            style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
      ],
    );
  }
}
