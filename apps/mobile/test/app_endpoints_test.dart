// Debug builds talk to the local API; release builds (the Play Store bundle)
// talk to production. A build flag can still point either anywhere, and a
// developer's .env never leaks a local address into a release build.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/config/app_endpoints.dart';

void main() {
  test('release builds use production unless a build flag says otherwise', () {
    expect(resolveEndpoint(release: true, define: '', envFile: 'http://localhost:4300/api/v1', local: AppEndpoints.localApi, production: AppEndpoints.productionApi),
        'https://api.avenza.neusaat.com/api/v1');
    expect(resolveEndpoint(release: true, define: 'https://staging.example.com/api/v1', envFile: null, local: AppEndpoints.localApi, production: AppEndpoints.productionApi),
        'https://staging.example.com/api/v1');
  });

  test('debug builds use the build flag, then .env, then the local demo', () {
    expect(resolveEndpoint(release: false, define: '', envFile: null, local: AppEndpoints.localApi, production: AppEndpoints.productionApi),
        'http://localhost:4300/api/v1');
    expect(resolveEndpoint(release: false, define: '', envFile: ' http://10.0.2.2:4300/api/v1 ', local: AppEndpoints.localApi, production: AppEndpoints.productionApi),
        'http://10.0.2.2:4300/api/v1');
    expect(resolveEndpoint(release: false, define: 'http://192.168.1.5:4300/api/v1', envFile: 'x', local: AppEndpoints.localApi, production: AppEndpoints.productionApi),
        'http://192.168.1.5:4300/api/v1');
  });

  test('the production addresses are the live ones', () {
    expect(AppEndpoints.productionApi, 'https://api.avenza.neusaat.com/api/v1');
    expect(AppEndpoints.productionWeb, 'https://avenza.neusaat.com');
    expect(AppEndpoints.localWeb, 'http://localhost:3300');
  });
}
