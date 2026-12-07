import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../features/auth/auth_notifier.dart';
import '../api/dio_client.dart';

class TenantBranding {
  const TenantBranding({this.appName = 'Neusaat Avenza', this.title = 'Neusaat Avenza', this.subtitle = 'Field intelligence suite', this.iconText = 'NA', this.iconUrl = ''});
  final String appName;
  final String title;
  final String subtitle;
  final String iconText;
  final String iconUrl;

  factory TenantBranding.fromJson(Map<String, dynamic> json) => TenantBranding(
        // The product name is fixed; a company brands only its name and logo.
        appName: 'Neusaat Avenza',
        title: json['title']?.toString() ?? 'Neusaat Avenza',
        subtitle: 'Field intelligence suite',
        iconText: json['iconText']?.toString() ?? 'NA',
        iconUrl: json['iconUrl']?.toString() ?? '',
      );

  Map<String, dynamic> toJson() => {'appName': appName, 'title': title, 'subtitle': subtitle, 'iconText': iconText, 'iconUrl': iconUrl};

  /// The name to sign a customer-facing message with.
  ///
  /// `title` is the tenant's own name — the API defaults it to `Tenant.name`
  /// and only overrides it if the tenant set a custom one — so it is what a
  /// stockist would recognise. `appName` is the product ("Neusaat Avenza"), which
  /// means nothing to a customer, and is only a fallback for a workspace that
  /// somehow has no title. The literal default is skipped for the same reason:
  /// signing off "Thank you, Workspace" is worse than not signing off at all.
  String? get companyName {
    final candidate = title.trim();
    if (candidate.isEmpty || candidate == 'Workspace') {
      final fallback = appName.trim();
      return fallback.isEmpty ? null : fallback;
    }
    return candidate;
  }
}

class TenantBrandingNotifier extends AsyncNotifier<TenantBranding> {
  @override
  Future<TenantBranding> build() async {
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    if (user == null) return const TenantBranding();
    final key = 'tenant_branding_${user.tenantId}';
    final prefs = await SharedPreferences.getInstance();
    final cachedRaw = prefs.getString(key);
    TenantBranding? cached;
    if (cachedRaw != null) {
      try {
        cached = TenantBranding.fromJson(Map<String, dynamic>.from(jsonDecode(cachedRaw) as Map));
      } catch (_) {}
    }
    if (cached != null) {
      unawaited(_refresh(key));
      return cached;
    }
    return _refresh(key);
  }

  Future<TenantBranding> _refresh(String key) async {
    final response = await ref.read(apiClientProvider).get<dynamic>('/users/branding');
    final data = response.data;
    if (response.statusCode != 200 || data is! Map || data['branding'] is! Map) throw StateError('Could not load tenant branding');
    final branding = TenantBranding.fromJson(Map<String, dynamic>.from(data['branding'] as Map));
    await (await SharedPreferences.getInstance()).setString(key, jsonEncode(branding.toJson()));
    state = AsyncData(branding);
    return branding;
  }
}

final tenantBrandingProvider = AsyncNotifierProvider<TenantBrandingNotifier, TenantBranding>(TenantBrandingNotifier.new);
