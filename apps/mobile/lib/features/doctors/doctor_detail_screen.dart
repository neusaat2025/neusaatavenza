import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api/dio_client.dart';
import '../../core/api/visits_api.dart';
import '../../core/api/rcpa_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/client_location_map.dart';
import '../ai/visit_prep/visit_prep_card.dart';
import '../ai/visit_prep/visit_prep_service.dart';
import '../doctors/add_doctor_sheet.dart';
import '../orders/quick_customer_order.dart';

class DoctorDetailScreen extends ConsumerStatefulWidget {
  const DoctorDetailScreen({required this.doctorId, super.key});
  final String doctorId;

  @override
  ConsumerState<DoctorDetailScreen> createState() => _DoctorDetailScreenState();
}

class _DoctorDetailScreenState extends ConsumerState<DoctorDetailScreen> {
  Map<String, dynamic>? _doctor;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    final dio = ref.read(apiClientProvider);
    try {
      final res = await dio.get<dynamic>('/doctors/${widget.doctorId}');
      if (res.statusCode == 200 && res.data is Map<String, dynamic>) {
        if (mounted) {
          setState(() {
            _doctor = res.data as Map<String, dynamic>;
            _loading = false;
          });
        }
      } else {
        if (mounted) {
          setState(() {
            _error = 'Doctor not found';
            _loading = false;
          });
        }
      }
    } on DioException catch (e) {
      if (mounted) {
        setState(() {
          _error = e.message ?? 'Network error';
          _loading = false;
        });
      }
    }
  }

  VisitPrepInput _buildInput(Map<String, dynamic> d) {
    final visits = (d['visits'] as List?) ?? const [];
    final recentNotes = visits
        .map((v) => v is Map ? v['notes']?.toString() : null)
        .where((s) => s != null && s.isNotEmpty)
        .cast<String>()
        .take(3)
        .toList();
    return VisitPrepInput(
      doctorName: d['name']?.toString() ?? '—',
      specialty: d['specialty']?.toString() ?? '—',
      tier: d['tier']?.toString() ?? 'C',
      recentNotes: recentNotes,
      competitorSummary: 'No recent competitor activity on record.',
      pendingCommitments: const [],
    );
  }

  Future<void> _confirmDelete(
      Map<String, dynamic> doctor, int visitCount) async {
    final name = doctor['name']?.toString() ?? 'this doctor';
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Delete doctor'),
        content: Text(
          visitCount > 0
              // Same warning web gives: the server may refuse when history is
              // attached, so say so before the attempt rather than after.
              ? 'Delete $name?\n\n$visitCount visit${visitCount == 1 ? '' : 's'} are linked to this doctor. '
                  'The server may block the delete.'
              : 'Delete $name? This cannot be undone.',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    try {
      await ref
          .read(apiClientProvider)
          .delete<dynamic>('/doctors/${widget.doctorId}');
      if (!mounted) return;
      context.pop();
      showAppSnack(context, '$name deleted');
    } on DioException catch (error) {
      if (!mounted) return;
      final status = error.response?.statusCode;
      showAppSnack(
        context,
        switch (status) {
          403 => 'Only an admin can delete doctors.',
          409 => 'This doctor has linked records and cannot be deleted.',
          _ =>
            'Could not delete the doctor${status == null ? '' : ' ($status)'}.',
        },
        error: true,
      );
    }
  }

  void _openEditSheet() {
    final d = _doctor;
    if (d == null) return;
    showModalBottomSheet(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      // fromJson so every field the API returns pre-fills — the hand-written
      // mapping here only carried 8 of 27, so editing a doctor silently
      // discarded their address and classification.
      builder: (_) => AddDoctorSheet(
        initial: DoctorDraft.fromJson(d),
        onSaved: () {
          _load();
          // Editing from the detail screen changes the same master record the
          // pickers cache, so it has to propagate identically.
          ref.invalidate(doctorsQueryProvider);
          ref.invalidate(doctorDirectoryProvider);
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return Scaffold(
        appBar: AppBar(),
        body: const Center(child: CircularProgressIndicator()),
      );
    }
    if (_error != null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Doctor')),
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(_error!, style: AppTextStyles.bodyMd),
              const SizedBox(height: AppSpacing.md),
              FilledButton(onPressed: _load, child: const Text('Retry')),
            ],
          ),
        ),
      );
    }

    final d = _doctor!;
    final tier = d['tier']?.toString() ?? 'C';
    final visits = (d['visits'] as List?) ?? const [];
    final visitCount = visits.length;
    final lastVisit = visits.isNotEmpty
        ? DateTime.tryParse(visits.first is Map
            ? (visits.first as Map)['scheduledAt']?.toString() ?? ''
            : '')
        : null;
    final aiAllowed = ref.watch(permissionsProvider).valueOrNull?.canAi() == true;
    // RCPA is a Pro feature: no tab when the company's plan leaves it out.
    final rcpaAllowed = ref.watch(permissionsProvider).valueOrNull?.can('rcpa') == true;
    final tabs = <Tab>[
      const Tab(text: 'History'),
      if (rcpaAllowed) const Tab(text: 'RCPA'),
      if (aiAllowed) const Tab(text: 'Visit Prep'),
      const Tab(text: 'Info'),
    ];

    return DefaultTabController(
      length: tabs.length,
      child: Scaffold(
      body: NestedScrollView(
        headerSliverBuilder: (context, innerBoxIsScrolled) => [
          SliverAppBar(
            expandedHeight: 220,
            pinned: true,
            forceElevated: innerBoxIsScrolled,
            leading: IconButton(
              icon: const Icon(Icons.arrow_back, color: Colors.white),
              onPressed: () => context.pop(),
            ),
            actions: [
              IconButton(
                icon: const Icon(Icons.edit_outlined, color: Colors.white),
                onPressed: _openEditSheet,
              ),
              // DELETE /doctors/:id is requireRole(["admin","super_admin"]),
              // so anyone below that would only ever receive a 403. `full` is
              // the matrix level that corresponds.
              if (ref
                      .watch(permissionsProvider)
                      .valueOrNull
                      ?.can('doctors', AccessLevel.full) ??
                  false)
                IconButton(
                  tooltip: 'Delete doctor',
                  icon: const Icon(Icons.delete_outline, color: Colors.white),
                  onPressed: () => _confirmDelete(d, visitCount),
                ),
            ],
            flexibleSpace: FlexibleSpaceBar(
              collapseMode: CollapseMode.pin,
              background: _HeroHeader(
                  doctor: d,
                  tier: tier,
                  visitCount: visitCount,
                  lastVisit: lastVisit),
            ),
            bottom: TabBar(
              tabs: tabs,
              labelColor: Colors.white,
              unselectedLabelColor: Colors.white60,
              indicatorColor: Colors.white,
              indicatorWeight: 2.5,
            ),
          ),
        ],
        body: TabBarView(
          children: [
            _HistoryTab(visits: visits),
            if (rcpaAllowed) _RcpaTab(doctorId: widget.doctorId),
            if (aiAllowed) _VisitPrepTab(doctorId: widget.doctorId, input: _buildInput(d)),
            _InfoTab(doctor: d),
          ],
        ),
      ),
      floatingActionButton: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.end, children: [
        if (d['isActive'] != false) Material(color: Theme.of(context).colorScheme.surface, borderRadius: BorderRadius.circular(24), child: QuickCustomerOrder(customerType: 'doctor', customerId: widget.doctorId, customerName: d['name']?.toString() ?? 'Doctor')),
        const SizedBox(height: 8),
        FloatingActionButton.extended(
        icon: const Icon(Icons.add),
        label: Text(
            'Log visit for Dr. ${(d['name'] ?? '').toString().split(' ').first}'),
        onPressed: () =>
            context.push('/visits/new?doctorId=${widget.doctorId}'),
        ),
      ]),
      ),
    );
  }
}

