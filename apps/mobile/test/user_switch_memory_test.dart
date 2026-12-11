import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/features/manager/manager_dashboard_screen.dart';

/// Sign-out clears in-memory server data by invalidating [apiClientProvider]
/// (AuthNotifier._invalidateUserScopedMemory). Only providers that *watch* the
/// client are cleared that way; one that merely reads it keeps the previous
/// person's data, and on a shared handset the next manager saw the previous
/// company's team on their dashboard.

String signedInAs = 'first';

Dio _fakeDio() {
  final dio = Dio(BaseOptions(baseUrl: 'http://test'));
  dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
    handler.resolve(Response(requestOptions: options, statusCode: 200, data: {
      'reps': [
        {'userId': 'u-$signedInAs', 'name': '$signedInAs rep', 'visitsToday': 0, 'plannedToday': 0, 'dcrPending': 0},
      ],
    }));
  }));
  return dio;
}

void main() {
  test('manager team list is fetched again after the signed-in user changes', () async {
    signedInAs = 'first';
    final container = ProviderContainer(overrides: [apiClientProvider.overrideWith((ref) => _fakeDio())]);
    addTearDown(container.dispose);
    final sub = container.listen(managerTeamStatusProvider, (_, __) {});
    addTearDown(sub.close);

    final before = await container.read(managerTeamStatusProvider.future);
    expect(before.single.name, 'first rep');

    // What logout does, then the next person signs in.
    signedInAs = 'second';
    container.invalidate(apiClientProvider);

    final after = await container.read(managerTeamStatusProvider.future);
    expect(after.single.name, 'second rep');
  });

  // Also covers providers built on the client (fieldDayApiProvider watches it):
  // the field-day controller read that one, so the next person on the phone
  // saw the previous rep's active field day.
  test('no server-data provider reads the API client, or a provider built on it, without watching it', () {
    final top = RegExp(r'^final\s+(\w+Provider)\s*=', multiLine: true);
    final boundary = RegExp(r'^(final|class|abstract|Future|void|enum|typedef|const|@|[A-Z]\w*[<\s])', multiLine: true);
    final providerBody = RegExp(r'Provider[\w.<>, ?]*\(\s*\(ref');
    final notifier = RegExp(r'class (\w+) extends \w*Notifier\w*<[^{]*\{');
    final watchRe = RegExp(r'ref\.watch\((\w+Provider)');
    final readRe = RegExp(r'ref\.read\((\w+Provider)(?:\.notifier|\.future)?\)');
    // Reads the current value inside a callback (redirect), not while building.
    const allowed = {'routerProvider', 'AuthNotifier'};

    final defs = <String, (String, String)>{}; // provider -> (file, body)
    final builds = <String, (String, String)>{}; // notifier class -> (file, build body)
    for (final file in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      final src = file.readAsStringSync();
      for (final m in top.allMatches(src)) {
        final rest = src.substring(m.end);
        final end = boundary.firstMatch(rest);
        defs[m.group(1)!] = (file.path, src.substring(m.start, m.end + (end?.start ?? rest.length)));
      }
      for (final m in notifier.allMatches(src)) {
        final build = RegExp(r'\bbuild\([^)]*\)\s*(async\s*)?\{').firstMatch(src.substring(m.end));
        if (build == null) continue;
        var i = m.end + build.end;
        var depth = 1;
        while (depth > 0 && i < src.length) {
          if (src[i] == '{') depth++;
          if (src[i] == '}') depth--;
          i++;
        }
        builds[m.group(1)!] = (file.path, src.substring(m.end + build.start, i));
      }
    }
    String withBuild(String body) => body + builds.entries.where((c) => body.contains('${c.key}.new')).map((c) => c.value.$2).join();

    final dependsOnClient = {'apiClientProvider'};
    for (var grew = true; grew;) {
      grew = false;
      for (final d in defs.entries) {
        if (dependsOnClient.contains(d.key)) continue;
        if (watchRe.allMatches(withBuild(d.value.$2)).any((m) => dependsOnClient.contains(m.group(1)))) {
          dependsOnClient.add(d.key);
          grew = true;
        }
      }
    }

    final offenders = <String>[];
    for (final d in defs.entries) {
      if (allowed.contains(d.key) || !providerBody.hasMatch(d.value.$2)) continue;
      final bad = readRe.allMatches(d.value.$2).map((m) => m.group(1)!).where(dependsOnClient.contains).toSet();
      if (bad.isNotEmpty) offenders.add('${d.value.$1} ${d.key} reads $bad');
    }
    for (final c in builds.entries) {
      if (allowed.contains(c.key)) continue;
      final bad = readRe.allMatches(c.value.$2).map((m) => m.group(1)!).where(dependsOnClient.contains).toSet();
      if (bad.isNotEmpty) offenders.add('${c.value.$1} ${c.key}.build reads $bad');
    }
    expect(offenders, isEmpty, reason: 'Use ref.watch(...) so sign-out clears this data:\n${offenders.join('\n')}');
  });

  // After a rep signed out with an open field day, the phone kept recording
  // whoever held it into that rep's route. (Sign-out cannot stop it itself:
  // the tracking service depends on the signed-in user, a circular read.)
  test('field-day tracking stops when the signed-in person changes', () {
    final src = File('lib/core/location/field_day_tracking_service.dart').readAsStringSync();
    final provider = src.substring(src.indexOf('final fieldDayTrackingServiceProvider'));
    expect(provider, contains('ref.listen(authNotifierProvider'));
    expect(RegExp(r'previous != null && previous != next\) unawaited\(service\.stop\(').hasMatch(provider), isTrue);
  });
}
