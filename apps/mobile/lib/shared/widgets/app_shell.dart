import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/config/app_config.dart';
import '../../core/db/entity_cache.dart';
import '../../core/navigation/app_module.dart';
import '../../core/api/account_integrity_api.dart';
import '../../core/branding/tenant_branding.dart';
import '../../core/rbac/permissions.dart';
import '../../core/router/app_router.dart';
import '../../core/theme/tokens.dart';
import '../../features/auth/auth_notifier.dart';
import '../../features/notifications/notifications_screen.dart';
import '../../features/notices/company_updates_api.dart';
import '../../core/db/sync_notifier.dart';
import '../haptics.dart';
import 'account_lock_banner.dart';
import 'brand_mark.dart';
import 'action_bar.dart';
import 'offline_banner.dart';
import 'pr_app_bar.dart';
import 'sync_status_badge.dart';

enum AppLayoutClass { compact, medium, expanded }

AppLayoutClass layoutClassFor(double width) {
  if (width < 600) return AppLayoutClass.compact;
  if (width < 840) return AppLayoutClass.medium;
  return AppLayoutClass.expanded;
}

const double _railCollapsedWidthPhone = 68;
const double _railCollapsedWidth = 76;

class AppShell extends ConsumerStatefulWidget {
  const AppShell({required this.child, this.location, super.key});

  final Widget child;
  final String? location;

  @override
  ConsumerState<AppShell> createState() => _AppShellState();
}

class _AppShellState extends ConsumerState<AppShell> {
  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();
  bool _scrolled = false;

