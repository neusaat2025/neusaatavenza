import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';
import '../../features/auth/auth_notifier.dart';
import '../../shared/widgets/pr_button.dart';
import '../../core/router/app_router.dart';
import '../../core/rbac/permissions.dart';

/// MB1 — Profile screen. 3 tabs: Profile / Preferences / Security.
class ProfileScreen extends ConsumerStatefulWidget {
  const ProfileScreen({super.key});

  @override
  ConsumerState<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends ConsumerState<ProfileScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tabs;

  @override
  void initState() {
    super.initState();
    _tabs = TabController(length: 3, vsync: this);
  }

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      // No drawer here. AppShell owns navigation, and a drawer on this Scaffold
      // made AppBar insert a hamburger in place of the back arrow — on a screen
      // that is always pushed and therefore always needs to pop.
      appBar: AppBar(
        // Never leave the user stranded here.
        //
        // This screen is reached by a push and relies on the implied back
        // arrow, but it is also a plain route: anything that navigates with
        // `go`, or a deep link, arrives with an empty back stack — and
        // `/profile` is not a module, so AppShell draws no menu button for it
        // either. Then there is no control at all. Falling back to the
        // dashboard costs nothing and removes the dead end.
        leading: Navigator.of(context).canPop()
            ? null
            : IconButton(
                tooltip: 'Back to dashboard',
                icon: const Icon(Icons.arrow_back),
                onPressed: () => context.go(AppRoutes.dashboard),
              ),
        title: const Text('My account'),
        bottom: TabBar(
          controller: _tabs,
          isScrollable: true,
          tabs: const [
            Tab(text: 'Profile'),
            Tab(text: 'Preferences'),
            Tab(text: 'Security'),
          ],
        ),
      ),
      body: TabBarView(
        controller: _tabs,
        children: const [
          _ProfileTab(),
          _PreferencesTab(),
          _SecurityTab(),
        ],
      ),
    );
  }
}

class _ProfileTab extends ConsumerWidget {
  const _ProfileTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    if (user == null) return const Center(child: Text('Not signed in.'));
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Row(
          children: [
            CircleAvatar(
              radius: 32,
              backgroundColor: AppColors.brand50,
              child: Text(
                (user.name).characters.firstOrNull?.toUpperCase() ?? '?',
                style: AppTextStyles.displayMd.copyWith(
                    color: AppColors.brand500,
                    fontSize: 24,
                    fontWeight: FontWeight.w600),
              ),
            ),
            const SizedBox(width: 16),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(user.name,
                      style: AppTextStyles.titleLg,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis),
                  Text(user.email,
                      style: AppTextStyles.bodyMd.copyWith(
                          color:
                              Theme.of(context).colorScheme.onSurfaceVariant),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 24),
        _row(context, 'Full name', user.name),
        _row(context, 'Email', user.email),
        _row(context, 'Role', _roleName(user.role)),
        _row(context, 'Company ID (for support)', user.tenantId),
        if (user.mobileDiagnostics['enabled'] == true)
          Card(child: Padding(padding: const EdgeInsets.all(16), child: Text(
            user.mobileDiagnostics['notice'] as String? ?? 'Limited app activity and battery trends are collected to improve Avenza. Reports are retained for 30 days.'))),
        const SizedBox(height: 24),
        const _LocationTransparencyCard(),
      ],
    );
  }

  Widget _row(BuildContext context, String label, String value) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        children: [
          SizedBox(
              width: 110,
              child: Text(label,
                  style: AppTextStyles.bodyMd.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant))),
          Expanded(
              child: Text(value, maxLines: 2, overflow: TextOverflow.ellipsis)),
        ],
      ),
    );
  }
}