// ── Hero header ───────────────────────────────────────────────────────────────

class _HeroHeader extends StatelessWidget {
  const _HeroHeader(
      {required this.doctor,
      required this.tier,
      required this.visitCount,
      this.lastVisit});
  final Map<String, dynamic> doctor;
  final String tier;
  final int visitCount;
  final DateTime? lastVisit;

  PrBadgeTone _tierTone() => switch (tier) {
        'A' => PrBadgeTone.success,
        'B' => PrBadgeTone.warning,
        _ => PrBadgeTone.neutral,
      };

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: const BoxDecoration(
        gradient: AppGradients.aurora,
      ),
      padding: EdgeInsets.fromLTRB(
        AppSpacing.lg,
        MediaQuery.of(context).padding.top + 56,
        AppSpacing.lg,
        AppSpacing.lg,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      doctor['name']?.toString() ?? '—',
                      style: AppTextStyles.displayMd
                          .copyWith(color: Colors.white, height: 1.2),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      [doctor['specialty'], doctor['hospital']]
                          .whereType<String>()
                          .join(' · '),
                      style:
                          AppTextStyles.bodyMd.copyWith(color: Colors.white70),
                    ),
                  ],
                ),
              ),
              PrBadge('Category $tier', tone: _tierTone()),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              _StatChip(label: '$visitCount', sublabel: 'visits'),
              const SizedBox(width: AppSpacing.md),
              _StatChip(
                label: lastVisit != null
                    ? DateFormat('d MMM').format(lastVisit!)
                    : '—',
                sublabel: 'last visit',
              ),
              const SizedBox(width: AppSpacing.md),
              if ((doctor['city'] as String?)?.isNotEmpty ?? false)
                _StatChip(label: doctor['city'] as String, sublabel: 'city'),
            ],
          ),
        ],
      ),
    );
  }
}