  bool _onScroll(ScrollNotification notification) {
    if (notification.metrics.axis != Axis.vertical) return false;
    final scrolled = notification.metrics.pixels > 4;
    if (scrolled != _scrolled) setState(() => _scrolled = scrolled);
    return false;
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(syncNotifierProvider, (previous, next) {
      if (previous?.status == SyncStatus.offline &&
          next.status != SyncStatus.offline) {
        ref.invalidate(companyUpdatesProvider);
        ref.invalidate(companyUpdatesUnreadProvider);
      }
    });
    // `valueOrNull`, never `value`. On an `AsyncError`, Riverpod's `.value`
    // getter *rethrows* the error rather than returning null, so the `??`
    // fallback beside it never runs and this build method throws instead.
    //
    // That is what made a first sign-in look like nothing happened: the rep
    // signed in, the router reached this shell, and a failed `/users/branding`
    // call — cosmetic data, a logo and a name — took the entire shell down with
    // it. Killing and reopening the app worked because by then the branding
    // fetch had succeeded once and been cached, so the provider was no longer
    // in an error state.
    final permissions =
        ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    final branding =
        ref.watch(tenantBrandingProvider).valueOrNull ?? const TenantBranding();
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    final role = user?.role ?? 'mr';
    final location = widget.location ?? GoRouterState.of(context).uri.path;
    var visible = AppModules.forWorkspace(
      permissions.isWarehouse,
      (module) =>
          permissions.canModule(module) ||
          (module == 'expenses' &&
              const ['manager', 'admin', 'super_admin'].contains(role)),
    );
    // Office staff reach only their own self-service here; their home is the
    // office-staff screen, outside this shell.
    if (permissions.officeStaff) {
      visible = visible
          .where((m) => AppModules.selfServicePaths.contains(m.path))
          .toList();
    }
    final updateCount =
        ref.watch(companyUpdatesUnreadProvider).valueOrNull ?? 0;
    visible = visible
        .map((m) => m.path == '/notices'
            ? AppModule(
                id: m.id,
                label:
                    'Company Updates${updateCount > 0 ? ' ($updateCount)' : ''}',
                path: m.path,
                icon: m.icon,
                group: m.group,
                endpoint: m.endpoint)
            : m)
        .toList();
    if (role == 'mr') {
      visible = visible
          .where((module) => module.path != AppRoutes.fieldDays)
          .toList();
    }

    // Under review: no modules at all.
    //
    // The router already keeps every module route unreachable, but leaving the
    // drawer, rail and bottom bar populated invites taps that bounce straight
    // back to the appeal — which reads as the app being broken rather than
    // restricted. Hiding them says the same thing once, quietly.
    final locked =
        ref.watch(accountIntegrityStatusProvider).valueOrNull?.isLocked ??
            false;
    if (locked) visible = const [];

    return LayoutBuilder(
      builder: (context, constraints) {
        final layout = layoutClassFor(constraints.maxWidth);
        final compact = layout == AppLayoutClass.compact;

        final module = AppModules.forPath(location);

        // The status bar is only consumed when our own bar is drawn.
        //
        // `PrAppBar` renders only for a matched module, so on any screen without
        // one — the appeal, access-denied, anything pushed outside the module
        // set — nothing claimed the top inset and the first widget in this
        // column sat under the Android status bar. That is what put the
        // "Account under review" banner behind the clock.
        //
        // `bottom: false` because the bottom navigation bar and ActionBar handle
        // their own insets; taking it here would pad twice.
        final body = SafeArea(
            top: module == null,
            bottom: false,
            child: Column(
              children: [
                if (module != null)
                  PrAppBar(
                    title: module.label,
                    subtitle: AppModules.groupLabel(module.group),
                    scrolled: _scrolled,
                    // Explicit leading: on phones the bar owns the drawer button;
                    // on tablet the rail owns it. Relying on
                    // automaticallyImplyLeading rendered BOTH, because the Scaffold
                    // has a drawer and Material inserts its own button.
                    leading: compact
                        ? IconButton(
                            tooltip: 'Navigation menu',
                            onPressed: () =>
                                _scaffoldKey.currentState?.openDrawer(),
                            icon: const Icon(Icons.menu_rounded),
                          )
                        : const SizedBox.shrink(),
                    onSearch: () => showSearch<void>(
                      context: context,
                      delegate: _GlobalSearch(visible),
                    ),
                    searchHint: 'Search doctors, chemists, records…',
                    // Phone budget: menu + search + bell + avatar = 200dp, leaving
                    // ~160dp for the title. The sync pill is the fifth action that
                    // does not fit — so on compact it renders only when something
                    // is actually wrong (offline, queued, failed).
                    actions: [
                      SyncStatusBadge(hideWhenHealthy: compact),
                      const _NotificationsButton(),
                      _ProfileAvatarButton(userName: user?.name ?? ''),
                    ],
                  ),
                const OfflineBanner(),
                const AccountLockBanner(),
                Expanded(
                  // Its own semantics container: each page in the nested
                  // navigator has a modal barrier whose BlockSemantics hides
                  // everything painted before it in the same container, which
                  // took the rail and the top bar out of TalkBack (BUG-016).
                  child: Semantics(
                    container: true,
                    explicitChildNodes: true,
                    child: NotificationListener<ScrollNotification>(
                      onNotification: _onScroll,
                      // Strip the top inset once our own bar has consumed it.
                      // BoxScrollView silently adopts MediaQuery.padding whenever a
                      // ListView/GridView is built without explicit padding, so every
                      // such screen was being pushed down by a second copy of the
                      // status bar height. Only strip it when we actually drew the
                      // bar — otherwise the pushed screen's own AppBar still needs it.
                      child: module != null
                          ? MediaQuery.removePadding(
                              context: context,
                              removeTop: true,
                              child: widget.child,
                            )
                          : widget.child,
                    ),
                  ),
                ),
                const ActionBar(),
              ],
            ));

        final primary = _primaryModules(role, visible);

        return Scaffold(
          key: _scaffoldKey,
          drawer: locked
              ? null
              : _GmailNavigationDrawer(
                  modules: visible,
                  branding: branding,
                  location: location,
                  userName: user?.name ?? '',
                  role: role,
                ),
          body: Row(
            children: [
              // The rail is a tablet pattern. On a 360dp phone it consumed 19%
              // of the width permanently while showing 13 of 37 modules at
              // 10px — bottom navigation covers the same job in space the
              // content is not competing for.
              if (!compact)
                _TabletNavigation(
                  modules: visible,
                  location: location,
                  branding: branding,
                  userName: user?.name ?? '',
                  role: role,
                  compact: false,
                  onOpenDrawer: () => _scaffoldKey.currentState?.openDrawer(),
                ),
              Expanded(child: body),
            ],
          ),
          // No bottom bar while locked: with no modules there is nothing for it
          // to hold, and an empty bar is worse than none.
          bottomNavigationBar: compact && !locked
              ? NavigationBar(
                  selectedIndex: _selectedIndex(location, primary),
                  onDestinationSelected: (index) {
                    AppHaptics.select();
                    if (index >= primary.length) {
                      _scaffoldKey.currentState?.openDrawer();
                    } else {
                      context.go(primary[index].path);
                    }
                  },
                  destinations: [
                    for (final item in primary)
                      NavigationDestination(
                        icon: Icon(item.icon),
                        label: _compactLabel(item.label),
                      ),
                    const NavigationDestination(
                      icon: Icon(Icons.grid_view_rounded),
                      label: 'More',
                    ),
                  ],
                )
              : null,
          floatingActionButton: _visitFab(context, permissions, location, role),
        );
      },
    );
  }

