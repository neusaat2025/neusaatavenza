import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/doctor_inventory_api.dart';
import '../../core/api/schemes_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/record_action_sheet.dart';
import '../../shared/widgets/skeleton.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Trade schemes.
///
/// This was one of the modules deliberately left read-only behind the generic
/// module screen, because its `conditions` and `benefits` are free-form JSON
/// and a generic text form would have produced payloads the order engine
/// silently ignores. The shape is not actually free-form in practice: web
/// drives it from the scheme type, and that mapping is now modelled in
/// [SchemeTypeFields], which is what makes a real form possible here.
class SchemesScreen extends ConsumerStatefulWidget {
  const SchemesScreen({super.key});

  @override
  ConsumerState<SchemesScreen> createState() => _SchemesScreenState();
}

enum _StatusFilter { all, active, scheduled, expired, inactive, invalid }

class _SchemesScreenState extends ConsumerState<SchemesScreen> {
  String _query = '';
  SchemeType? _typeFilter;
  _StatusFilter _statusFilter = _StatusFilter.all;

  /// Writing a scheme is admin-only on the API (`requireRole(["admin",
  /// "super_admin"])`), and the default matrix grants only admins `full`.
  bool get _canManage {
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('schemes', AccessLevel.full);
  }

  List<Scheme> _filter(List<Scheme> all) {
    final query = _query.trim().toLowerCase();
    return all.where((scheme) {
      if (_typeFilter != null && scheme.type != _typeFilter) return false;
      switch (_statusFilter) {
        // "Active" means usable now, so an expired scheme is excluded even
        // when its stored flag is still true.
        case _StatusFilter.active:
          if (scheme.status != SchemeStatus.active) return false;
        case _StatusFilter.inactive:
          if (scheme.status != SchemeStatus.inactive) return false;
        case _StatusFilter.scheduled:
          if (scheme.status != SchemeStatus.scheduled) return false;
        case _StatusFilter.expired:
          if (scheme.status != SchemeStatus.expired) return false;
        case _StatusFilter.invalid:
          if (scheme.status != SchemeStatus.invalid) return false;
        case _StatusFilter.all:
          break;
      }
      if (query.isEmpty) return true;
      return scheme.name.toLowerCase().contains(query) ||
          scheme.summary.toLowerCase().contains(query) ||
          scheme.products.any((p) => p.name.toLowerCase().contains(query));
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    final schemes = ref.watch(schemesListProvider);
    final canManage = _canManage;

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      floatingActionButton: canManage
          ? FloatingActionButton.extended(
              onPressed: () => _openForm(),
              icon: const Icon(Icons.add_rounded),
              label: const Text('New scheme'),
            )
          : null,
      body: Column(
        children: [
          // Quick status, mirroring web's three scheme KPIs. Every figure is
          // derived from predicates the model already exposes (`status`,
          // `isExpiringThisMonth`, `usageCount`), so this reads the loaded list
          // rather than adding a request.
          _SchemeQuickStatus(schemes: schemes.valueOrNull ?? const []),
          Padding(
            padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
            child: PrSearchField(
              hintText: 'Search schemes',
              recentKey: 'schemes',
              initialValue: _query,
              onChanged: (value) => setState(() => _query = value),
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
            child: Row(
              children: [
                PrFilterChips<_StatusFilter>(
                  scrollable: false,
                  options: const [
                    PrFilterOption(value: _StatusFilter.all, label: 'All'),
                    PrFilterOption(value: _StatusFilter.active, label: 'Active'),
                    PrFilterOption(value: _StatusFilter.scheduled, label: 'Scheduled'),
                    PrFilterOption(value: _StatusFilter.expired, label: 'Expired'),
                    PrFilterOption(value: _StatusFilter.inactive, label: 'Inactive'),
                    PrFilterOption(value: _StatusFilter.invalid, label: 'Issues'),
                  ],
                  selected: _statusFilter,
                  onSelected: (value) =>
                      setState(() => _statusFilter = value ?? _StatusFilter.all),
                ),
                const SizedBox(width: AppSpacing.sm),
                PrFilterChips<SchemeType>(
                  scrollable: false,
                  options: [
                    const PrFilterOption(value: null, label: 'Any type'),
                    for (final type in SchemeType.values)
                      PrFilterOption(value: type, label: type.label),
                  ],
                  selected: _typeFilter,
                  onSelected: (value) => setState(() => _typeFilter = value),
                ),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.sm),
          Expanded(
            child: PrRefreshIndicator(
              onRefresh: () async => ref.invalidate(schemesListProvider),
              child: schemes.when(
                loading: () => const Column(
                  children: [SkeletonCard(height: 92), SkeletonCard(height: 92)],
                ),
                error: (error, _) => EmptyStateView(
                  icon: Icons.cloud_off_outlined,
                  title: 'Could not load schemes',
                  description: error is DioException && error.response?.statusCode == 403
                      ? 'Your role does not have access to trade schemes.'
                      : 'Check your connection and try again.',
                ),
                data: (all) {
                  final items = _filter(all);
                  if (items.isEmpty) {
                    return EmptyStateView(
                      icon: Icons.sell_outlined,
                      title: all.isEmpty ? 'No schemes yet' : 'No matching schemes',
                      description: all.isEmpty
                          ? 'Trade schemes discount or add free goods to secondary orders.'
                          : 'Try a different filter or search term.',
                    );
                  }
                  return ListView.separated(
                    padding: const EdgeInsets.fromLTRB(
                        AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl * 2),
                    itemCount: items.length,
                    separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                    itemBuilder: (_, i) => _SchemeCard(
                      scheme: items[i],
                      onTap: () => _openActions(items[i], canManage),
                    ),
                  );
                },
              ),
            ),
          ),
        ],
      ),
    );
  }

  void _openActions(Scheme scheme, bool canManage) {
    RecordActionSheet.show(
      context,
      title: scheme.name,
      subtitle: scheme.summary,
      badge: _StatusBadge(scheme.status),
      actions: [
        RecordAction(
          icon: Icons.description_outlined,
          label: 'View scheme',
          onTap: () => showModalBottomSheet<void>(
            context: context,
            useRootNavigator: true,
            isScrollControlled: true,
            useSafeArea: true,
            builder: (_) => _SchemeDetailSheet(scheme: scheme),
          ),
        ),
        if (canManage) ...[
          RecordAction(
            icon: Icons.edit_outlined,
            label: 'Edit scheme',
            onTap: () => _openForm(initial: scheme),
          ),
          RecordAction(
            icon: Icons.copy_all_outlined,
            label: 'Duplicate',
            description: 'Start a new scheme from this one',
            onTap: () => _openForm(initial: scheme, clone: true),
          ),
          RecordAction(
            icon: scheme.isActive ? Icons.pause_circle_outline : Icons.play_circle_outline,
            label: scheme.isActive ? 'Disable' : 'Enable',
            onTap: () => _setActive(scheme, !scheme.isActive),
          ),
          RecordAction(
            icon: Icons.delete_outline_rounded,
            label: 'Delete scheme',
            destructive: true,
            onTap: () => _confirmDelete(scheme),
          ),
        ],
      ],
    );
  }

  Future<void> _openForm({Scheme? initial, bool clone = false}) async {
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => SchemeFormSheet(initial: initial, isClone: clone),
    );
    if (saved == true) ref.invalidate(schemesListProvider);
  }

  Future<void> _setActive(Scheme scheme, bool isActive) async {
    try {
      await ref.read(schemesApiProvider).setActive(scheme.id, isActive);
      if (!mounted) return;
      showAppSnack(context, isActive ? 'Scheme enabled' : 'Scheme disabled');
      ref.invalidate(schemesListProvider);
    } on DioException catch (error) {
      if (!mounted) return;
      showAppSnack(context, _messageFor(error), error: true);
    }
  }

  Future<void> _confirmDelete(Scheme scheme) async {
    // The API refuses to remove a scheme that orders reference — it
    // deactivates instead — so the prompt should say which will happen.
    final inUse = scheme.usageCount > 0;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(inUse ? 'Deactivate scheme' : 'Delete scheme'),
        content: Text(
          inUse
              ? '"${scheme.name}" is used by ${scheme.usageCount} order'
                  '${scheme.usageCount == 1 ? '' : 's'}, so it will be deactivated '
                  'rather than deleted. Past orders keep their discounts.'
              : 'Permanently delete "${scheme.name}"? This cannot be undone.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(inUse ? 'Deactivate' : 'Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;

    try {
      final result = await ref.read(schemesApiProvider).delete(scheme.id);
      if (!mounted) return;
      showAppSnack(
        context,
        result.deactivated ? 'Scheme deactivated — it is in use' : 'Scheme deleted',
      );
      ref.invalidate(schemesListProvider);
    } on DioException catch (error) {
      if (!mounted) return;
      showAppSnack(context, _messageFor(error), error: true);
    }
  }

  static String _messageFor(DioException error) => switch (error.response?.statusCode) {
        403 => 'Only an administrator can change trade schemes.',
        404 => 'That scheme no longer exists.',
        _ => 'Could not save the change. Try again.',
      };
}

class _SchemeCard extends StatelessWidget {
  const _SchemeCard({required this.scheme, required this.onTap});
  final Scheme scheme;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final dates = DateFormat('d MMM yy');

    return PrCard(
      accentColor: switch (scheme.status) {
        SchemeStatus.active => AppColors.success,
        SchemeStatus.scheduled => AppColors.info,
        SchemeStatus.expired => AppColors.warning,
        SchemeStatus.inactive => AppColors.textMutedLight,
        SchemeStatus.invalid => AppColors.danger,
      },
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(child: Text(scheme.name, style: AppTextStyles.headingSm)),
                _StatusBadge(scheme.status),
              ],
            ),
            const SizedBox(height: 2),
            Text(scheme.summary, style: AppTextStyles.bodySm.copyWith(color: muted)),
            const SizedBox(height: AppSpacing.sm),
            Wrap(
              spacing: AppSpacing.xs,
              runSpacing: AppSpacing.xs,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                PrBadge(scheme.type.label, tone: _typeTone(scheme.type)),
                Text(
                  '${dates.format(scheme.startDate)} – ${dates.format(scheme.endDate)}',
                  style: AppTextStyles.labelSm.copyWith(color: muted),
                ),
                if (scheme.products.isNotEmpty)
                  Text('${scheme.products.length} product${scheme.products.length == 1 ? '' : 's'}',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                if (scheme.usageCount > 0)
                  Text('used ${scheme.usageCount}×',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                // Worth flagging while there is still time to extend it.
                if (scheme.isExpiringThisMonth)
                  Text('ends this month',
                      style: AppTextStyles.labelSm.copyWith(color: AppColors.warning)),
              ],
            ),
          ],
        ),
      ),
    );
  }

  static PrBadgeTone _typeTone(SchemeType type) => switch (type) {
        SchemeType.quantityBreak => PrBadgeTone.brand,
        SchemeType.flatDiscount => PrBadgeTone.success,
        SchemeType.freeGoods => PrBadgeTone.warning,
        SchemeType.valueSlab => PrBadgeTone.sales,
        SchemeType.combo => PrBadgeTone.neutral,
      };
}