class _StatChip extends StatelessWidget {
  const _StatChip({required this.label, required this.sublabel});
  final String label;
  final String sublabel;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.15),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Column(
        children: [
          Text(label,
              style: AppTextStyles.headingSm.copyWith(color: Colors.white)),
          Text(sublabel,
              style: AppTextStyles.labelSm.copyWith(color: Colors.white70)),
        ],
      ),
    );
  }
}

// ── History tab ───────────────────────────────────────────────────────────────

class _HistoryTab extends StatelessWidget {
  const _HistoryTab({required this.visits});
  final List<dynamic> visits;

  static Color _accent(String s) => switch (s) {
        'completed' => AppColors.success,
        'in_progress' => AppColors.brand500,
        'missed' => AppColors.danger,
        _ => AppColors.textMutedLight,
      };

  static PrBadgeTone _tone(String s) => switch (s) {
        'completed' => PrBadgeTone.success,
        'in_progress' => PrBadgeTone.brand,
        'missed' => PrBadgeTone.danger,
        _ => PrBadgeTone.neutral,
      };

  @override
  Widget build(BuildContext context) {
    if (visits.isEmpty) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(AppSpacing.xl),
          child: Text('No visits recorded yet.', style: AppTextStyles.bodyMd),
        ),
      );
    }

    final fmt = DateFormat('EEE, d MMM · h:mm a');
    return ListView.separated(
      padding: const EdgeInsets.all(AppSpacing.lg),
      itemCount: visits.length,
      separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
      itemBuilder: (_, i) {
        final v = visits[i] as Map<String, dynamic>;
        final dt = DateTime.tryParse(v['scheduledAt']?.toString() ?? '');
        final status = v['status']?.toString() ?? 'planned';
        return PrCard(
          accentColor: _accent(status),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(dt != null ? fmt.format(dt.toLocal()) : '—',
                        style: AppTextStyles.headingSm),
                    if (v['notes'] != null && v['notes'].toString().isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Text(
                          v['notes'].toString(),
                          style: AppTextStyles.bodySm.copyWith(
                              color: Theme.of(context)
                                  .colorScheme
                                  .onSurfaceVariant),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                  ],
                ),
              ),
              PrBadge(status.toUpperCase(), tone: _tone(status)),
            ],
          ),
        );
      },
    );
  }
}

