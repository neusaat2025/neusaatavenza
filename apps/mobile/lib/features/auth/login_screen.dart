import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/branding/public_branding.dart';
import '../../core/branding/tenant_branding.dart';
import '../../core/config/app_config.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/brand_mark.dart';
import 'auth_notifier.dart';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailCtrl = TextEditingController();
  final _pwCtrl = TextEditingController();
  bool _obscure = true;

  @override
  void dispose() {
    _emailCtrl.dispose();
    _pwCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final ok = await ref.read(authNotifierProvider.notifier).login(
          email: _emailCtrl.text.trim(),
          password: _pwCtrl.text,
        );
    if (!mounted) return;
    if (ok) {
      // Read `next` query param if present, else go to dashboard.
      final next = GoRouterState.of(context).uri.queryParameters['next'];
      context.go(next != null && next.isNotEmpty ? next : '/dashboard');
    } else {
      final err = ref.read(authNotifierProvider).valueOrNull?.error ?? 'Login failed';
      showAppSnack(context, err, error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final auth = ref.watch(authNotifierProvider);
    final isLoading = auth.valueOrNull?.isLoading ?? false;

    const stagger = Duration(milliseconds: 80);

    final branding = ref.watch(publicBrandingProvider).valueOrNull ?? const TenantBranding();

    return Scaffold(
      body: Stack(
        children: [
          // Full-bleed gradient rather than a fixed 280px band.
          //
          // The header text is white, but the content below is inside a
          // centred SingleChildScrollView — so on a tall screen it starts
          // roughly 150px down and the white "Welcome back" landed past the
          // 280px band, on the light scaffold colour. That is why the text was
          // unreadable on some devices and fine on others. Covering the whole
          // screen makes the contrast independent of layout.
          const Positioned.fill(
            child: DecoratedBox(decoration: BoxDecoration(gradient: AppGradients.brand)),
          ),
          // Darkening scrim: the brand gradient's lightest stop does not carry
          // white text on its own.
          Positioned.fill(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [
                    Colors.black.withValues(alpha: 0.28),
                    Colors.black.withValues(alpha: 0.10),
                  ],
                ),
              ),
            ),
          ),
          SafeArea(
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 560),
                child: SingleChildScrollView(
                  padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                  child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const SizedBox(height: AppSpacing.xxl),
                  // Tenant logo and name, matching the web login. This was
                  // hardcoded to "PharmaRep" with a generic pill icon, so a
                  // tenant's uploaded logo never appeared before sign-in.
                  Row(
                    children: [
                      BrandMark(branding: branding, size: 56),
                      const SizedBox(width: AppSpacing.md),
                      Expanded(
                        child: Text(
                          branding.appName,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.displayMd.copyWith(color: Colors.white, fontSize: 22),
                        ),
                      ),
                    ],
                  ).animate().fadeIn(duration: 400.ms, curve: AppMotion.curveOut).slideY(begin: -0.2),
                  if (branding.title.trim().isNotEmpty &&
                      branding.title.trim() != branding.appName.trim()) ...[
                    const SizedBox(height: AppSpacing.lg),
                    Text(
                      branding.title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.displayLg.copyWith(color: Colors.white, fontSize: 28),
                    ).animate(delay: stagger).fadeIn(duration: 400.ms),
                  ],
                  const SizedBox(height: AppSpacing.sm),
                  Text(
                    branding.subtitle,
                    style: AppTextStyles.bodyMd.copyWith(color: Colors.white.withValues(alpha: 0.92)),
                  ).animate(delay: stagger * 2).fadeIn(duration: 400.ms),
                  const SizedBox(height: AppSpacing.xl),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(AppSpacing.lg),
                      child: Form(
                        key: _formKey,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            TextFormField(
                              controller: _emailCtrl,
                              keyboardType: TextInputType.emailAddress,
                              autofillHints: const [AutofillHints.email],
                              textInputAction: TextInputAction.next,
                              decoration: const InputDecoration(
                                labelText: 'Email',
                                prefixIcon: Icon(Icons.mail_outline),
                              ),
                              validator: (v) {
                                final s = (v ?? '').trim();
                                if (s.isEmpty) return 'Email is required';
                                if (!RegExp(r'^[^@]+@[^@]+\.[^@]+$').hasMatch(s)) return 'Enter a valid email';
                                return null;
                              },
                            ).animate(delay: stagger * 3).fadeIn(duration: 400.ms).slideY(begin: 0.15),
                            const SizedBox(height: AppSpacing.md),
                            TextFormField(
                              controller: _pwCtrl,
                              obscureText: _obscure,
                              autofillHints: const [AutofillHints.password],
                              textInputAction: TextInputAction.done,
                              onFieldSubmitted: (_) => _submit(),
                              decoration: InputDecoration(
                                labelText: 'Password',
                                prefixIcon: const Icon(Icons.lock_outline),
                                suffixIcon: IconButton(
                                  onPressed: () => setState(() => _obscure = !_obscure),
                                  icon: Icon(_obscure ? Icons.visibility : Icons.visibility_off),
                                  tooltip: _obscure ? 'Show password' : 'Hide password',
                                ),
                              ),
                              validator: (v) => (v == null || v.isEmpty) ? 'Password is required' : null,
                            ).animate(delay: stagger * 4).fadeIn(duration: 400.ms).slideY(begin: 0.15),
                            const SizedBox(height: AppSpacing.lg),
                            ElevatedButton(
                              onPressed: isLoading ? null : _submit,
                              child: isLoading
                                  ? const SizedBox(
                                      height: 20,
                                      width: 20,
                                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                                    )
                                  : const Text('Sign in'),
                            ).animate(delay: stagger * 5).fadeIn(duration: 400.ms).slideY(begin: 0.15),
                          ],
                        ),
                      ),
                    ),
                  ).animate(delay: stagger * 2).fadeIn(duration: 500.ms, curve: AppMotion.curveOut),
                  const SizedBox(height: AppSpacing.lg),
                  // No demo credentials on the sign-in screen, not even in
                  // debug builds: the old hint named an account that no
                  // longer exists (Android test 6 Dec 2026, BUG-017).
                  const SizedBox(height: AppSpacing.md),
                  Center(
                    child: Text(
                      AppConfig.poweredBy,
                      style: AppTextStyles.labelSm.copyWith(
                        color: Colors.white.withValues(alpha: 0.70),
                      ),
                    ),
                  ).animate(delay: stagger * 6).fadeIn(duration: 400.ms),
                ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