  Widget? _visitFab(BuildContext context, PermissionState permissions,
      String location, String role) {
    // Rep surface only, and role is what decides that — not the route.
    // /dashboard renders OwnerDashboardScreen for admins (app_router.dart),
    // and an admin holds `visits` write, so a route+permission gate still put
    // "Log visit" on top of the executive metric cards.
    if (role != 'mr') return null;
    const fabRoutes = {'/dashboard'};
    if (!fabRoutes.contains(location)) return null;
    if (!permissions.can('visits', AccessLevel.write)) return null;
    return FloatingActionButton.extended(
      onPressed: () {
        AppHaptics.select();
        context.push('/visits/new');
      },
      icon: const Icon(Icons.add_location_alt_rounded),
      label: const Text('Log visit'),
      shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.xxl)),
      backgroundColor: AppColors.brand500,
      foregroundColor: Colors.white,
    );
  }
}

/// Ultra-short abbreviated labels for collapsed rail icons (max ~6 chars).
String _railAbbrev(String label) => label.startsWith('Company Updates')
    ? 'Updates'
    : switch (label) {
        'Dashboard' => 'Dash',
        'My Day' => 'My Day',
        'Company Updates' => 'Updates',
        'Company updates' => 'Updates',
        'My Agent' => 'Agent',
        'Live Tracking' => 'Live',
        'Notices' => 'News',
        'Tour Plan' => 'Tour',
        'Daily Plan' => 'Day',
        'Route Planner' => 'Route',
        'Coverage' => 'Cover',
        'Visits' => 'Visits',
        'DCR' => 'DCR',
        'e-Detailing' => 'Detail',
        'RCPA' => 'RCPA',
        'Samples' => 'Sample',
        'Expenses' => 'Exp',
        'Events / CME' => 'Events',
        'Doctors' => 'Docs',
        'Chemists' => 'Chem',
        'Stockists' => 'Stock',
        'Farms' => 'Farms',
        'Primary Orders' => 'POB',
        'Secondary Orders' => 'SOB',
        'Schemes' => 'Promo',
        'E-Learning' => 'Learn',
        'Inventory Hub' => 'Inv',
        'Batch Tracking' => 'Batch',
        'Org Chart' => 'Org',
        'Headquarters' => 'HQ',
        'Team' => 'Team',
        'Users' => 'Users',
        'Compliance' => 'Compl',
        'Access Reviews' => 'Access',
        'Leaderboard' => 'Rank',
        'Analytics' => 'Stats',
        'Insights' => 'Insight',
        'Predictions' => 'Pred',
        'Reports' => 'Report',
        _ => label.length > 5 ? label.substring(0, 5) : label,
      };

/// The four destinations pinned to the phone bottom bar, chosen per role.
///
/// Falls back to filling from the permission-filtered list, so a role whose
/// preferred modules are not granted still gets four usable destinations.
List<AppModule> _primaryModules(String role, List<AppModule> visible) {
  final preferred = switch (role) {
    'manager' => const ['/dashboard', '/dcr', '/team', '/live'],
    // Approvals rather than Analytics: the DCR queue is the thing actually
    // blocked on an admin, and the Analytics module it used to point at was
    // removed — it duplicated the dashboard's own trend and the leaderboard.
    'admin' || 'super_admin' => const [
        '/dashboard',
        '/dcr',
        '/reports',
        '/team'
      ],
    _ => const ['/dashboard', '/visits', '/dcr', '/doctors'],
  };
  final result = <AppModule>[];
  for (final path in preferred) {
    for (final item in visible) {
      if (item.path == path) {
        result.add(item);
        break;
      }
    }
  }
  for (final item in visible) {
    if (result.length >= 4) break;
    if (!result.contains(item)) result.add(item);
  }
  return result;
}

/// Index of the active destination, or [primary].length for the "More" slot.
int _selectedIndex(String location, List<AppModule> primary) {
  for (var i = 0; i < primary.length; i++) {
    if (_isActive(location, primary[i].path)) return i;
  }
  return primary.length;
}

