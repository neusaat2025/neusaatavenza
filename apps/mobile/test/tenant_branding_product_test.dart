// A company's branding is its display name and logo; the app is always
// "Neusaat Avenza", whatever a company stored before (decision 2026-12-07).
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/branding/tenant_branding.dart';

void main() {
  test('keeps the company name and logo, never a renamed product', () {
    final b = TenantBranding.fromJson({'appName': 'RenamerApp', 'title': 'Renamer', 'subtitle': 'Our suite', 'iconText': 'XYZ', 'iconUrl': 'https://cdn/x.png'});
    expect(b.title, 'Renamer');
    expect(b.iconUrl, 'https://cdn/x.png');
    expect(b.appName, 'Neusaat Avenza');
    expect(b.subtitle, 'Field intelligence suite');
  });
}
