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

  test('no server-data provider reads the API client without watching it', () {
    final offenders = <String>[];
    final top = RegExp(r'^final\s+(\w+)\s*=', multiLine: true);
    final boundary = RegExp(r'^(final|class|abstract|Future|void|enum|typedef|const|@|[A-Z]\w*[<\s])', multiLine: true);
    final providerBody = RegExp(r'Provider[\w.<>, ?]*\(\s*\(ref');
    final notifier = RegExp(r'class (\w+) extends \w*Notifier\w*<[^{]*\{');
    for (final file in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      final src = file.readAsStringSync();
      for (final m in top.allMatches(src)) {
        final rest = src.substring(m.end);
        final end = boundary.firstMatch(rest);
        final body = src.substring(m.start, m.end + (end?.start ?? rest.length));
        if (providerBody.hasMatch(body) && body.contains('ref.read(apiClientProvider)')) {
          offenders.add('${file.path} ${m.group(1)}');
        }
      }
      for (final m in notifier.allMatches(src)) {
        if (m.group(1) == 'AuthNotifier') continue; // reads on purpose: it performs the invalidation
        final build = RegExp(r'\bbuild\([^)]*\)\s*(async\s*)?\{').firstMatch(src.substring(m.end));
        if (build == null) continue;
        var i = m.end + build.end;
        var depth = 1;
        while (depth > 0 && i < src.length) {
          if (src[i] == '{') depth++;
          if (src[i] == '}') depth--;
          i++;
        }
        if (src.substring(m.end + build.start, i).contains('ref.read(apiClientProvider)')) {
          offenders.add('${file.path} ${m.group(1)}.build');
        }
      }
    }
    expect(offenders, isEmpty, reason: 'Use ref.watch(apiClientProvider) so sign-out clears this data:\n${offenders.join('\n')}');
  });
}