/// Bottom-bar labels have less room than the drawer; reuse the rail's
/// abbreviations when the full label would not fit.
String _compactLabel(String label) =>
    label.length <= 9 ? label : _railAbbrev(label);

bool _isActive(String location, String path) =>
    location == path || location.startsWith('$path/');

String _initials(String name) {
  final parts =
      name.trim().split(RegExp(r'\s+')).where((p) => p.isNotEmpty).toList();
  if (parts.isEmpty) return '';
  if (parts.length == 1) {
    return parts.first.characters.take(1).toString().toUpperCase();
  }
  return (parts.first.characters.take(1).toString() +
          parts.last.characters.take(1).toString())
      .toUpperCase();
}

/// Account avatar in the app bar. Sized to the 48px minimum touch target even
/// though the visible circle is 36px.
/// Bell that carries the unread count, so "something needs you" is visible
/// without opening the screen. Reuses the existing
/// [unreadNotificationCountProvider] rather than tracking a second count.
class _NotificationsButton extends ConsumerWidget {
  const _NotificationsButton();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final unread = ref.watch(unreadNotificationCountProvider);
    final button = IconButton(
      tooltip: unread > 0 ? '$unread unread notifications' : 'Notifications',
      onPressed: () {
        AppHaptics.select();
        context.push(AppRoutes.notifications);
      },
      icon: Icon(unread > 0
          ? Icons.notifications_rounded
          : Icons.notifications_none_rounded),
    );
    if (unread == 0) return button;
    return Badge.count(
      count: unread,
      backgroundColor: AppColors.danger,
      textColor: Colors.white,
      alignment: const Alignment(0.5, -0.6),
      child: button,
    );
  }
}

class _ProfileAvatarButton extends StatelessWidget {
  const _ProfileAvatarButton({required this.userName});

  final String userName;

  @override
  Widget build(BuildContext context) {
    final initials = _initials(userName);
    return IconButton(
      tooltip: userName.isEmpty ? 'Profile' : userName,
      onPressed: () {
        AppHaptics.select();
        context.push(AppRoutes.profile);
      },
      icon: Container(
        width: 32,
        height: 32,
        decoration: const BoxDecoration(
          gradient: AppGradients.brand,
          shape: BoxShape.circle,
        ),
        alignment: Alignment.center,
        child: initials.isEmpty
            ? const Icon(Icons.person_rounded, size: 18, color: Colors.white)
            : Text(
                initials,
                style: AppTextStyles.labelSm.copyWith(
                  color: Colors.white,
                  fontWeight: FontWeight.w700,
                ),
              ),
      ),
    );
  }
}

/* ── Tablet Navigation Rail (Seamless Borderless Surface) ─────────────────── */

class _TabletNavigation extends StatelessWidget {
  const _TabletNavigation({
    required this.modules,
    required this.location,
    required this.branding,
    required this.userName,
    required this.role,
    required this.onOpenDrawer,
    this.compact = false,
  });

  final List<AppModule> modules;
  final String location;
  final TenantBranding branding;
  final String userName;
  final String role;
  final VoidCallback onOpenDrawer;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final collapsedWidth =
        compact ? _railCollapsedWidthPhone : _railCollapsedWidth;

