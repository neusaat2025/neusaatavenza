import '../router/app_router.dart';

/// Where a notification is allowed to send the app.
///
/// The `route` on a push payload is chosen by the server, but it arrives over
/// the network and is handed straight to the router — so it is treated as
/// untrusted input rather than trusted because of where it came from. Anything
/// not on this list is dropped in favour of the notifications screen.
///
/// Two things this prevents. A malformed or stale route from an older server
/// build would otherwise throw inside `go()` and leave the app on a blank
/// screen. And a route naming a screen the rep has no permission for would
/// bounce through the router's access-denied redirect, which reads as a bug to
/// the person who just tapped a notification they were sent.
///
/// Deep-link targets only: routes reached by tapping a notification about a
/// specific thing. Deliberately not every route in the app.
const Set<String> notificationDeepLinkRoutes = {
  '/settings/integrations/payroll',
  AppRoutes.notifications,
  AppRoutes.dashboard,
  AppRoutes.dailyPlan,
  AppRoutes.dcr,
  AppRoutes.visits,
  AppRoutes.expenses,
  AppRoutes.tourPlan,
  AppRoutes.orders,
  AppRoutes.secondaryOrders,
  AppRoutes.elearning,
  AppRoutes.appeal,
  AppRoutes.managerUnlockReview,
  AppRoutes.doctors,
  AppRoutes.chemists,
  AppRoutes.fieldDays,
  AppRoutes.travelAttendance,
  AppRoutes.notices,
};

/// The route to actually navigate to, given what the payload asked for.
///
/// Falls back to the notifications screen rather than doing nothing: the rep
/// tapped something and is owed a destination, and the notification itself is
/// listed there whatever it was about.
/// HR notifications link to the web's People pages; the phone has its own
/// screens for these, where approvers also find what waits for them.
const Map<String, String> _webHrRoutes = {
  '/people/leave': '/my-leave',
  '/people/overtime': '/my-overtime',
  '/people/payslips': '/my-payslips',
};

