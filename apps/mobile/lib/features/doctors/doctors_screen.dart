import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api/dio_client.dart';
import '../../core/api/visits_api.dart';
import '../../core/location/geofence_validator.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/launch_phone.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/doctor_list_item_card.dart';
import '../../shared/widgets/empty_state_widget.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/record_action_sheet.dart';
import '../../shared/widgets/client_placement_filter.dart';
import 'add_doctor_sheet.dart';

class DoctorsScreen extends ConsumerStatefulWidget {
  const DoctorsScreen({super.key});

  @override
  ConsumerState<DoctorsScreen> createState() => _DoctorsScreenState();
}

class _DoctorsScreenState extends ConsumerState<DoctorsScreen> {
  String _search = '';
  String get _directoryKey => jsonEncode({if (_search.isNotEmpty) 'search':_search,if (_tier != null) 'tier':_tier,if (_placementFilter.headquarterId != null) 'headquarterId':_placementFilter.headquarterId,if (_placementFilter.routeId != null) 'routeId':_placementFilter.routeId,if (_placementFilter.areaId != null) 'areaId':_placementFilter.areaId});
  String? _tier;
  ClientPlacementFilterValue _placementFilter = const ClientPlacementFilterValue();

  /// Last known device fix, used to show a real distance to each doctor.
  ///
  /// `getLastKnownPosition` deliberately — it reads a cached fix and never
  /// prompts for permission or wakes the GPS, so opening the directory stays
  /// instant. When there is no cached fix the distance badge is simply omitted.
  Position? _devicePosition;

  @override
  void initState() {
    super.initState();
    unawaited(_loadLastKnownPosition());
  }