/// Phase 6 — Self-serve transparency card.
/// Shows the rep their own visit count and trail size for the last 30 days,
/// plus a short explanation of what is captured and why.
/// Intentionally does NOT show any score or "flagged" status.
class _LocationTransparencyCard extends ConsumerWidget {
  const _LocationTransparencyCard();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final dio = ref.watch(apiClientProvider);
    return FutureBuilder<Response<dynamic>>(
      future: dio.get('/mobile/my-location-stats'),
      builder: (context, snap) {
        final data = (snap.data?.data is Map)
            ? (snap.data!.data as Map).cast<String, dynamic>()
            : const <String, dynamic>{};
        final visits = (data['visits'] as num?)?.toInt() ?? 0;
        final points = (data['trailPoints'] as num?)?.toInt() ?? 0;
        return Container(
          padding: const EdgeInsets.all(AppSpacing.lg),
          decoration: BoxDecoration(
            color: AppColors.brand50,
            borderRadius: BorderRadius.circular(AppRadius.lg),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Row(
                children: [
                  Icon(Icons.shield_outlined, color: AppColors.brand500),
                  SizedBox(width: AppSpacing.sm),
                  Text(
                    'Your location data',
                    style: AppTextStyles.headingMd,
                  ),
                ],
              ),
              const SizedBox(height: AppSpacing.sm),
              Text(
                'Over the last 30 days we recorded $visits visits and $points location points '
                'to verify your field activity. Location is recorded while your working day is '
                'running (from Start day to End day) and when you check in at a visit.',
                style: theme.textTheme.bodyMedium,
              ),
              const SizedBox(height: AppSpacing.sm),
              Text(
                'You can review what is captured at any time. Contact your manager '
                'if you need a correction.',
                style: theme.textTheme.bodySmall
                    ?.copyWith(color: AppColors.textSecondaryLight),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _PreferencesTab extends ConsumerStatefulWidget {
  const _PreferencesTab();
  @override
  ConsumerState<_PreferencesTab> createState() => _PreferencesTabState();
}

class _PreferencesTabState extends ConsumerState<_PreferencesTab> {
  bool dcr = true;
  bool brief = true;
  bool inv = true;
  bool checkIn = true;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(8),
      children: [
        const _SectionLabel('Notifications'),
        SwitchListTile(
            value: dcr,
            onChanged: (v) => setState(() => dcr = v),
            title: const Text('DCR pending reminders')),
        // The daily brief is an AI feature: shown only while AI is on.
        if (ref.watch(permissionsProvider).valueOrNull?.canAi() == true)
          SwitchListTile(
              value: brief,
              onChanged: (v) => setState(() => brief = v),
              title: const Text('Daily brief')),
        SwitchListTile(
            value: inv,
            onChanged: (v) => setState(() => inv = v),
            title: const Text('Low inventory alerts')),
        SwitchListTile(
            value: checkIn,
            onChanged: (v) => setState(() => checkIn = v),
            title: const Text('Auto check-in')),
        const _SectionLabel('Sync'),
        ListTile(
          leading: const Icon(Icons.sync),
          title: const Text('Sync now'),
          subtitle: const Text('Pull latest data from server'),
          onTap: () => ScaffoldMessenger.of(context)
              .showSnackBar(const SnackBar(content: Text('Sync queued'))),
        ),
      ],
    );
  }
}

class _SecurityTab extends ConsumerStatefulWidget {
  const _SecurityTab();
  @override
  ConsumerState<_SecurityTab> createState() => _SecurityTabState();
}

class _SecurityTabState extends ConsumerState<_SecurityTab> {
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _confirm = TextEditingController();
  bool _busy = false;
  String? _msg;
  String? _err;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_next.text.length < 8 || _next.text != _confirm.text) {
      setState(() {
        _err = 'New passwords must match and be at least 8 characters.';
        _msg = null;
      });
      return;
    }
    setState(() {
      _busy = true;
      _err = null;
      _msg = null;
    });
    try {
      final dio = ref.read(apiClientProvider);
      final res = await dio.patch<dynamic>('/users/me/password', data: {
        'current': _current.text,
        'next': _next.text,
        'confirm': _confirm.text,
      });
      if (res.statusCode == 200) {
        setState(() {
          _msg = 'Password updated.';
          _current.clear();
          _next.clear();
          _confirm.clear();
        });
      } else {
        setState(() => _err = 'Could not update password (${res.statusCode}).');
      }
    } on DioException catch (e) {
      final body = e.response?.data is Map ? e.response!.data as Map : null;
      // The server owns this rule, so its refusal is the answer rather than a
      // failure to report. Recording it swaps the form for the explanation, which
      // is what a device signed in before the profile carried the flag will see.
      if (e.response?.statusCode == 409 &&
          body?['error'] == 'managed_externally') {
        await ref
            .read(authNotifierProvider.notifier)
            .markPasswordManagedExternally();
        return;
      }
      setState(() => _err = body != null
          ? body['message']?.toString() ??
              body['error']?.toString() ??
              e.message ??
              'Error'
          : 'Network error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // Whether this account has a local password at all. Synced HRMS employees do
    // not: the credential lives in HRMS and the hash held here is unmatchable, so
    // the form is replaced by a statement of where the password actually is.
    // Only the password controls are withheld — signing out below is still
    // theirs to do.
    final local =
        ref.watch(authNotifierProvider).valueOrNull?.user?.canChangePassword ??
            true;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        const _SectionLabel('Password'),
        if (!local)
          const _ManagedByHrmsNotice()
        else ...[
          TextField(
            controller: _current,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'Current password'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _next,
            obscureText: true,
            decoration: const InputDecoration(labelText: 'New password'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _confirm,
            obscureText: true,
            decoration:
                const InputDecoration(labelText: 'Confirm new password'),
          ),
          if (_msg != null)
            Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(_msg!,
                    style: AppTextStyles.bodyMd
                        .copyWith(color: AppColors.success))),
          if (_err != null)
            Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(_err!,
                    style: AppTextStyles.bodyMd
                        .copyWith(color: AppColors.danger))),
          const SizedBox(height: 16),
          PrButton(
            'Update password',
            icon: const Icon(Icons.lock_reset, size: 18, color: Colors.white),
            loading: _busy,
            fullWidth: true,
            onPressed: _submit,
          ),
        ],
        const SizedBox(height: 24),
        const _SectionLabel('Sessions'),
        ListTile(
          leading: const Icon(Icons.logout, color: AppColors.danger),
          title: Text('Sign out of this device',
              style: AppTextStyles.bodyLg.copyWith(color: AppColors.danger)),
          onTap: () async {
            // Keep the router itself before logout. Changing auth state causes
            // the router to leave this screen immediately, so `context` may no
            // longer be mounted by the time the secure/local cleanup finishes.
            //
            // The generic unauthenticated redirect deliberately preserves a
            // deep link as `?next=`. That is useful for an expired session, but
            // wrong for an explicit sign-out: the next employee must start at
            // their own dashboard, not inherit the previous employee's screen.
            final router = GoRouter.of(context);
            await ref.read(authNotifierProvider.notifier).logout();
            router.go(AppRoutes.login);
          },
        ),
      ],
    );
  }
}

/// Where an HRMS employee's password actually lives.
///
/// Says it plainly and says what to do about it. An empty section, or a disabled
/// form, would leave the person to guess whether the app was broken; the one
/// question they have here is "then how do I change it", so that is answered
/// rather than merely refused.
class _ManagedByHrmsNotice extends StatelessWidget {
  const _ManagedByHrmsNotice();

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: theme.colorScheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.verified_user_outlined,
              size: 20, color: theme.colorScheme.onSurfaceVariant),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('Managed by your HR system',
                    style: AppTextStyles.bodyLg),
                const SizedBox(height: AppSpacing.xs),
                Text(
                  'You sign in here with your HR system password, so there is no '
                  'separate password to change in this app. Update it in the HR '
                  'portal and it applies here immediately.',
                  style: AppTextStyles.bodySm
                      .copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _SectionLabel extends StatelessWidget {
  const _SectionLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 6),
      child: Text(
        text.toUpperCase(),
        style: AppTextStyles.overline
            .copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
      ),
    );
  }
}

String _roleName(String role) => switch (role) {
      'super_admin' => 'Super Admin',
      'admin' => 'Admin',
      'manager' => 'Manager',
      'mr' => 'Medical Representative',
      'employee' => 'Employee',
      _ => role,
    };