    return Container(
      width: collapsedWidth,
      decoration: BoxDecoration(
        color: isDark ? AppColors.navDark : const Color(0xFFEDF1F8),
      ),
      child: SafeArea(
        child: Column(
          children: [
            const SizedBox(height: AppSpacing.sm),
            // Tenant logo at the top of the rail — the tablet counterpart of
            // the drawer header. The rail previously started with the
            // hamburger and carried no branding at all.
            Tooltip(
              message: branding.title,
              child: BrandMark(
                branding: const TenantBranding(),
                size: 36,
                onLight: !isDark,
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
            // ── Hamburger menu at the top of the left rail ──
            SizedBox(
              width: 48,
              height: 48,
              child: IconButton(
                tooltip: 'Navigation Menu',
                onPressed: onOpenDrawer,
                icon: const Icon(Icons.menu_rounded, size: 24),
                color: isDark
                    ? AppColors.textPrimaryDark
                    : AppColors.textSecondaryLight,
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
            Expanded(
              child: ListView.builder(
                padding: const EdgeInsets.symmetric(vertical: AppSpacing.xs),
                itemCount: modules.length,
                itemBuilder: (context, index) {
                  final item = modules[index];
                  return _GmailRailCollapsedPill(
                    icon: item.icon,
                    label: item.label,
                    shortLabel: _railAbbrev(item.label),
                    selected: _isActive(location, item.path),
                    onTap: () => context.go(item.path),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _GmailRailCollapsedPill extends StatelessWidget {
  const _GmailRailCollapsedPill({
    required this.icon,
    required this.label,
    required this.shortLabel,
    required this.selected,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final String shortLabel;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final activeGradient = LinearGradient(
      begin: Alignment.topLeft,
      end: Alignment.bottomRight,
      colors: isDark
          ? [
              AppColors.brand500.withValues(alpha: 0.38),
              AppColors.brand500.withValues(alpha: 0.20)
            ]
          : [
              AppColors.brand500.withValues(alpha: 0.20),
              AppColors.brand500.withValues(alpha: 0.08)
            ],
    );
    final activeFg = AppColors.brand500;
    final idleFg =
        isDark ? AppColors.textSecondaryDark : AppColors.textSecondaryLight;

    // Read out by TalkBack as the full module name: the short label and the
    // tooltip alone left the rail unlabelled for screen readers.
    return Semantics(
      button: true,
      selected: selected,
      label: label,
      excludeSemantics: true,
      onTap: onTap,
      child: Tooltip(
        message: label,
        excludeFromSemantics: true,
        child: InkWell(
          onTap: () {
            AppHaptics.select();
            onTap();
          },
          borderRadius: BorderRadius.circular(AppRadius.md),
          child: Container(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                AnimatedContainer(
                  duration: AppMotion.fast,
                  width: 48,
                  height: 32,
                  decoration: BoxDecoration(
                    gradient: selected ? activeGradient : null,
                    borderRadius: BorderRadius.circular(AppRadius.full),
                    boxShadow: selected
                        ? [
                            BoxShadow(
                              color: AppColors.brand500
                                  .withValues(alpha: isDark ? 0.28 : 0.16),
                              blurRadius: 10,
                              offset: const Offset(0, 3),
                            ),
                          ]
                        : null,
                  ),
                  alignment: Alignment.center,
                  child: Icon(
                    icon,
                    size: 22,
                    color: selected ? activeFg : idleFg,
                  ),
                ),
                const SizedBox(height: 3),
                Text(
                  shortLabel,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontFamily: 'Inter',
                    fontSize: 10,
                    fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                    color: selected ? activeFg : idleFg,
                    height: 1.2,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/* ── Gmail-Style Navigation Drawer (Modern Material 3 Capsule Sheet) ───────── */

class _GmailNavigationDrawer extends StatelessWidget {
  const _GmailNavigationDrawer({
    required this.modules,
    required this.branding,
    required this.location,
    required this.userName,
    required this.role,
  });

  final List<AppModule> modules;
  final TenantBranding branding;
  final String location;
  final String userName;
  final String role;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    // Scale the drawer to the device: snug on phones, roomier on tablets, but
    // never wider than the viewport on the smallest screens.
    final targetWidth = context.responsive<double>(
      mobile: 296,
      tabletPortrait: 328,
      tabletLandscape: 360,
    );
    final maxWidth = context.screenWidth * 0.86;
    final drawerWidth = targetWidth > maxWidth ? maxWidth : targetWidth;

    return Drawer(
      width: drawerWidth,
      elevation: 6,
      backgroundColor: isDark ? AppColors.bgCardDark : Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.horizontal(right: Radius.circular(28.0)),
      ),
      child: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _GmailDrawerHeader(branding: branding),
            const SizedBox(height: AppSpacing.xs),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.symmetric(
                    horizontal: AppSpacing.md, vertical: AppSpacing.sm),
                children: [
                  for (final group in ModuleGroup.values)
                    if (modules.any((item) => item.group == group)) ...[
                      _GmailGroupHeader(label: AppModules.groupLabel(group)),
                      for (final item
                          in modules.where((item) => item.group == group))
                        _GmailCapsuleItem(
                          icon: item.icon,
                          label: item.label,
                          selected: _isActive(location, item.path),
                          onTap: () {
                            Navigator.pop(context);
                            context.go(item.path);
                          },
                        ),
                    ],
                ],
              ),
            ),
            _GmailProfileCard(userName: userName, role: role),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.md, 0, AppSpacing.md, AppSpacing.sm),
              child: _GmailCapsuleItem(
                icon: Icons.settings_rounded,
                label: 'App Settings',
                selected: _isActive(location, AppRoutes.settings),
                onTap: () {
                  Navigator.pop(context);
                  context.go(AppRoutes.settings);
                },
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.md),
              child: Text(
                AppConfig.poweredBy,
                style: AppTextStyles.labelSm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  // No `_moduleBadge` here any more.
  //
  // It returned fixed strings — `'4 due'`, `'1'`, `'New'`, `'3'` — so every rep
  // on every device saw "4 due" beside Visits whether they had forty visits or
  // none, and a badge that never changed taught people to ignore the ones that
  // will eventually mean something.
  //
  // `_GmailCapsuleItem.badgeCount` is deliberately kept: the drawer can show a
  // real count the moment there is one to show. Notices is the closest —
  // `unreadCount` already exists in `notice_read_store.dart` — while DCR and
  // Expenses have no rep-facing pending count on the API at all, and "New" was
  // never a count in the first place.
}

/* ── Gmail Drawer Header & Capsule Components ────────────────────────────── */

class _GmailDrawerHeader extends StatelessWidget {
  const _GmailDrawerHeader({required this.branding});

  final TenantBranding branding;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    return Container(
      padding: const EdgeInsets.fromLTRB(
          AppSpacing.lg, AppSpacing.xl, AppSpacing.md, AppSpacing.md),
      child: Row(
        children: [
          // Navigation uses the packaged product mark. It is available on the
          // first frame and never waits for, or re-downloads, tenant branding
          // whenever the drawer opens.
          const BrandMark(
            branding: TenantBranding(),
            size: 42,
            onLight: true,
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  branding.title.isEmpty ? AppConfig.appName : branding.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.headingLg.copyWith(
                    color: isDark
                        ? AppColors.textPrimaryDark
                        : AppColors.textPrimaryLight,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                Text(
                  branding.subtitle.isEmpty
                      ? 'Field Intelligence Suite'
                      : branding.subtitle,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm.copyWith(
                    color: isDark
                        ? AppColors.textMutedDark
                        : AppColors.textMutedLight,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _GmailGroupHeader extends StatelessWidget {
  const _GmailGroupHeader({required this.label});
  final String label;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Padding(
      padding: const EdgeInsets.fromLTRB(
          AppSpacing.md, AppSpacing.md, AppSpacing.md, AppSpacing.xs),
      child: Text(
        label.toUpperCase(),
        style: AppTextStyles.overline.copyWith(
          color: isDark ? AppColors.textMutedDark : AppColors.textMutedLight,
          fontSize: 11,
          letterSpacing: 1.0,
          fontWeight: FontWeight.bold,
        ),
      ),
    );
  }
}

class _GmailCapsuleItem extends StatelessWidget {
  const _GmailCapsuleItem({
    required this.icon,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;

    final activeGradient = LinearGradient(
      begin: Alignment.centerLeft,
      end: Alignment.centerRight,
      colors: isDark
          ? [
              AppColors.brand500.withValues(alpha: 0.36),
              AppColors.brand500.withValues(alpha: 0.18)
            ]
          : [
              AppColors.brand500.withValues(alpha: 0.18),
              AppColors.brand500.withValues(alpha: 0.07)
            ],
    );

    final activeFg = isDark ? Colors.white : AppColors.brand600;
    final idleFg =
        isDark ? AppColors.textSecondaryDark : AppColors.textPrimaryLight;

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(AppRadius.full),
        child: InkWell(
          onTap: () {
            AppHaptics.select();
            onTap();
          },
          borderRadius: BorderRadius.circular(AppRadius.full),
          child: AnimatedContainer(
            duration: AppMotion.fast,
            curve: AppMotion.curveInOut,
            height: 48,
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
            decoration: BoxDecoration(
              gradient: selected ? activeGradient : null,
              borderRadius: BorderRadius.circular(AppRadius.full),
              boxShadow: selected
                  ? [
                      BoxShadow(
                        color: AppColors.brand500
                            .withValues(alpha: isDark ? 0.28 : 0.18),
                        blurRadius: 12,
                        offset: const Offset(0, 4),
                      ),
                    ]
                  : null,
            ),
            child: Row(
              children: [
                Icon(
                  icon,
                  size: 22,
                  color: selected ? activeFg : idleFg,
                ),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Text(
                    label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.bodyMd.copyWith(
                      color: selected ? activeFg : idleFg,
                      fontWeight: selected ? FontWeight.bold : FontWeight.w500,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _GmailProfileCard extends StatelessWidget {
  const _GmailProfileCard({required this.userName, required this.role});

  final String userName;
  final String role;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final initials = _initials(userName);

    return Padding(
      padding: const EdgeInsets.all(AppSpacing.md),
      child: Material(
        color: isDark ? AppColors.surfaceSunkenDark : AppColors.surfaceSunken,
        borderRadius: BorderRadius.circular(AppRadius.xxl),
        child: InkWell(
          // Close the drawer, then *push*.
          //
          // Two bugs from one line. It neither popped — so the drawer stayed
          // open over the account screen, unlike every other entry here — nor
          // pushed: `go` replaces the route, so there was no back stack, the
          // AppBar drew no back arrow, and `/profile` is not a module so the
          // shell draws no menu button for it either. The user arrived with no
          // way back and no way to reopen the menu.
          //
          // `push` matches the avatar button in the header, and restores the
          // invariant the account screen documents about always being pushed.
          onTap: () {
            Navigator.pop(context);
            context.push(AppRoutes.profile);
          },
          borderRadius: BorderRadius.circular(AppRadius.xxl),
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.md),
            child: Row(
              children: [
                Container(
                  width: 40,
                  height: 40,
                  decoration: const BoxDecoration(
                    gradient: AppGradients.brand,
                    shape: BoxShape.circle,
                  ),
                  alignment: Alignment.center,
                  child: Text(
                    initials.isEmpty ? 'ME' : initials,
                    style: AppTextStyles.labelMd.copyWith(
                      color: Colors.white,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        userName.isEmpty ? 'My Account' : userName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.headingSm.copyWith(
                          color: isDark
                              ? AppColors.textPrimaryDark
                              : AppColors.textPrimaryLight,
                        ),
                      ),
                      Text(
                        _roleLabel(role),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.labelSm.copyWith(
                          color: isDark
                              ? AppColors.textMutedDark
                              : AppColors.textMutedLight,
                        ),
                      ),
                    ],
                  ),
                ),
                Icon(
                  Icons.unfold_more_rounded,
                  size: 20,
                  color: isDark
                      ? AppColors.textMutedDark
                      : AppColors.textMutedLight,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

String _roleLabel(String role) => switch (role) {
      'super_admin' => 'Super Admin Workspace',
      'admin' => 'Admin Workspace',
      'manager' => 'Manager Workspace',
      _ => 'Field MR Workspace',
    };

/* ── Global Search Delegate ───────────────────────────────────────────────── */

/// Searches cached business records first, then navigation modules.
///
/// The previous delegate only matched module labels, so typing a doctor's name
/// returned "no results" — the single least useful thing a top-bar search can
/// do in an SFA. Records come from the local entity cache, so this keeps
/// working offline.
class _GlobalSearch extends SearchDelegate<void> {
  _GlobalSearch(this.modules);

  final List<AppModule> modules;

  @override
  String get searchFieldLabel => 'Search doctors, chemists, records…';

  @override
  ThemeData appBarTheme(BuildContext context) {
    final theme = Theme.of(context);
    return theme.copyWith(
      appBarTheme: theme.appBarTheme
          .copyWith(backgroundColor: theme.colorScheme.surface),
      inputDecorationTheme:
          const InputDecorationTheme(border: InputBorder.none, filled: false),
    );
  }

  @override
  List<Widget> buildActions(BuildContext context) => [
        if (query.isNotEmpty)
          IconButton(
              tooltip: 'Clear',
              onPressed: () => query = '',
              icon: const Icon(Icons.clear_rounded)),
      ];

  @override
  Widget buildLeading(BuildContext context) => IconButton(
        tooltip: 'Back',
        onPressed: () => close(context, null),
        icon: const Icon(Icons.arrow_back_rounded),
      );

  @override
  Widget buildResults(BuildContext context) => _results(context);

  @override
  Widget buildSuggestions(BuildContext context) => _results(context);

  List<AppModule> get _moduleMatches {
    final needle = query.trim().toLowerCase();
    if (needle.isEmpty) return modules.take(6).toList();
    return modules
        .where((m) => m.label.toLowerCase().contains(needle))
        .toList();
  }

  Widget _results(BuildContext context) {
    final needle = query.trim();

    return Consumer(
      builder: (context, ref, _) {
        final tenantId =
            ref.watch(authNotifierProvider).valueOrNull?.user?.tenantId;
        final moduleHits = _moduleMatches;

        if (needle.length < 2 || tenantId == null) {
          return _sections(context, const [], moduleHits, hint: needle.isEmpty);
        }

        return FutureBuilder<List<CachedEntityHit>>(
          future: ref.read(entityCacheProvider.future).then(
              (cache) => cache.searchAll(tenantId: tenantId, query: needle)),
          builder: (context, snapshot) {
            if (snapshot.connectionState == ConnectionState.waiting) {
              return const Center(
                child: Padding(
                  padding: EdgeInsets.all(AppSpacing.xl),
                  child: CircularProgressIndicator(),
                ),
              );
            }
            if (snapshot.hasError) {
              // Records are unavailable, but module navigation still works —
              // degrade to that rather than showing nothing.
              return _sections(context, const [], moduleHits,
                  recordsFailed: true);
            }
            return _sections(context, snapshot.data ?? const [], moduleHits);
          },
        );
      },
    );
  }

  Widget _sections(
    BuildContext context,
    List<CachedEntityHit> records,
    List<AppModule> moduleHits, {
    bool hint = false,
    bool recordsFailed = false,
  }) {
    final theme = Theme.of(context);

    if (!hint && records.isEmpty && moduleHits.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.search_off_rounded,
                  size: 40, color: theme.colorScheme.onSurfaceVariant),
              const SizedBox(height: AppSpacing.md),
              Text(
                'Nothing matches "$query"',
                style: AppTextStyles.bodyMd
                    .copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            ],
          ),
        ),
      );
    }

    return ListView(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      children: [
        if (recordsFailed)
          Padding(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.sm, AppSpacing.lg, AppSpacing.sm),
            child: Text(
              'Records unavailable offline — showing modules only.',
              style: AppTextStyles.labelSm.copyWith(color: AppColors.warning),
            ),
          ),
        if (records.isNotEmpty) ...[
          const _SearchSectionHeader(label: 'Records'),
          for (final hit in records)
            _RecordResultTile(hit: hit, onOpen: () => close(context, null)),
        ],
        if (moduleHits.isNotEmpty) ...[
          _SearchSectionHeader(label: hint ? 'Jump to' : 'Modules'),
          for (final item in moduleHits)
            ListTile(
              leading: Container(
                width: 38,
                height: 38,
                decoration: BoxDecoration(
                  color: theme.colorScheme.surfaceContainerLow,
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Icon(item.icon, size: 20, color: AppColors.brand600),
              ),
              title: Text(item.label,
                  style: AppTextStyles.bodyLg
                      .copyWith(color: theme.colorScheme.onSurface)),
              subtitle: Text(
                AppModules.groupLabel(item.group),
                style: AppTextStyles.labelSm
                    .copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
              onTap: () {
                close(context, null);
                context.go(item.path);
              },
            ),
        ],
      ],
    );
  }
}

class _SearchSectionHeader extends StatelessWidget {
  const _SearchSectionHeader({required this.label});
  final String label;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(
          AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xs),
      child: Text(
        label.toUpperCase(),
        style: AppTextStyles.overline
            .copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
      ),
    );
  }
}

class _RecordResultTile extends StatelessWidget {
  const _RecordResultTile({required this.hit, required this.onOpen});

  final CachedEntityHit hit;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final module = AppModules.byId(hit.module);

    return ListTile(
      leading: Container(
        width: 38,
        height: 38,
        decoration: BoxDecoration(
          color: AppColors.brand500.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(AppRadius.sm),
        ),
        child: Icon(module?.icon ?? Icons.description_outlined,
            size: 20, color: AppColors.brand600),
      ),
      title: Text(
        hit.label.isEmpty ? 'Untitled record' : hit.label,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style:
            AppTextStyles.bodyLg.copyWith(color: theme.colorScheme.onSurface),
      ),
      subtitle: Text(
        [module?.label, hit.detail]
            .whereType<String>()
            .where((v) => v.isNotEmpty)
            .join(' · '),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: AppTextStyles.labelSm
            .copyWith(color: theme.colorScheme.onSurfaceVariant),
      ),
      onTap: module == null
          ? null
          : () {
              onOpen();
              context.go(module.path);
            },
    );
  }
}