// ── RCPA tab ──────────────────────────────────────────────────────────────────

class _RcpaTab extends ConsumerWidget {
  const _RcpaTab({required this.doctorId});
  final String doctorId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rcpa = ref.watch(rcpaByDoctorProvider(doctorId));
    return rcpa.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => Center(
          child: Text('Failed to load RCPA: $e', style: AppTextStyles.bodyMd)),
      data: (entries) {
        if (entries.isEmpty) {
          return const Center(
            child: Padding(
              padding: EdgeInsets.all(AppSpacing.xl),
              child: Text('No competitor data recorded for this doctor.',
                  style: AppTextStyles.bodyMd),
            ),
          );
        }
        return ListView.separated(
          padding: const EdgeInsets.all(AppSpacing.lg),
          itemCount: entries.length,
          separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
          itemBuilder: (_, i) {
            final e = entries[i];
            return PrCard(
              accentColor: AppColors.warning,
              child: Row(
                children: [
                  Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: AppColors.warning.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(AppRadius.md),
                    ),
                    child: const Icon(Icons.local_pharmacy_outlined,
                        color: AppColors.warning, size: 20),
                  ),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(e.brand, style: AppTextStyles.headingSm),
                        Text(e.company,
                            style: AppTextStyles.bodySm.copyWith(
                                color: Theme.of(context)
                                    .colorScheme
                                    .onSurfaceVariant)),
                      ],
                    ),
                  ),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Text('${e.qtyPerMonth}',
                          style: AppTextStyles.headingMd
                              .copyWith(color: AppColors.warning)),
                      Text('/ mo',
                          style: AppTextStyles.labelSm.copyWith(
                              color: Theme.of(context)
                                  .colorScheme
                                  .onSurfaceVariant)),
                    ],
                  ),
                ],
              ),
            );
          },
        );
      },
    );
  }
}

// ── Visit Prep tab ────────────────────────────────────────────────────────────

class _VisitPrepTab extends StatelessWidget {
  const _VisitPrepTab({required this.doctorId, required this.input});
  final String doctorId;
  final VisitPrepInput input;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(AppSpacing.lg),
      children: [VisitPrepCard(doctorId: doctorId, input: input)],
    );
  }
}

// ── Info tab ──────────────────────────────────────────────────────────────────

class _InfoTab extends StatelessWidget {
  const _InfoTab({required this.doctor});
  final Map<String, dynamic> doctor;

  /// "12 March" — day and month only, matching web. Null when absent or
  /// unparseable, so the row is omitted rather than showing a raw timestamp.
  static String? _formatDay(dynamic raw) {
    final text = raw?.toString();
    if (text == null || text.isEmpty) return null;
    final date = DateTime.tryParse(text);
    return date == null ? null : DateFormat('d MMMM').format(date);
  }