  Future<void> _loadLastKnownPosition() async {
    try {
      final permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied ||
          permission == LocationPermission.deniedForever) {
        return;
      }
      final position = await Geolocator.getLastKnownPosition();
      if (position != null && mounted) setState(() => _devicePosition = position);
    } catch (_) {
      // No fix available — the list renders without distances.
    }
  }

  Color _tierColor(String? tier) => switch (tier) {
        'A' => AppColors.brand500,
        'B' => AppColors.info,
        'C' => AppColors.warning,
        _ => AppColors.textMutedLight,
      };

  void _openActions(Doctor doctor) {
    RecordActionSheet.show(
      context,
      title: doctor.name,
      subtitle: [doctor.specialty, doctor.hospital, doctor.city]
          .whereType<String>()
          .where((value) => value.isNotEmpty)
          .join(' · '),
      badge: doctor.tier == null
          ? null
          : PrBadge('Category ${doctor.tier}', tone: PrBadgeTone.brand),
      actions: [
        RecordAction(
          icon: Icons.person_outline,
          label: 'View full profile',
          onTap: () => context.push('/doctors/${doctor.id}'),
        ),
        if (_canWrite)
          RecordAction(
            icon: Icons.edit_outlined,
            label: 'Edit details',
            onTap: () => _openForm(doctor: doctor),
          ),
        RecordAction(
          icon: Icons.add_location_alt_outlined,
          label: 'Log visit',
          description: 'Record a visit that happened today',
          onTap: () => context.push('/visits/new?doctorId=${doctor.id}'),
        ),
        RecordAction(
          icon: Icons.event_outlined,
          label: 'Plan visit',
          description: 'Schedule one for a future date',
          onTap: () => context.push('/visits/new?doctorId=${doctor.id}&mode=plan'),
        ),
        if ((doctor.phone ?? '').isNotEmpty)
          RecordAction(
            icon: Icons.phone_outlined,
            label: 'Call',
            description: doctor.phone,
            onTap: () => launchPhone(context, doctor.phone!),
          ),
      ],
    );
  }

  /// Opens the create/edit form. [doctor] null creates.
  Future<void> _openForm({Doctor? doctor}) async {
    DoctorDraft? initial;
    if (doctor != null) {
      // The list row is a summary — it carries 8 of the record's 27 fields.
      // Opening the form from it directly would show blanks for the address
      // and classification, and saving would wipe them. Fetch the full record
      // first.
      try {
        final response =
            await ref.read(apiClientProvider).get<dynamic>('/doctors/${doctor.id}');
        if (response.data is Map<String, dynamic>) {
          initial = DoctorDraft.fromJson(response.data as Map<String, dynamic>);
        }
      } catch (_) {
        if (mounted) {
          showAppSnack(context, 'Could not open that doctor for editing', error: true);
        }
        return;
      }
    }
    if (!mounted) return;

    await showModalBottomSheet<void>(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => AddDoctorSheet(
        initial: initial,
        // Whole families, not `doctorDirectoryProvider(_directoryKey)`.
        //
        // This screen's list is `doctorDirectoryProvider`, keyed by its
        // filters. The pickers elsewhere — visit logging, tour plan's day
        // editor and stop picker, RCPA's form and filters, samples, expenses —
        // read `doctorsQueryProvider`, keyed by search string, and almost all
        // of them the unfiltered `''` key. Invalidating only what this screen
        // shows left a newly added doctor missing everywhere else until the
        // app restarted.
        onSaved: () {
          ref.invalidate(doctorDirectoryProvider);
          ref.invalidate(doctorsQueryProvider);
        },
      ),
    );
  }

  bool get _canWrite {
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('doctors', AccessLevel.write);
  }

  @override
  Widget build(BuildContext context) {
    final directory = ref.watch(doctorDirectoryProvider(_directoryKey));
    final doctors = directory.whenData((page) => page.items);
    return Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested Scaffold
      // resizing again subtracted the keyboard height a second time, leaving a
      // blank band that size between the content and the keyboard whenever a
      // field here was focused — the same fix visits_list_screen carries.
      resizeToAvoidBottomInset: false,
      floatingActionButton: _canWrite
          ? FloatingActionButton.extended(
              onPressed: () => _openForm(),
              icon: const Icon(Icons.person_add_alt_1_rounded),
              label: const Text('Add doctor'),
            )
          : null,
      body: doctors.when(
        loading: () => const AdaptivePage(
          child: Column(
            children: [SkeletonCard(height: 72), SkeletonCard(height: 72), SkeletonCard(height: 72)],
          ),
        ),
        error: (error, _) => PrErrorView.from(
          error,
          onRetry: () => ref.invalidate(doctorDirectoryProvider(_directoryKey)),
        ),
        data: (items) {
          final placementByDoctor = <String, ClientPlacementRecord>{
            for (final doctor in items)
              doctor.id: ClientPlacementRecord(
                headquarterId: doctor.territoryId,
                headquarterName: doctor.territory,
                routeId: doctor.orgPlacement?['route'] is Map ? (doctor.orgPlacement!['route'] as Map)['id']?.toString() : null,
                routeName: doctor.orgPlacement?['route'] is Map ? (doctor.orgPlacement!['route'] as Map)['name']?.toString() : null,
                areaId: doctor.orgPlacement?['area'] is Map ? (doctor.orgPlacement!['area'] as Map)['id']?.toString() : null,
                areaName: doctor.orgPlacement?['area'] is Map ? (doctor.orgPlacement!['area'] as Map)['name']?.toString() : null,
              ),
          };
          final placementFiltered = items.where((doctor) => _placementFilter.matches(placementByDoctor[doctor.id]!)).toList();
          final filtered = _tier == null ? placementFiltered : placementFiltered.where((doctor) => doctor.tier == _tier).toList();
          // One column at every width. The old MasterDetail split showed a
          // detail pane above 720px, so the same screen behaved differently
          // depending on how the device was held.
          return _DoctorDirectory(
            doctors: filtered,
            categorySource: placementFiltered,
            counts: directory.valueOrNull?.counts ?? const {},
            search: _search,
            tier: _tier,
            tierColor: _tierColor,
            onSearch: (value) => setState(() => _search = value),
            onTier: (value) => setState(() => _tier = value),
            onRefresh: () async => ref.invalidate(doctorDirectoryProvider(_directoryKey)),
            onSelected: _openActions,
            onAdd: _canWrite ? () => _openForm() : null,
            devicePosition: _devicePosition,
            placementRecords: placementByDoctor.values.toList(),
            placementFilter: _placementFilter,
            onPlacementFilter: (value) => setState(() => _placementFilter = value),
          );
        },
      ),
    );
  }
}

class _DoctorDirectory extends StatelessWidget {
  const _DoctorDirectory({
    required this.doctors,
    required this.categorySource,
    required this.counts,
    required this.search,
    required this.tier,
    required this.tierColor,
    required this.onSearch,
    required this.onTier,
    required this.onRefresh,
    required this.onSelected,
    required this.onAdd,
    required this.devicePosition,
    required this.placementRecords,
    required this.placementFilter,
    required this.onPlacementFilter,
  });

