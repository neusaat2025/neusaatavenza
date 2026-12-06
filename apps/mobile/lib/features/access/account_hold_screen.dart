import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/config/app_config.dart';
import '../../core/navigation/app_module.dart';
import '../../core/rbac/permissions.dart';
import '../auth/auth_notifier.dart';

/// Shown in place of the app when the company's subscription is suspended or
/// expired. Every request is refused with `TENANT_INACTIVE` then, so a module
/// grid of empty screens would only say "no permission" over and over.
/// Anything already saved on the phone stays queued and is sent once the
/// company is active again.
class CompanyPausedScreen extends ConsumerWidget {
  const CompanyPausedScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final status = ref.watch(permissionsProvider).valueOrNull?.subscriptionStatus;
    return _HoldScaffold(
      icon: Icons.pause_circle_outline,
      title: 'Your company\'s account is paused',
      body: status == 'expired'
          ? 'Your company\'s subscription has ended. Ask your company admin to renew it.'
          : 'Your company\'s subscription is on hold. Ask your company admin to restore it.',
      note: 'Anything you saved on this phone is kept and will be sent when the account is active again.',
      primary: FilledButton.icon(
        onPressed: () => ref.read(permissionsProvider.notifier).refresh(),
        icon: const Icon(Icons.refresh),
        label: const Text('Check again'),
      ),
    );
  }
}

/// Home for office staff (role `employee`). The phone app is for field teams;
/// office staff get their own leave, attendance, overtime and payslips here,
/// when the plan and their role include them, and the web app for the rest.
/// The server refuses field screens to them with `EMPLOYEE_SELF_SERVICE_ONLY`,
/// so this says so once instead.
class OfficeStaffScreen extends ConsumerWidget {
  const OfficeStaffScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final name = ref.watch(authNotifierProvider).valueOrNull?.user?.name;
    final permissions = ref.watch(permissionsProvider).valueOrNull;
    final mine = [
      for (final path in AppModules.selfServicePaths)
        if (AppModules.byPath(path) case final m? when permissions?.can(m.id) ?? false) m,
    ];
    final web = AppConfig.webAppUrl;
    return _HoldScaffold(
      icon: Icons.desktop_windows_outlined,
      title: name == null || name.trim().isEmpty ? 'Use the web app' : 'Hello ${name.trim().split(' ').first}',
      body: mine.isEmpty
          ? 'This app is for field teams. Your leave, attendance, payslips and other self-service are in the '
              '${AppConfig.appName} web app.'
          : 'This app is for field teams. Your own self-service is below; everything else is in the '
              '${AppConfig.appName} web app.',
      links: [
        for (final m in mine)
          ListTile(leading: Icon(m.icon), title: Text(m.label), trailing: const Icon(Icons.chevron_right), onTap: () => context.push(m.path)),
      ],
      note: web.isEmpty ? null : web,
      primary: web.isEmpty
          ? null
          : FilledButton.icon(
              onPressed: () => launchUrl(Uri.parse(web), mode: LaunchMode.externalApplication),
              icon: const Icon(Icons.open_in_new),
              label: const Text('Open the web app'),
            ),
    );
  }
}

class _HoldScaffold extends ConsumerWidget {
  const _HoldScaffold({required this.icon, required this.title, required this.body, this.note, this.primary, this.links = const []});
  final IconData icon;
  final String title;
  final String body;
  final String? note;
  final Widget? primary;
  final List<Widget> links;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(icon, size: 52),
                const SizedBox(height: 16),
                Text(title, style: theme.textTheme.headlineSmall, textAlign: TextAlign.center),
                const SizedBox(height: 8),
                Text(body, textAlign: TextAlign.center),
                if (links.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Card(child: Column(children: links)),
                ],
                if (note != null) ...[
                  const SizedBox(height: 8),
                  Text(note!, textAlign: TextAlign.center, style: theme.textTheme.bodySmall),
                ],
                const SizedBox(height: 20),
                if (primary != null) ...[primary!, const SizedBox(height: 8)],
                TextButton(onPressed: () => context.push('/settings'), child: const Text('Settings')),
                TextButton(
                  onPressed: () => ref.read(authNotifierProvider.notifier).logout(),
                  child: const Text('Sign out'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
