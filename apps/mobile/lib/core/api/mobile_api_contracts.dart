enum MobileResponseShape { list, object }

class MobileApiContract {
  const MobileApiContract({
    required this.endpoint,
    this.queryParameters = const {},
    this.responseShape = MobileResponseShape.list,
    this.itemKeys = const [
      'items',
      'rows',
      'data',
      'users',
      'products',
      'orders',
      'schemes',
      'courses',
      'batches',
      'territories',
      'members',
      'alerts',
      'insights',
      'predictions',
      'audit',
    ],
  });

  final String endpoint;
  final Map<String, dynamic> queryParameters;
  final MobileResponseShape responseShape;
  final List<String> itemKeys;
}

/// Verified read contracts used by generic operational screens. Navigation
/// metadata remains presentation-only and cannot silently change API calls.
class MobileApiContracts {
  const MobileApiContracts._();

  static const byRoute = <String, MobileApiContract>{
    '/notices': MobileApiContract(endpoint: '/announcements'),
    '/routes': MobileApiContract(endpoint: '/routes'),
    // The directory modules ask for the API's maximum page rather than its
    // 50-row default. Search and the city filter on this screen both narrow the
    // rows already fetched, so a small default meant they silently ignored
    // everything past row 50 — a filter that quietly lies is worse than none.
    // 200 is the server's ceiling; past that these need real pagination.
    '/stockists': MobileApiContract(endpoint: '/stockists', queryParameters: {'limit': '200'}),
    '/farms': MobileApiContract(endpoint: '/farms', queryParameters: {'limit': '200'}),
    '/orders': MobileApiContract(endpoint: '/orders'),
    // Secondary Orders had no contract at all, so the generic screen never
    // called the server for it — `_load` returns early when `forRoute` is null.
    // The module rendered whatever the entity cache happened to hold and
    // nothing else, which is why it appeared to have no search, no filters and
    // no quick status: it had no data to drive them. The API has served
    // `/secondary-orders` with filtering and a summary the whole time.
    '/secondary-orders': MobileApiContract(
      endpoint: '/secondary-orders',
      queryParameters: {'limit': '100'},
    ),
    '/schemes': MobileApiContract(endpoint: '/schemes'),
    '/elearning': MobileApiContract(endpoint: '/elearning/courses'),
    '/inventory': MobileApiContract(endpoint: '/inventory/company'),
    '/batches': MobileApiContract(endpoint: '/batches'),
    '/org': MobileApiContract(endpoint: '/org'),
    '/territories': MobileApiContract(endpoint: '/territories'),
    '/team': MobileApiContract(
      endpoint: '/integrations/hrms/employees',
      responseShape: MobileResponseShape.object,
      itemKeys: ['employees'],
    ),
    '/users': MobileApiContract(endpoint: '/admin/users'),
    '/compliance': MobileApiContract(
      endpoint: '/fraud/visits',
      queryParameters: {'status': 'open', 'limit': 100},
    ),
    '/predictions': MobileApiContract(endpoint: '/predictions/visits'),
    // The nav has had a Leaderboard entry with no contract behind it, so the
    // screen could never fetch anything. `GET /leaderboard` needs no query
    // params (period/metric/compare all default server-side) but returns its
    // rows under `rankings`, which is not one of the default item keys — hence
    // the explicit list rather than a bare entry.
    '/leaderboard': MobileApiContract(
      endpoint: '/leaderboard',
      itemKeys: ['rankings'],
    ),
  };

  static MobileApiContract? forRoute(String route) => byRoute[route];
}