  final List<Doctor> doctors;
  final List<Doctor> categorySource;
  final Map<String,int> counts;
  final String search;
  final String? tier;
  final Color Function(String?) tierColor;
  final ValueChanged<String> onSearch;
  final ValueChanged<String?> onTier;
  final Future<void> Function() onRefresh;
  final ValueChanged<Doctor> onSelected;

  /// Null when the RBAC matrix denies write — the empty state then drops its
  /// call to action rather than offering a button that cannot work.
  final VoidCallback? onAdd;

  /// Last known device fix, or null when unavailable.
  final Position? devicePosition;
  final List<ClientPlacementRecord> placementRecords;
  final ClientPlacementFilterValue placementFilter;
  final ValueChanged<ClientPlacementFilterValue> onPlacementFilter;

  /// Straight-line distance from the device to [doctor], or null.
  ///
  /// Returns null unless both a device fix and doctor coordinates exist, so an
  /// absent distance shows no badge rather than a placeholder. Reuses the
  /// haversine already used for geofence validation.
  String? distanceLabel(Doctor doctor) {
    final device = devicePosition;
    final lat = doctor.latitude;
    final lng = doctor.longitude;
    if (device == null || lat == null || lng == null) return null;

    final metres = GeofenceValidator.haversineMeters(
      device.latitude,
      device.longitude,
      lat,
      lng,
    );
    if (metres < 1000) return '${metres.round()} m';
    return '${(metres / 1000).toStringAsFixed(1)} km';
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
          child: Row(
            children: [
              Expanded(
                child: PrSearchField(
                  hintText: 'Search doctors…',
                  recentKey: 'doctors',
                  initialValue: search,
                  onChanged: onSearch,
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              ClientPlacementFilterButton(
                records: placementRecords,
                value: placementFilter,
                onChanged: onPlacementFilter,
              ),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.only(left: AppSpacing.lg, bottom: AppSpacing.sm),
          child: PrFilterChips<String>(
            selected: tier,
            onSelected: onTier,
            options: [
              PrFilterOption(value: null, label: 'All', count: counts['all'] ?? categorySource.length),
              for (final t in const ['A', 'B', 'C'])
                PrFilterOption(
                  value: t,
                  label: 'Category $t',
                  count: counts[t] ?? categorySource.where((d) => d.tier == t).length,
                ),
            ],
          ),
        ),
        Expanded(
          child: doctors.isEmpty
              ? EmptyStateWidget(
                  title: 'No doctors found',
                  subtitle: onAdd == null
                      ? 'No doctors match this view yet.'
                      : 'Add doctors in your Headquarter to start planning visits and tracking coverage.',
                  icon: Icons.medical_services_rounded,
                  // This button existed with `onPrimaryAction: () {}` — it
                  // looked like the way to add a doctor and did nothing.
                  primaryActionLabel: onAdd == null ? null : 'Add doctor',
                  onPrimaryAction: onAdd,
                )
              : PrRefreshIndicator(
                  onRefresh: onRefresh,
                  child: ListView.builder(
                    padding: const EdgeInsets.fromLTRB(AppSpacing.md, AppSpacing.sm, AppSpacing.md, AppSpacing.xl),
                    itemCount: doctors.length,
                    itemBuilder: (context, index) {
                      final doctor = doctors[index];
                      return DoctorListItemCard(
                        name: doctor.name,
                        specialization: [doctor.qualification, doctor.specialty].whereType<String>().where((s) => s.trim().isNotEmpty).join(' · '),
                        hospital: doctor.hospital ?? '',
                        territory: doctor.placementPath,
                        // Real distance from the device to the doctor, or
                        // nothing. `outstandingAmount` and `prescriptionShare`
                        // used to be derived from the row index and rendered
                        // exactly like genuine figures — a rep could have
                        // routed their day around an invented number. No API
                        // field backs either, so they are gone.
                        distance: distanceLabel(doctor),
                        lastVisit: doctor.lastVisitAt != null
                            ? DateFormat('dd MMM').format(doctor.lastVisitAt!)
                            : 'None',
                        onTap: () => onSelected(doctor),
                        onStartVisit: () => context.push('/visits/new?doctorId=${doctor.id}'),
                        onCall: (doctor.phone ?? '').isEmpty
                            ? null
                            : () => launchPhone(context, doctor.phone!),
                      );
                    },
                  ),
                ),
        ),
      ],
    );
  }
}

