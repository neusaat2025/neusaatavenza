import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/territories_api.dart';
import '../../core/theme/tokens.dart';
import '../sheet_insets.dart';

/// Territory picker for the doctor, farm, chemist and stockist forms.
///
/// Replaces a free-text field on doctors and chemists, and a plain
/// `DropdownButtonFormField` of territory *names* on the module forms. Three
/// things changed and each was a real defect:
///
///   * It stores the `Territory.id`, not the name. Matching a record to a rep
///     used to mean comparing strings and then falling back to comparing
///     cities, which pulled a neighbouring rep's clients in wherever two
///     territories shared a city.
///   * There is no free-text fallback. The old dropdown dropped back to a plain
///     text field whenever the lookup failed, so a slow network was enough to
///     put an unmatchable territory on a record.
///   * There is no "— None —". Territory is required now.
///
/// The list comes from `/territories/assignable`, which returns only what the
/// signed-in user may use.
class TerritoryPicker extends ConsumerWidget {
  const TerritoryPicker({
    required this.value,
    required this.onChanged,
    this.legacyName,
    this.label = 'Headquarter',
    this.errorText,
    super.key,
  });

  /// The selected `Territory.id`, or null when nothing is chosen.
  final String? value;
  final ValueChanged<String?> onChanged;

  /// What the record currently says, for a row whose `territoryId` predates the
  /// master. Shown so the person editing can see the old value while being
  /// asked to pick a real one.
  final String? legacyName;

  final String label;
  final String? errorText;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(assignableTerritoriesProvider);
    final scheme = Theme.of(context).colorScheme;

    final selected = async.valueOrNull?.where((t) => t.id == value).firstOrNull;
    final unmatchedLegacy = value == null && (legacyName?.trim().isNotEmpty ?? false);

    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            onTap: async.isLoading ? null : () => _open(context, ref),
            borderRadius: BorderRadius.circular(AppRadius.sm),
            child: InputDecorator(
              decoration: InputDecoration(
                labelText: '$label *',
                errorText: errorText,
                suffixIcon: async.isLoading
                    ? const Padding(
                        padding: EdgeInsets.all(12),
                        child: SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        ),
                      )
                    : const Icon(Icons.arrow_drop_down),
              ),
              child: Text(
                selected != null
                    ? '${selected.name} · ${selected.city}'
                    : async.isLoading
                        ? 'Loading…'
                        : 'Select a Headquarter',
                style: AppTextStyles.bodyMd.copyWith(
                  color: selected != null
                      ? Theme.of(context).textTheme.bodyMedium?.color
                      : scheme.onSurfaceVariant,
                ),
              ),
            ),
          ),
          if (unmatchedLegacy)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.xs),
              child: Text(
                'Recorded as "${legacyName!.trim()}", which is not in the Headquarter '
                'master. Pick the right one to save.',
                style: AppTextStyles.labelMd.copyWith(color: AppColors.warning),
              ),
            ),
          if (async.hasError)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.xs),
              child: Text(
                'Could not load Headquarters. Pull to refresh and try again.',
                style: AppTextStyles.labelMd.copyWith(color: scheme.error),
              ),
            ),
        ],
      ),
    );
  }

  Future<void> _open(BuildContext context, WidgetRef ref) async {
    final territories = ref.read(assignableTerritoriesProvider).valueOrNull ?? const [];
    if (territories.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('You have no Headquarter assigned yet. Ask your manager to assign one.'),
        ),
      );
      return;
    }

    final picked = await showModalBottomSheet<String>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _TerritorySearchSheet(territories: territories, selectedId: value),
    );
    if (picked != null) onChanged(picked);
  }
}

class _TerritorySearchSheet extends StatefulWidget {
  const _TerritorySearchSheet({required this.territories, this.selectedId});

  final List<AssignableTerritory> territories;
  final String? selectedId;

  @override
  State<_TerritorySearchSheet> createState() => _TerritorySearchSheetState();
}

class _TerritorySearchSheetState extends State<_TerritorySearchSheet> {
  final _controller = TextEditingController();
  String _query = '';

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final q = _query.trim().toLowerCase();
    final matches = q.isEmpty
        ? widget.territories
        : widget.territories
            .where((t) =>
                t.name.toLowerCase().contains(q) || t.city.toLowerCase().contains(q))
            .toList();

    return Padding(
      padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, AppSpacing.sm),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text('Select Headquarter', style: AppTextStyles.titleLg),
                const SizedBox(height: AppSpacing.md),
                TextField(
                  controller: _controller,
                  autofocus: true,
                  textInputAction: TextInputAction.search,
                  decoration: const InputDecoration(
                    hintText: 'Search by name or city',
                    prefixIcon: Icon(Icons.search),
                  ),
                  onChanged: (v) => setState(() => _query = v),
                ),
              ],
            ),
          ),
          Flexible(
            child: matches.isEmpty
                ? Padding(
                    padding: const EdgeInsets.all(AppSpacing.xl),
                    child: Text(
                      'No Headquarter matches that.',
                      style: AppTextStyles.bodyMd
                          .copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                    ),
                  )
                : ListView.builder(
                    shrinkWrap: true,
                    itemCount: matches.length,
                    itemBuilder: (context, i) {
                      final t = matches[i];
                      final isSelected = t.id == widget.selectedId;
                      return ListTile(
                        title: Text(t.name),
                        subtitle: Text(t.city),
                        trailing: isSelected
                            ? Icon(Icons.check_rounded,
                                color: Theme.of(context).colorScheme.primary)
                            : null,
                        onTap: () => Navigator.of(context).pop(t.id),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}
