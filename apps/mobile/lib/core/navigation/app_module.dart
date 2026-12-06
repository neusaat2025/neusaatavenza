import 'package:flutter/material.dart';

enum ModuleGroup {
  overview,
  field,
  clients,
  sales,
  learning,
  inventory,
  org,
  insights,
  warehouse,
  personal
}

class AppModule {
  const AppModule({
    required this.id,
    required this.label,
    required this.path,
    required this.icon,
    required this.group,
    this.endpoint,
  });

  final String id;
  final String label;
  final String path;
  final IconData icon;
  final ModuleGroup group;
  final String? endpoint;
}

/// The mobile navigation contract. IDs intentionally match the API/web RBAC
/// registry so tenant permission changes apply without app releases.
class AppModules {
  AppModules._();

  static const all = <AppModule>[
    AppModule(
        id: 'dashboard',
        label: 'Dashboard',
        path: '/dashboard',
        icon: Icons.dashboard_outlined,
        group: ModuleGroup.overview),
    AppModule(
        id: 'ai_agent',
        label: 'My Agent',
        path: '/agent',
        icon: Icons.assistant_outlined,
        group: ModuleGroup.overview),
    AppModule(
        id: 'live',
        label: 'Live Tracking',
        path: '/live',
        icon: Icons.location_on_outlined,
        group: ModuleGroup.overview),
    AppModule(
        id: 'live',
        label: 'Field Days',
        path: '/field-days',
        icon: Icons.event_available_outlined,
        group: ModuleGroup.overview),
    // The rep's own route and stops. Split from `live`, which gates the
    // manager's team map — one id used to serve both screens, so a rep could
    // not be given their own day without also being given everyone's position.
    AppModule(
        id: 'my_day',
        label: 'My Day',
        path: '/my-day',
        icon: Icons.route_outlined,
        group: ModuleGroup.overview),
    AppModule(
        id: 'dashboard',
        label: 'Company Updates',
        path: '/notices',
        icon: Icons.campaign_outlined,
        group: ModuleGroup.overview,
        endpoint: '/announcements'),
    AppModule(
        id: 'tour_plan',
        label: 'Tour Plan',
        path: '/tour-plan',
        icon: Icons.calendar_month_outlined,
        group: ModuleGroup.field),
    AppModule(
        id: 'daily_plan',
        label: 'Daily Plan',
        path: '/daily-plan',
        icon: Icons.today_outlined,
        group: ModuleGroup.field),
    // No 'Route Planner' entry. `/routes` on mobile was never a planner — it
    // fell through to the generic module screen, which listed raw route rows
    // with no way to create, order or approve one. The planning surface is
    // Tour Plan; approving a plan now materialises the day Routes that My Day
    // and check-in read, so a second planner would be a duplicate of it.
    AppModule(
        id: 'coverage',
        label: 'Coverage',
        path: '/coverage',
        icon: Icons.track_changes_outlined,
        group: ModuleGroup.field),
    AppModule(
        id: 'visits',
        label: 'Visits',
        path: '/visits',
        icon: Icons.event_note_outlined,
        group: ModuleGroup.field),
    AppModule(
        id: 'dcr',
        label: 'DCR',
        path: '/dcr',
        icon: Icons.fact_check_outlined,
        group: ModuleGroup.field),
    AppModule(
        id: 'detailing',
        label: 'e-Detailing',
        path: '/detailing',
        icon: Icons.slideshow_outlined,
        group: ModuleGroup.field),
    AppModule(
        id: 'rcpa',
        label: 'RCPA',
        path: '/rcpa',
        icon: Icons.bar_chart_outlined,
        group: ModuleGroup.field),
    AppModule(
        id: 'samples',
        label: 'Samples',
        path: '/samples',
        icon: Icons.medication_outlined,
        group: ModuleGroup.field),
    AppModule(
        id: 'expenses',
        label: 'Expenses',
        path: '/expenses',
        icon: Icons.receipt_long_outlined,
        group: ModuleGroup.field),
    AppModule(
        id: 'events',
        label: 'Events / CME',
        path: '/events',
        icon: Icons.event_available_outlined,
        group: ModuleGroup.field),
    AppModule(
        id: 'doctors',
        label: 'Doctors',
        path: '/doctors',
        icon: Icons.medical_services_outlined,
        group: ModuleGroup.clients),
    AppModule(
        id: 'chemists',
        label: 'Chemists',
        path: '/chemists',
        icon: Icons.local_pharmacy_outlined,
        group: ModuleGroup.clients),
    AppModule(
        id: 'stockists',
        label: 'Stockists',
        path: '/stockists',
        icon: Icons.store_outlined,
        group: ModuleGroup.clients,
        endpoint: '/stockists'),
    AppModule(
        id: 'farms',
        label: 'Farms',
        path: '/farms',
        icon: Icons.agriculture_outlined,
        group: ModuleGroup.clients,
        endpoint: '/farms'),
    AppModule(
        id: 'client_approvals',
        label: 'Client Approvals',
        path: '/client-approvals',
        icon: Icons.fact_check_outlined,
        group: ModuleGroup.clients),
    AppModule(
        id: 'orders',
        label: 'Primary Orders',
        path: '/orders',
        icon: Icons.shopping_cart_outlined,
        group: ModuleGroup.sales,
        endpoint: '/orders'),
    AppModule(
        id: 'secondary_orders',
        label: 'Secondary Orders',
        path: '/secondary-orders',
        icon: Icons.shopping_bag_outlined,
        group: ModuleGroup.sales,
        endpoint: '/secondary-orders'),
    AppModule(
        id: 'schemes',
        label: 'Schemes',
        path: '/schemes',
        icon: Icons.sell_outlined,
        group: ModuleGroup.sales,
        endpoint: '/schemes'),
    AppModule(
        id: 'elearning',
        label: 'E-Learning',
        path: '/elearning',
        icon: Icons.school_outlined,
        group: ModuleGroup.learning,
        endpoint: '/elearning/courses'),
    AppModule(
        id: 'inventory',
        label: 'Inventory Hub',
        path: '/inventory',
        icon: Icons.inventory_2_outlined,
        group: ModuleGroup.inventory,
        endpoint: '/inventory/company'),
    AppModule(
        id: 'warehouse',
        label: 'Warehouse Home',
        path: '/warehouse',
        icon: Icons.warehouse_outlined,
        group: ModuleGroup.inventory),
    AppModule(
        id: 'stock_requests',
        label: 'Stock Requests',
        path: '/stock-requests',
        icon: Icons.playlist_add_check_outlined,
        group: ModuleGroup.inventory),
    AppModule(
        id: 'order_fulfilment',
        label: 'Order Fulfilment',
        path: '/order-fulfilment',
        icon: Icons.local_shipping_outlined,
        group: ModuleGroup.inventory),
    AppModule(
        id: 'batches',
        label: 'Batch Tracking',
        path: '/batches',
        icon: Icons.qr_code_scanner_outlined,
        group: ModuleGroup.inventory,
        endpoint: '/batches'),
    AppModule(
        id: 'warehouse_reports',
        label: 'Warehouse Reports',
        path: '/warehouse-reports',
        icon: Icons.analytics_outlined,
        group: ModuleGroup.inventory),
    AppModule(
        id: 'org',
        label: 'Org Chart',
        path: '/org',
        icon: Icons.account_tree_outlined,
        group: ModuleGroup.org,
        endpoint: '/org'),
    AppModule(
        id: 'territories',
        label: 'Headquarters',
        path: '/territories',
        icon: Icons.map_outlined,
        group: ModuleGroup.org,
        endpoint: '/territories'),
    AppModule(
        id: 'team',
        label: 'Team',
        path: '/team',
        icon: Icons.groups_outlined,
        group: ModuleGroup.org,
        endpoint: '/integrations/hrms/employees'),
    AppModule(
        id: 'users',
        label: 'Users',
        path: '/users',
        icon: Icons.manage_accounts_outlined,
        group: ModuleGroup.org,
        endpoint: '/admin/users'),
    AppModule(
        id: 'compliance',
        label: 'Compliance',
        path: '/compliance',
        icon: Icons.verified_user_outlined,
        group: ModuleGroup.org,
        endpoint: '/fraud/visits?status=open&limit=100'),
    AppModule(
        id: 'compliance',
        label: 'Access Reviews',
        path: '/access-reviews',
        icon: Icons.lock_open_outlined,
        group: ModuleGroup.org),
    AppModule(
        id: 'leaderboard',
        label: 'Leaderboard',
        path: '/leaderboard',
        icon: Icons.leaderboard_outlined,
        group: ModuleGroup.insights),
    AppModule(
        id: 'travel_attendance',
        label: 'Travel & Attendance',
        path: '/travel-attendance',
        icon: Icons.location_on_outlined,
        group: ModuleGroup.insights),
    AppModule(
        id: 'payroll_status',
        label: 'My Payroll Payments',
        path: '/payroll-status',
        icon: Icons.receipt_outlined,
        group: ModuleGroup.insights),
    AppModule(
        id: 'insights',
        label: 'Insights',
        path: '/insights',
        icon: Icons.auto_awesome_outlined,
        group: ModuleGroup.insights,
        endpoint: '/ai/insights'),
    AppModule(
        id: 'insights',
        label: 'Predictions',
        path: '/predictions',
        icon: Icons.tips_and_updates_outlined,
        group: ModuleGroup.insights,
        endpoint: '/predictions/visits'),
    // No `endpoint`: reports has its own screen rather than the generic
    // one-endpoint module screen, so there is no single list to fetch. The
    // entry stays for the drawer, permissions and deep linking.
    AppModule(
        id: 'reports',
        label: 'Reports',
        path: '/reports',
        icon: Icons.description_outlined,
        group: ModuleGroup.insights),
    // Employee self-service, from the HRMS mobile specification. The ids are
    // the API's own modules, so the company's plan and the person's role decide
    // who sees them, as on the web.
    AppModule(
        id: 'hr_my_leave',
        label: 'My Leave',
        path: '/my-leave',
        icon: Icons.beach_access_outlined,
        group: ModuleGroup.personal),
    AppModule(
        id: 'hr_my_attendance',
        label: 'My Attendance',
        path: '/my-attendance',
        icon: Icons.calendar_today_outlined,
        group: ModuleGroup.personal),
    AppModule(
        id: 'hr_my_overtime',
        label: 'My Overtime',
        path: '/my-overtime',
        icon: Icons.more_time_outlined,
        group: ModuleGroup.personal),
    AppModule(
        id: 'hr_my_payslips',
        label: 'My Payslips',
        path: '/my-payslips',
        icon: Icons.account_balance_wallet_outlined,
        group: ModuleGroup.personal),
    AppModule(
        id: 'targets',
        label: 'My Incentives',
        path: '/my-incentives',
        icon: Icons.emoji_events_outlined,
        group: ModuleGroup.personal),
  ];

