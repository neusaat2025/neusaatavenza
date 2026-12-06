import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/order_otp_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/unsaved_changes_guard.dart';

/// The customer's sign-off on an order leaving draft.
///
/// A code is texted to the number on the customer's own master record and read
/// back to whoever is holding this phone. Nothing in this sheet chooses the
/// destination and nothing in it ever sees the code before it is typed: both are
/// the server's, because the rep operating this screen is the person the control
/// exists to constrain.
///
/// So the sheet's job is narrow — say which phone to check, take the digits, and
/// be honest about what is left. It shows the attempts remaining deliberately: a
/// customer reading digits down a bad line gets them wrong, and "incorrect code"
/// with no count is how somebody burns a challenge without realising.
class OrderConfirmationSheet extends ConsumerStatefulWidget {
  const OrderConfirmationSheet({
    required this.kind,
    required this.orderId,
    required this.targetStatus,
    required this.actionLabel,
    required this.onConfirm,
    super.key,
  });

  final OrderOtpKind kind;
  final String orderId;
  final String targetStatus;

  /// What the confirming button says, e.g. "Mark confirmed".
  final String actionLabel;

  /// Runs with the typed code. Throws to keep the sheet open on a refusal.
  final Future<void> Function(String otp) onConfirm;

  /// Collect a confirmation. Resolves true once the order has advanced.
  static Future<bool> show(
    BuildContext context, {
    required OrderOtpKind kind,
    required String orderId,
    required String targetStatus,
    required String actionLabel,
    required Future<void> Function(String otp) onConfirm,
  }) async {
    final done = await showAdaptiveSheet<bool>(
      context: context,
      // Guarded: it holds typed input, and a drag dismiss bypasses `PopScope`.
      guarded: true,
      builder: (_) => OrderConfirmationSheet(
        kind: kind,
        orderId: orderId,
        targetStatus: targetStatus,
        actionLabel: actionLabel,
        onConfirm: onConfirm,
      ),
    );
    return done ?? false;
  }

  @override
  ConsumerState<OrderConfirmationSheet> createState() => _OrderConfirmationSheetState();
}

class _OrderConfirmationSheetState extends ConsumerState<OrderConfirmationSheet> {
  final _code = TextEditingController();
  OrderOtpChallenge? _challenge;
  String? _error;
  bool _busy = false;
  bool _sending = true;
  int _cooldown = 0;
  Timer? _ticker;

  @override
  void initState() {
    super.initState();
    unawaited(_open());
  }

  @override
  void dispose() {
    _ticker?.cancel();
    _code.dispose();
    super.dispose();
  }

  /// Adopt a code already in flight rather than texting the customer again.
  ///
  /// Reopening this sheet used to be indistinguishable from starting over, and
  /// every "start over" is another message to a real person and one fewer resend.
  Future<void> _open() async {
    final api = ref.read(orderOtpApiProvider);
    final existing = await api.outstanding(
      kind: widget.kind,
      orderId: widget.orderId,
      targetStatus: widget.targetStatus,
    );
    if (!mounted) return;
    if (existing != null) {
      setState(() {
        _challenge = existing;
        _sending = false;
      });
      _startCooldown(existing.resendAfterSeconds);
      return;
    }
    await _send();
  }

  Future<void> _send() async {
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final challenge = await ref.read(orderOtpApiProvider).send(
            kind: widget.kind,
            orderId: widget.orderId,
            targetStatus: widget.targetStatus,
          );
      if (!mounted) return;
      setState(() {
        _challenge = challenge;
        _sending = false;
        _code.clear();
      });
      _startCooldown(challenge.resendAfterSeconds);
    } on OrderOtpFailure catch (failure) {
      if (!mounted) return;
      setState(() {
        _sending = false;
        _error = failure.message;
      });
    }
  }

  void _startCooldown(int seconds) {
    _ticker?.cancel();
    if (seconds <= 0) {
      setState(() => _cooldown = 0);
      return;
    }
    setState(() => _cooldown = seconds);
    _ticker = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      setState(() => _cooldown--);
      if (_cooldown <= 0) timer.cancel();
    });
  }

  Future<void> _confirm() async {
    final code = _code.text.replaceAll(RegExp(r'\D'), '');
    if (code.length < 4) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onConfirm(code);
      if (mounted) Navigator.of(context).pop(true);
    } catch (error) {
      if (!mounted) return;
      final remaining = otpAttemptsRemaining(error);
      setState(() {
        _busy = false;
        _error = otpErrorMessage(error, 'That code could not be confirmed.');
        if (remaining != null && _challenge != null) {
          _challenge = _challenge!.copyWith(attemptsRemaining: remaining);
        }
        _code.clear();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final challenge = _challenge;
    final ready = _code.text.replaceAll(RegExp(r'\D'), '').length >= 4;

    return UnsavedChangesGuard(
      controllers: [_code],
      title: 'Discard this confirmation?',
      message: 'The code you have entered has not been submitted yet.',
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
            AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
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
            const Text('Customer confirmation', style: AppTextStyles.headingLg),
            const SizedBox(height: AppSpacing.sm),
            Text(
              challenge == null
                  ? 'Sending a confirmation code to the customer…'
                  : 'A code has been sent to ${challenge.customerName} on the mobile number '
                      'ending ${challenge.maskedPhone}. Ask them to read it back.',
              style: AppTextStyles.bodySm
                  .copyWith(color: theme.colorScheme.onSurfaceVariant),
            ),
            const SizedBox(height: AppSpacing.lg),
            TextField(
              controller: _code,
              autofocus: true,
              // `number` would offer a spinner and fight leading zeros, which are
              // legitimate codes.
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              maxLength: 8,
              textAlign: TextAlign.center,
              style: AppTextStyles.headingLg.copyWith(letterSpacing: 8),
              onChanged: (_) => setState(() => _error = null),
              onSubmitted: (_) => ready && !_busy ? _confirm() : null,
              decoration: const InputDecoration(
                labelText: 'Code from the customer',
                counterText: '',
                hintText: '······',
              ),
            ),
            if (challenge != null)
              Text(
                '${challenge.attemptsRemaining} attempt'
                '${challenge.attemptsRemaining == 1 ? '' : 's'} left · '
                '${challenge.resendsRemaining} resend'
                '${challenge.resendsRemaining == 1 ? '' : 's'} left',
                style: AppTextStyles.labelSm
                    .copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            if (_error != null) ...[
              const SizedBox(height: AppSpacing.sm),
              Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
            ],
            const SizedBox(height: AppSpacing.lg),
            Row(
              children: [
                Expanded(
                  child: PrButton(
                    _cooldown > 0 ? 'Resend in ${_cooldown}s' : 'Resend code',
                    variant: PrButtonVariant.secondary,
                    loading: _sending,
                    onPressed: _busy || _sending || _cooldown > 0 ||
                            (challenge?.resendsRemaining ?? 1) <= 0
                        ? null
                        : _send,
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: PrButton(
                    widget.actionLabel,
                    loading: _busy,
                    onPressed: ready && !_busy && challenge != null ? _confirm : null,
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Center(
              child: PrButton(
                'Cancel',
                variant: PrButtonVariant.ghost,
                // Through `maybePop`, so backing out asks about the typed code
                // exactly once however it is done.
                onPressed: _busy ? null : () => Navigator.of(context).maybePop(),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