  static String? _text(dynamic value) {
    final text = value?.toString().trim() ?? '';
    return text.isEmpty ? null : text;
  }

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(AppSpacing.lg),
      children: [
        PrCard(
          elevated: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('Contact Information', style: AppTextStyles.headingMd),
              const SizedBox(height: AppSpacing.md),
              if (_text(doctor['salutation']) != null || _text(doctor['firstName']) != null || _text(doctor['lastName']) != null)
                _InfoRow(icon: Icons.person_outline, label: 'Full name', value: [doctor['salutation'], doctor['firstName'], doctor['lastName']].where((v) => _text(v) != null).join(' ')),
              if (_text(doctor['gender']) != null)
                _InfoRow(icon: Icons.person_outline, label: 'Gender', value: _text(doctor['gender'])!),
              if (_text(doctor['qualification']) != null)
                _InfoRow(icon: Icons.school_outlined, label: 'Qualification', value: _text(doctor['qualification'])!),
              if ((doctor['phone'] as String?)?.isNotEmpty ?? false)
                _InfoRow(
                    icon: Icons.phone_outlined,
                    label: 'Phone',
                    value: doctor['phone'] as String),
              if ((doctor['email'] as String?)?.isNotEmpty ?? false)
                _InfoRow(
                    icon: Icons.mail_outlined,
                    label: 'Email',
                    value: doctor['email'] as String),
              if ((doctor['city'] as String?)?.isNotEmpty ?? false)
                _InfoRow(
                    icon: Icons.location_on_outlined,
                    label: 'City',
                    value: doctor['city'] as String),
              if ((doctor['hospital'] as String?)?.isNotEmpty ?? false)
                _InfoRow(
                    icon: Icons.local_hospital_outlined,
                    label: 'Hospital',
                    value: doctor['hospital'] as String),
              _InfoRow(
                icon: Icons.health_and_safety_outlined,
                label: 'Practice type',
                value: doctor['division'] == 'veterinary'
                    ? 'Veterinary medicine'
                    : 'Human medicine',
              ),
              if (_text(doctor['doctorType']) != null)
                _InfoRow(icon: Icons.badge_outlined, label: 'Doctor type', value: _text(doctor['doctorType'])!.replaceAll('_', ' ')),
              if ((doctor['specialty'] as String?)?.isNotEmpty ?? false)
                _InfoRow(
                    icon: Icons.medical_services_outlined,
                    label: 'Specialty',
                    value: doctor['specialty'] as String),
              if ((doctor['state'] as String?)?.isNotEmpty ?? false)
                _InfoRow(
                    icon: Icons.map_outlined,
                    label: 'State',
                    value: doctor['state'] as String),
              if (_text(doctor['address']) != null)
                _InfoRow(icon: Icons.home_outlined, label: 'Address', value: _text(doctor['address'])!),
              for (final field in const [
                ('street1', 'Street line 1'), ('street2', 'Street line 2'),
                ('landmark', 'Landmark'), ('taluk', 'Taluk'),
                ('district', 'District'), ('pincode', 'Pincode'),
                ('territory', 'Headquarter'),
              ])
                if (_text(doctor[field.$1]) != null)
                  _InfoRow(icon: Icons.location_on_outlined, label: field.$2, value: _text(doctor[field.$1])!),
              _InfoRow(icon: Icons.category_outlined, label: 'Category', value: _text(doctor['category']) ?? _text(doctor['tier']) ?? '—'),
              if (_text(doctor['expectedBusiness']) != null)
                _InfoRow(icon: Icons.currency_rupee, label: 'Expected monthly business', value: _text(doctor['expectedBusiness'])!),
              // Birthday and anniversary drive the celebrations feature and are
              // shown on the web profile, but this screen rendered six fields
              // out of a record it fetches in full.
              if (_formatDay(doctor['dateOfBirth']) != null)
                _InfoRow(
                    icon: Icons.cake_outlined,
                    label: 'Birthday',
                    value: _formatDay(doctor['dateOfBirth'])!),
              if (_formatDay(doctor['anniversary']) != null)
                _InfoRow(
                  icon: Icons.favorite_outline,
                  label: 'Anniversary',
                  value: _formatDay(doctor['anniversary'])!,
                ),
            ],
          ),
        ),
        const SizedBox(height: AppSpacing.md),
        PrCard(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('Map location', style: AppTextStyles.headingMd),
            const SizedBox(height: AppSpacing.md),
            ClientLocationMap(
              latitude: doctor['latitude'],
              longitude: doctor['longitude'],
              addLocationPath: doctor['id'] == null ? null : '/doctors/${doctor['id']}',
            ),
          ]),
        ),
      ],
    );
  }
}

class _InfoRow extends StatelessWidget {
  const _InfoRow(
      {required this.icon, required this.label, required this.value});
  final IconData icon;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      child: Row(
        children: [
          Icon(icon, size: 16, color: AppColors.brand500),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(label,
                    style: AppTextStyles.labelSm.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant)),
                Text(value, style: AppTextStyles.bodyMd),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