  /// The self-service screens office staff may use on the phone. The API
  /// lets the `employee` role reach these and nothing field-side.
  static const selfServicePaths = ['/my-leave', '/my-attendance', '/my-overtime', '/my-payslips'];

  static AppModule? forPath(String location) {
    final matches = all
        .where((item) =>
            location == item.path || location.startsWith('${item.path}/'))
        .toList()
      ..sort((a, b) => b.path.length.compareTo(a.path.length));
    return matches.isEmpty ? null : matches.first;
  }

  static List<AppModule> forWorkspace(
      bool warehouse, bool Function(String) can) {
    final visible = all.where((item) => item.path == '/notices' || can(item.id));
    if (!warehouse) return visible.toList();
    const paths = [
      '/notices',
      '/warehouse',
      '/order-fulfilment',
      '/inventory',
      '/samples',
      '/stock-requests',
      '/batches',
      '/warehouse-reports',
      '/expenses',
      '/payroll-status',
      ...selfServicePaths,
    ];
    return paths
        .expand((path) => visible.where((item) => item.path == path))
        .map((item) => AppModule(
            id: item.id,
            label: item.label,
            path: item.path,
            icon: item.icon,
            endpoint: item.endpoint,
            group: item.path == '/notices' || ['expenses', 'payroll_status'].contains(item.id) || selfServicePaths.contains(item.path)
                ? ModuleGroup.personal
                : ModuleGroup.inventory))
        .toList();
  }

  /// Lookup by module id (entity-cache rows are tagged with the module id).
  static AppModule? byId(String id) {
    for (final item in all) {
      if (item.id == id) return item;
    }
    return null;
  }

  static AppModule? byPath(String path) {
    for (final item in all) {
      if (item.path == path) return item;
    }
    return null;
  }

  static String groupLabel(ModuleGroup group) => switch (group) {
        ModuleGroup.warehouse => 'Warehouse',
        ModuleGroup.personal => 'Personal',
        ModuleGroup.overview => 'Overview',
        ModuleGroup.field => 'Field',
        ModuleGroup.clients => 'Clients',
        ModuleGroup.sales => 'Sales',
        ModuleGroup.learning => 'Learning',
        ModuleGroup.inventory => 'Warehouse',
        ModuleGroup.org => 'Organization',
        ModuleGroup.insights => 'Reports',
      };
}