class _StatusBadge extends StatelessWidget {
  const _StatusBadge(this.status);
  final SchemeStatus status;

  @override
  Widget build(BuildContext context) => switch (status) {
        SchemeStatus.active => const PrBadge('Active', tone: PrBadgeTone.success),
        SchemeStatus.scheduled => const PrBadge('Scheduled', tone: PrBadgeTone.sales),
        SchemeStatus.expired => const PrBadge('Expired', tone: PrBadgeTone.warning),
        SchemeStatus.inactive => const PrBadge('Inactive', tone: PrBadgeTone.neutral),
        SchemeStatus.invalid => const PrBadge('Configuration issue', tone: PrBadgeTone.warning),
      };
}

/// Read-only view showing the conditions and benefits in words.
class _SchemeDetailSheet extends StatelessWidget {
  const _SchemeDetailSheet({required this.scheme});
  final Scheme scheme;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final dates = DateFormat('d MMM yyyy');
    final fields = SchemeTypeFields.forType(scheme.type);

    Widget row(String label, String value) => Padding(
          padding: const EdgeInsets.only(bottom: AppSpacing.sm),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SizedBox(width: 130, child: Text(label, style: AppTextStyles.labelMd.copyWith(color: muted))),
              Expanded(child: Text(value, style: AppTextStyles.bodyMd)),
            ],
          ),
        );

    String number(num v) => v == v.roundToDouble() ? v.toInt().toString() : v.toString();

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.7,
      maxChildSize: 0.95,
      builder: (context, controller) => Material(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: ListView(
          controller: controller,
          padding: EdgeInsets.fromLTRB(20, 12, 20, 20 + sheetBottomInset(context)),
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: AppSpacing.md),
                decoration: BoxDecoration(
                  color: Theme.of(context).dividerColor,
                  borderRadius: BorderRadius.circular(AppRadius.full),
                ),
              ),
            ),
            Text(scheme.name, style: AppTextStyles.headingLg),
            const SizedBox(height: 2),
            Text(scheme.summary, style: AppTextStyles.bodyMd.copyWith(color: muted)),
            const SizedBox(height: AppSpacing.lg),
            row('Type', scheme.type.label),
            row('Status', switch (scheme.status) {
              SchemeStatus.active => 'Active',
              SchemeStatus.scheduled => 'Scheduled',
              SchemeStatus.expired => 'Expired',
              SchemeStatus.inactive => 'Inactive',
              SchemeStatus.invalid => 'Configuration issue',
            }),
            row('Applies to', scheme.scope.label),
            row('Offered to', scheme.audienceLabel),
            row('Duration', '${scheme.durationDays} calendar day${scheme.durationDays == 1 ? '' : 's'}'),
            if (scheme.validationIssues.isNotEmpty)
              Container(
                margin: const EdgeInsets.only(bottom: AppSpacing.md),
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: AppColors.warningLight,
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Text(scheme.validationIssues.join(' '), style: AppTextStyles.bodySm.copyWith(color: AppColors.warning)),
              ),
            row('Runs', '${dates.format(scheme.startDate)} – ${dates.format(scheme.endDate)}'),
            if (scheme.principalName != null) row('Principal', scheme.principalName!),
            row('Used by', '${scheme.usageCount} order${scheme.usageCount == 1 ? '' : 's'}'),
            const Divider(height: AppSpacing.xl),
            const Text('Conditions', style: AppTextStyles.headingSm),
            const SizedBox(height: AppSpacing.sm),
            if (fields.conditions.every((f) => scheme.condition(f) == null))
              Text('No conditions — applies to every qualifying order.',
                  style: AppTextStyles.bodySm.copyWith(color: muted))
            else
              for (final field in fields.conditions)
                if (scheme.condition(field) != null)
                  row(field.label, '${field.suffix ?? ''}${number(scheme.condition(field)!)}'),
            const SizedBox(height: AppSpacing.md),
            const Text('Benefits', style: AppTextStyles.headingSm),
            const SizedBox(height: AppSpacing.sm),
            for (final field in fields.benefits)
              if (scheme.benefit(field) != null)
                row(field.label,
                    '${field.suffix == '₹' ? '₹' : ''}${number(scheme.benefit(field)!)}${field.suffix == '%' ? '%' : ''}'),
            if (scheme.products.isNotEmpty) ...[
              const Divider(height: AppSpacing.xl),
              const Text('Products', style: AppTextStyles.headingSm),
              const SizedBox(height: AppSpacing.sm),
              Wrap(
                spacing: AppSpacing.xs,
                runSpacing: AppSpacing.xs,
                children: [
                  for (final product in scheme.products)
                    PrBadge(product.name, tone: PrBadgeTone.neutral),
                ],
              ),
            ] else ...[
              const Divider(height: AppSpacing.xl),
              Text('Applies to all products.',
                  style: AppTextStyles.bodySm.copyWith(color: muted)),
            ],
          ],
        ),
      ),
    );
  }
}