String sanitizeNotificationRoute(String? route) {
  final trimmed = route?.trim();
  if (trimmed == null || trimmed.isEmpty) return AppRoutes.notifications;
  final uri = Uri.tryParse(trimmed);
  if (uri != null && !uri.hasAuthority && !uri.hasScheme && _webHrRoutes.containsKey(uri.path)) {
    return _webHrRoutes[uri.path]!;
  }
  // `/alerts` is the legacy API collection, not a mobile screen. Device
  // integrity notifications from older servers used it as a deep link, which
  // previously bounced back to this inbox. Their actionable home is Field Days.
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      !uri.hasFragment &&
      uri.path == '/alerts' &&
      uri.queryParameters.isEmpty) {
    return AppRoutes.fieldDays;
  }
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      !uri.hasFragment &&
      uri.path == AppRoutes.notices &&
      uri.queryParameters.length == 1 &&
      uri.queryParametersAll['post']?.length == 1 &&
      RegExp(r'^[a-zA-Z0-9-]{1,100}$')
          .hasMatch(uri.queryParameters['post'] ?? '')) {
    return trimmed;
  }
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      !uri.hasFragment &&
      uri.path == AppRoutes.dcr &&
      uri.queryParameters.keys
          .every((key) => key == 'report' || key == 'status') &&
      (uri.queryParameters['report'] == null ||
          RegExp(r'^[a-zA-Z0-9-]{1,100}$')
              .hasMatch(uri.queryParameters['report']!)) &&
      (uri.queryParameters['status'] == null ||
          const {'draft', 'submitted', 'pending', 'approved', 'rejected'}
              .contains(uri.queryParameters['status']))) {
    return trimmed;
  }
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      uri.path == AppRoutes.fieldDays &&
      uri.queryParameters.keys
          .every((key) => key == 'session' || key == 'alert') &&
      uri.queryParameters.containsKey('session') &&
      RegExp(r'^[a-zA-Z0-9-]{1,100}$')
          .hasMatch(uri.queryParameters['session'] ?? '') &&
      (uri.queryParameters['alert'] == null ||
          RegExp(r'^[a-zA-Z0-9-]{1,100}$')
              .hasMatch(uri.queryParameters['alert']!))) {
    return trimmed;
  }
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      uri.path == AppRoutes.travelAttendance &&
      uri.queryParameters.keys
          .every((key) => key == 'workday' || key == 'review') &&
      uri.queryParameters.containsKey('workday') &&
      uri.queryParameters.containsKey('review') &&
      RegExp(r'^[a-zA-Z0-9-]{1,100}$')
          .hasMatch(uri.queryParameters['workday'] ?? '') &&
      RegExp(r'^[a-zA-Z0-9-]{1,100}$')
          .hasMatch(uri.queryParameters['review'] ?? '')) {
    return trimmed;
  }
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      uri.path == AppRoutes.tourPlan &&
      uri.queryParameters.keys
          .every((key) => key == 'plan' || key == 'month') &&
      (uri.queryParameters['plan'] == null ||
          RegExp(r'^[a-zA-Z0-9-]{1,100}$')
              .hasMatch(uri.queryParameters['plan']!)) &&
      (uri.queryParameters['month'] == null ||
          RegExp(r'^\d{4}-(0[1-9]|1[0-2])$')
              .hasMatch(uri.queryParameters['month']!))) {
    return trimmed;
  }
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      uri.path == '/order-fulfilment' &&
      uri.queryParameters.keys
          .every((key) => key == 'order' || key == 'view' || key == 'state') &&
      (uri.queryParameters['order'] == null ||
          RegExp(r'^[a-zA-Z0-9-]{1,100}$')
              .hasMatch(uri.queryParameters['order']!)) &&
      (uri.queryParameters['view'] == null ||
          const {'mine', 'assigned', 'team', 'fulfilment', 'history', 'legacy'}
              .contains(uri.queryParameters['view'])) &&
      (uri.queryParameters['state'] == null ||
          RegExp(r'^[a-z_]{1,50}$').hasMatch(uri.queryParameters['state']!))) {
    return trimmed;
  }
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      {AppRoutes.expenses, AppRoutes.orders}.contains(uri.path) &&
      uri.queryParameters.length == 1 &&
      ((uri.path == AppRoutes.expenses &&
              uri.queryParameters.containsKey('expense')) ||
          (uri.path == AppRoutes.orders &&
              uri.queryParameters.containsKey('order'))) &&
      RegExp(r'^[a-zA-Z0-9-]{1,100}$').hasMatch(uri.queryParameters[
              uri.path == AppRoutes.expenses ? 'expense' : 'order'] ??
          '')) {
    return trimmed;
  }
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      uri.path == '/stock-requests' &&
      uri.queryParameters.keys.every(
          (key) => {'request', 'view', 'purpose', 'status'}.contains(key)) &&
      (uri.queryParameters['request'] == null ||
          RegExp(r'^[a-zA-Z0-9-]{1,100}$')
              .hasMatch(uri.queryParameters['request']!)) &&
      (uri.queryParameters['view'] == null ||
          const {
            'mine',
            'assigned',
            'fulfilment',
            'history',
            'catalogue',
            'resolution'
          }.contains(uri.queryParameters['view'])) &&
      (uri.queryParameters['purpose'] == null ||
          const {'sample', 'company'}
              .contains(uri.queryParameters['purpose'])) &&
      (uri.queryParameters['status'] == null ||
          RegExp(r'^[a-z_]{1,50}$').hasMatch(uri.queryParameters['status']!))) {
    return trimmed;
  }
  if (uri != null &&
      !uri.hasAuthority &&
      !uri.hasScheme &&
      {'/client-approvals', '/payroll-status'}.contains(uri.path) &&
      uri.queryParameters.keys.every((key) => key == 'request') &&
      (uri.queryParameters['request'] == null ||
          RegExp(r'^[a-zA-Z0-9-]{1,100}$')
              .hasMatch(uri.queryParameters['request']!))) {
    return trimmed;
  }
  if (!notificationDeepLinkRoutes.contains(trimmed)) {
    return AppRoutes.notifications;
  }
  return trimmed;
}
