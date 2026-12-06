import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/account_integrity_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';

class AppealScreen extends ConsumerStatefulWidget {
  const AppealScreen({super.key});

  @override
  ConsumerState<AppealScreen> createState() => _AppealScreenState();
}

class _AppealScreenState extends ConsumerState<AppealScreen> {
  final _controller = TextEditingController();
  bool _submitting = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _submit({bool restoration = false}) async {
    if (_controller.text.trim().length < 10) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Please provide at least 10 characters of context.')),
      );
      return;
    }
    setState(() => _submitting = true);
    try {
      if (restoration) {
        await ref.read(accountIntegrityApiProvider).requestRestoration(_controller.text.trim());
      } else {
        await ref.read(accountIntegrityApiProvider).submitAppeal(_controller.text.trim());
      }
      ref.invalidate(accountIntegrityStatusProvider);
      if (!mounted) return;
      _controller.clear();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(restoration
            ? 'Restoration request sent. You can track HRMS approval here.'
            : 'Case update submitted. The current reviewer has been notified.')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Could not submit: $e')));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(accountIntegrityStatusProvider);
    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(title: const Text('Account under review')),
      body: async.when(
        loading: () => const Column(children: [SkeletonCard(height: 120), SkeletonCard(height: 72), SkeletonCard(height: 72)]),
        error: (e, _) => EmptyStateView(icon: Icons.cloud_off_outlined, title: 'Could not load case', description: e.toString()),
        data: (s) {
          if (!s.isRestricted) {
            return const EmptyStateView(
              icon: Icons.verified_user_outlined,
              title: 'Account active',
              description: 'Your account is active. No appeal is needed.',
            );
          }
          final df = DateFormat.yMMMd().add_jm();
          return ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              PrCard(
                accentColor: AppColors.danger,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Case ${s.caseId ?? "(pending)"}', style: AppTextStyles.headingMd),
                    if (s.lockedAt != null)
                      Text('Opened ${df.format(s.lockedAt!.toLocal())}',
                          style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                    const SizedBox(height: AppSpacing.sm),
                    Text('Status: ${s.caseStatus.replaceAll('_', ' ')} · review level ${s.currentStage}', style: AppTextStyles.bodySm),
                    Text('Current owner: ${_owner(s)}', style: AppTextStyles.bodySm),
                    if (s.finalDecision != null) Text('Final Avenza decision: ${s.finalDecision}', style: AppTextStyles.bodySm),
                    if (s.hrmsDeliveryStatus != null) Text('HRMS deactivation: ${s.hrmsDeliveryStatus!.replaceAll('_', ' ')}', style: AppTextStyles.bodySm),
                    if (s.hrmsStatus != null) Text('HRMS employee status: ${s.hrmsStatus}', style: AppTextStyles.bodySm),
                  ],
                ),
              ),
              if (s.restoration != null) ...[
                const SizedBox(height: AppSpacing.md),
                PrCard(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const Text('Access restoration', style: AppTextStyles.headingSm),
                  Text('Status: ${s.restoration!['status']?.toString().replaceAll('_', ' ') ?? 'requested'}'),
                  if (s.restoration!['hrmsCurrentStep'] != null) Text('HRMS step: ${s.restoration!['hrmsCurrentStep']}'),
                  if (s.restoration!['hrmsApprovalStatus'] != null) Text('HRMS outcome: ${s.restoration!['hrmsApprovalStatus']}'),
                ])),
              ],
              const SizedBox(height: AppSpacing.md),
              const Text('Active flags', style: AppTextStyles.headingSm),
              const SizedBox(height: AppSpacing.sm),
              ...s.strikes.map((st) => Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: PrCard(
                      accentColor: AppColors.warning,
                      child: Row(
                        children: [
                          const Icon(Icons.flag_outlined, color: AppColors.warning, size: 20),
                          const SizedBox(width: AppSpacing.md),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(_humanReason(st['reason']?.toString() ?? ''), style: AppTextStyles.bodyMd),
                                if (st['issuedAt'] != null)
                                  Text(df.format(DateTime.parse(st['issuedAt'] as String).toLocal()),
                                      style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  )),
              const SizedBox(height: AppSpacing.lg),
              // Filed already: show what was said and that it is with the
              // manager, rather than an empty box and a live button.
              //
              // The form was always offered, so a rep could submit again and
              // again with no sign the first had landed — and each submission
              // overwrites `UnlockRequest.appeal`, quietly replacing the account
              // they had already given.
              if (s.hasAppealed) ...[
                const Text('Your appeal', style: AppTextStyles.headingSm),
                const SizedBox(height: AppSpacing.sm),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(AppSpacing.md),
                  decoration: BoxDecoration(
                    color: Theme.of(context).colorScheme.surfaceContainerHighest,
                    borderRadius: BorderRadius.circular(AppRadius.md),
                  ),
                  child: Text(s.appealMessage ?? '', style: AppTextStyles.bodyMd),
                ),
                const SizedBox(height: AppSpacing.md),
                Row(
                  children: [
                    const Icon(Icons.hourglass_top_rounded,
                        size: 18, color: AppColors.warning),
                    const SizedBox(width: AppSpacing.sm),
                    Expanded(
                      child: Text(
                        'Submitted ${DateFormat('d MMM, h:mm a').format(s.appealSubmittedAt!.toLocal())} · '
                        'waiting for your manager to review.',
                        style: AppTextStyles.labelSm.copyWith(
                          color: Theme.of(context).colorScheme.onSurfaceVariant,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
              if (s.timeline.isNotEmpty) ...[
                const SizedBox(height: AppSpacing.lg),
                const Text('Case timeline', style: AppTextStyles.headingSm),
                const SizedBox(height: AppSpacing.sm),
                ...s.timeline.map((event) => ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.radio_button_checked, size: 16),
                  title: Text(event['title']?.toString() ?? event['type']?.toString() ?? 'Update'),
                  subtitle: Text([
                    if (event['detail'] != null) event['detail'].toString(),
                    if (event['createdAt'] != null) DateFormat('d MMM, h:mm a').format(DateTime.parse(event['createdAt'].toString()).toLocal()),
                  ].join('\n')),
                )),
              ],
              const SizedBox(height: AppSpacing.lg),
              const Text('Your response', style: AppTextStyles.headingSm),
              const SizedBox(height: AppSpacing.sm),
              TextField(
                controller: _controller,
                minLines: 6,
                maxLines: 12,
                maxLength: 2000,
                decoration: const InputDecoration(
                  hintText: 'Add context without replacing anything already submitted.',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: AppSpacing.md),
              PrButton(s.canRequestRestoration ? 'Request access restoration' : s.hasAppealed ? 'Add supporting update' : 'Submit appeal',
                loading: _submitting, fullWidth: true,
                onPressed: () => _submit(restoration: s.canRequestRestoration)),
            ],
          );
        },
      ),
    );
  }

  String _owner(AccountIntegrityStatus status) {
    if (status.finalDecision == 'BLOCK') {
      return status.restoration == null ? 'HR reactivation coordinator' : 'HRMS approval workflow';
    }
    final steps = status.openCase?['reviewSteps'];
    if (steps is List) {
      for (final raw in steps.whereType<Map>()) {
        if (raw['status'] == 'CURRENT') {
          return (raw['stage']?.toString() ?? 'reviewer').replaceAll('_', ' ');
        }
      }
    }
    return 'compliance review';
  }

  String _humanReason(String reason) {
    switch (reason) {
      case 'HIGH_INTEGRITY_SCORE':
        return 'Unusual visit pattern flagged';
      case 'REPEATED_MEDIUM_SCORES':
        return 'Multiple flagged visits within 7 days';
      case 'MOCK_LOCATION_SUSPECTED':
        return 'Location data inconsistency';
      case 'LOCATION_VARIANCE_HIGH':
        return 'High location variance across visits';
      case 'WEEKLY_PATTERN_FLAGGED':
        return 'Weekly pattern under review';
      case 'MANUAL_ADMIN':
        return 'Flagged by administrator';
      default:
        return 'Under review';
    }
  }
}