/// Create, edit or clone a scheme.
///
/// The condition and benefit inputs change with the type, exactly as web's
/// `TYPE_FIELDS` drives them — a flat discount asks for a percentage, free
/// goods asks for free units, and neither offers the other's fields.
class SchemeFormSheet extends ConsumerStatefulWidget {
  const SchemeFormSheet({this.initial, this.isClone = false, super.key});

  final Scheme? initial;
  final bool isClone;

  @override
  ConsumerState<SchemeFormSheet> createState() => _SchemeFormSheetState();
}

class _SchemeFormSheetState extends ConsumerState<SchemeFormSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [
              _type,
              _scope,
              _audience,
              _startDate,
              _endDate,
              // A Set mutated in place is always `==` itself; sorted so that the
              // order products were ticked in does not read as a change.
              (_productIds.toList()..sort()).join(','),
            ]);


  late final TextEditingController _name;
  late SchemeType _type;
  late SchemeScope _scope;
  late SchemeAudience _audience;
  DateTime? _startDate;
  DateTime? _endDate;
  final _values = <SchemeField, TextEditingController>{};
  final _productIds = <String>{};
  String _productSearch = '';
  bool _saving = false;
  String? _error;

  /// A clone is a new record, so it must not PATCH the source.
  bool get _isEdit => widget.initial != null && !widget.isClone;

  @override
  void initState() {
    super.initState();
    final initial = widget.initial;
    _name = TextEditingController(
      text: initial == null ? '' : (widget.isClone ? '${initial.name} (copy)' : initial.name),
    );
    _type = initial?.type ?? SchemeType.flatDiscount;
    _scope = initial?.scope ?? SchemeScope.secondary;
    _audience = _scope == SchemeScope.primary || _scope == SchemeScope.both
        ? SchemeAudience.all
        : initial?.audience ?? SchemeAudience.all;
    _startDate = initial?.startDate;
    _endDate = initial?.endDate;
    for (final field in SchemeField.values) {
      final existing = initial?.conditions[field.key] ?? initial?.benefits[field.key];
      _values[field] = TextEditingController(
        text: existing == null
            ? ''
            : (existing == existing.roundToDouble() ? existing.toInt().toString() : existing.toString()),
      );
    }
    _productIds.addAll(initial?.products.map((p) => p.id) ?? const []);
  }

  @override
  void dispose() {
    _name.dispose();
    for (final controller in _values.values) {
      controller.dispose();
    }
    super.dispose();
  }

  SchemeTypeFields get _fields => SchemeTypeFields.forType(_type);

  num? _valueOf(SchemeField field) {
    final raw = _values[field]!.text.trim();
    return raw.isEmpty ? null : num.tryParse(raw);
  }

  /// Only the fields this type exposes are collected — switching type must not
  /// smuggle a stale value from a different type's schema into the payload.
  Map<String, num> _collect(List<SchemeField> fields) {
    final out = <String, num>{};
    for (final field in fields) {
      final value = _valueOf(field);
      if (value != null) out[field.key] = value;
    }
    return out;
  }

  /// A scheme that grants nothing is meaningless, so web blocks submit until
  /// at least one benefit is filled.
  bool get _hasBenefit => _fields.benefits.any((f) => _valueOf(f) != null);

  String? get _dateError {
    if (_startDate == null || _endDate == null) return null;
    if (_endDate!.isBefore(_startDate!)) return 'End date must be on or after the start date';
    return null;
  }

  bool get _canSubmit =>
      _name.text.trim().length >= 2 &&
      _startDate != null &&
      _endDate != null &&
      _hasBenefit &&
      _dateError == null;

  Future<void> _pickDate({required bool isStart}) async {
    final now = DateTime.now();
    final initial = (isStart ? _startDate : _endDate) ?? now;
    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: DateTime(now.year - 1),
      lastDate: DateTime(now.year + 5),
    );
    if (picked == null) return;
    setState(() {
      if (isStart) {
        _startDate = picked;
        // Keep the window valid rather than leaving an error the user has to
        // work out for themselves.
        if (_endDate != null && _endDate!.isBefore(picked)) _endDate = null;
      } else {
        _endDate = picked;
      }
    });
  }

  Future<void> _save() async {
    if (!_canSubmit) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final api = ref.read(schemesApiProvider);
      final conditions = _collect(_fields.conditions);
      final benefits = _collect(_fields.benefits);
      final result = _isEdit
          ? await api.update(
              widget.initial!.id,
              name: _name.text.trim(),
              type: _type,
              scope: _scope,
              audience: _audience,
              startDate: _startDate!,
              endDate: _endDate!,
              conditions: conditions,
              benefits: benefits,
              productIds: _productIds.toList(),
            )
          : await api.create(
              name: _name.text.trim(),
              type: _type,
              scope: _scope,
              audience: _audience,
              startDate: _startDate!,
              endDate: _endDate!,
              conditions: conditions,
              benefits: benefits,
              productIds: _productIds.toList(),
            );
      if (!mounted) return;
      setState(() => _saving = false);
      if (result != null) {
        Navigator.of(context).pop(true);
      } else {
        setState(() => _error = 'The scheme could not be saved. Try again.');
      }
    } on DioException catch (error) {
      if (!mounted) return;
      final data = error.response?.data;
      final serverMessage = data is Map ? (data['message'] ?? data['error'])?.toString() : null;
      setState(() {
        _saving = false;
        _error = switch (error.response?.statusCode) {
          403 => 'Only an administrator can create or change trade schemes.',
          400 => serverMessage ?? 'Some details were rejected. Check the dates and values.',
          _ => 'Could not save the scheme. Try again.',
        };
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final dates = DateFormat('d MMM yyyy');
    final products = ref.watch(productsProvider('')).valueOrNull ?? const <ProductSummary>[];
    final search = _productSearch.trim().toLowerCase();
    final visibleProducts = search.isEmpty
        ? products
        : products.where((p) => p.name.toLowerCase().contains(search)).toList();

    return UnsavedChangesGuard(
        controllers: [_name, ..._values.values],
        alsoDirty: () => _extras.isDirty,
        child: DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.9,
        maxChildSize: 0.95,
        builder: (context, controller) => Material(
          color: theme.colorScheme.surface,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
          clipBehavior: Clip.antiAlias,
          child: ListView(
            controller: controller,
            padding: EdgeInsets.fromLTRB(20, 12, 20, 20 + sheetBottomInset(context)),
            children: [
              Center(
                child: Container(
                  width: 40,
                  height: 4,
                  margin: const EdgeInsets.only(bottom: AppSpacing.md),
                  decoration: BoxDecoration(
                    color: theme.dividerColor,
                    borderRadius: BorderRadius.circular(AppRadius.full),
                  ),
                ),
              ),
              Text(
                _isEdit
                    ? 'Edit scheme'
                    : widget.isClone
                        ? 'Duplicate scheme'
                        : 'New trade scheme',
                style: AppTextStyles.headingLg,
              ),
              const SizedBox(height: AppSpacing.lg),
              TextField(
                controller: _name,
                textCapitalization: TextCapitalization.words,
                decoration: const InputDecoration(
                  labelText: 'Scheme name *',
                  hintText: 'Cardio 10+1 Offer',
                ),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<SchemeType>(
                initialValue: _type,
                decoration: const InputDecoration(labelText: 'Type'),
                items: [
                  for (final type in SchemeType.values)
                    DropdownMenuItem(value: type, child: Text(type.label)),
                ],
                // Changing type changes which conditions and benefits exist;
                // `_collect` only reads the new type's fields, so a value typed
                // under the old type is never sent.
                onChanged: (value) => setState(() => _type = value ?? _type),
              ),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<SchemeScope>(
                initialValue: _scope,
                decoration: const InputDecoration(labelText: 'Applies to'),
                items: [
                  for (final scope in SchemeScope.values)
                    DropdownMenuItem(value: scope, child: Text(scope.label)),
                ],
                onChanged: (value) => setState(() {
                  _scope = value ?? _scope;
                  if (_scope == SchemeScope.primary || _scope == SchemeScope.both) _audience = SchemeAudience.all;
                }),
              ),
              const SizedBox(height: AppSpacing.md),
              Row(
                children: [
                  Expanded(
                    child: _DateField(
                      label: 'Start date *',
                      value: _startDate == null ? null : dates.format(_startDate!),
                      onTap: () => _pickDate(isStart: true),
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: _DateField(
                      label: 'End date *',
                      value: _endDate == null ? null : dates.format(_endDate!),
                      error: _dateError,
                      onTap: () => _pickDate(isStart: false),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: AppSpacing.lg),
              Container(
                padding: const EdgeInsets.all(AppSpacing.md),
                decoration: BoxDecoration(
                  color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                  border: Border.all(color: theme.dividerColor),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text('CONDITIONS & BENEFITS · ${_type.label.toUpperCase()}',
                        style: AppTextStyles.labelSm.copyWith(color: muted, letterSpacing: 1.2)),
                    const SizedBox(height: AppSpacing.md),
                    for (final field in [..._fields.conditions, ..._fields.benefits])
                      Padding(
                        padding: const EdgeInsets.only(bottom: AppSpacing.md),
                        child: TextField(
                          controller: _values[field],
                          keyboardType: const TextInputType.numberWithOptions(decimal: true),
                          decoration: InputDecoration(
                            labelText: _fields.requiredBenefits.contains(field)
                                ? '${field.label} *'
                                : field.label,
                            hintText: field.hint,
                            prefixText: field.suffix == '₹' ? '₹ ' : null,
                            suffixText: field.suffix == '%' ? '%' : null,
                            helperText: _fields.conditions.contains(field) ? 'Condition' : 'Benefit',
                          ),
                          onChanged: (_) => setState(() {}),
                        ),
                      ),
                    if (!_hasBenefit)
                      Text(
                        'Add at least one benefit — a scheme that grants nothing has no effect.',
                        style: AppTextStyles.labelSm.copyWith(color: AppColors.warning),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: AppSpacing.lg),
              DropdownButtonFormField<SchemeAudience>(
                initialValue: _audience,
                decoration: const InputDecoration(labelText: 'Offered to'),
                items: [
                  for (final audience in SchemeAudience.values)
                    DropdownMenuItem(
                      value: audience,
                      child: Text(audience == SchemeAudience.all
                          ? switch (_scope) {
                              SchemeScope.primary => 'All stockists',
                              SchemeScope.secondary => 'All secondary customers',
                              SchemeScope.both => 'All order customers',
                            }
                          : audience.label),
                    ),
                ],
                onChanged: _scope == SchemeScope.primary || _scope == SchemeScope.both
                    ? null
                    : (value) => setState(() => _audience = value ?? _audience),
              ),
              if (_scope == SchemeScope.primary || _scope == SchemeScope.both)
                Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.xs),
                  child: Text('Primary Orders are for Stockists, so Chemist tiers do not apply.', style: AppTextStyles.labelSm.copyWith(color: muted)),
                ),
              const SizedBox(height: AppSpacing.lg),
              const Text('Products', style: AppTextStyles.headingSm),
              Text(
                _productIds.isEmpty
                    ? 'None selected — the scheme applies to every product.'
                    : '${_productIds.length} selected',
                style: AppTextStyles.labelSm.copyWith(color: muted),
              ),
              const SizedBox(height: AppSpacing.sm),
              TextField(
                decoration: const InputDecoration(
                  hintText: 'Search products',
                  prefixIcon: Icon(Icons.search),
                  isDense: true,
                ),
                onChanged: (value) => setState(() => _productSearch = value),
              ),
              const SizedBox(height: AppSpacing.sm),
              if (products.isEmpty)
                Text('Loading products…', style: AppTextStyles.bodySm.copyWith(color: muted))
              else
                ConstrainedBox(
                  constraints: const BoxConstraints(maxHeight: 240),
                  child: ListView(
                    shrinkWrap: true,
                    children: [
                      for (final product in visibleProducts.take(60))
                        CheckboxListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          value: _productIds.contains(product.id),
                          title: Text(product.name, style: AppTextStyles.bodyMd),
                          onChanged: (checked) => setState(() {
                            if (checked == true) {
                              _productIds.add(product.id);
                            } else {
                              _productIds.remove(product.id);
                            }
                          }),
                        ),
                    ],
                  ),
                ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.md),
                Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              FilledButton(
                onPressed: _saving || !_canSubmit ? null : _save,
                child: _saving
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                      )
                    : Text(_isEdit ? 'Save changes' : 'Create scheme'),
              ),
            ],
          ),
        ),
      ),
      );
  }
}

class _DateField extends StatelessWidget {
  const _DateField({required this.label, required this.value, required this.onTap, this.error});

  final String label;
  final String? value;
  final VoidCallback onTap;
  final String? error;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return InkWell(
      onTap: onTap,
      child: InputDecorator(
        decoration: InputDecoration(
          labelText: label,
          errorText: error,
          suffixIcon: const Icon(Icons.calendar_today_outlined, size: 18),
        ),
        child: Text(
          value ?? 'Select',
          style: AppTextStyles.bodyMd.copyWith(color: value == null ? muted : null),
        ),
      ),
    );
  }
}

/// Active / expiring / redemptions, above the scheme list.
///
/// Tester finding TC17: mobile showed no quick status where web leads with it.
/// "Expiring this month" is the one that changes behaviour — a scheme ending in
/// days is the thing a rep needs to push before it lapses — so it takes the
/// warning tone whenever it is non-zero.
class _SchemeQuickStatus extends StatelessWidget {
  const _SchemeQuickStatus({required this.schemes});

  final List<Scheme> schemes;

  @override
  Widget build(BuildContext context) {
    final active = schemes.where((s) => s.status == SchemeStatus.active).length;
    final expiring = schemes.where((s) => s.isExpiringThisMonth).length;
    final redemptions = schemes.fold<int>(0, (sum, s) => sum + s.usageCount);

    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
      child: Row(
        children: [
          Expanded(
            child: PrKpiCard(
              label: 'Active',
              value: '$active',
              icon: Icons.check_circle_outline,
              color: AppColors.success,
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: PrKpiCard(
              label: 'Expiring',
              value: '$expiring',
              icon: Icons.schedule_outlined,
              color: expiring > 0 ? AppColors.warning : AppColors.textSecondaryLight,
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: PrKpiCard(
              label: 'Redemptions',
              value: '$redemptions',
              icon: Icons.trending_up,
              color: AppColors.brand500,
            ),
          ),
        ],
      ),
    );
  }
}
