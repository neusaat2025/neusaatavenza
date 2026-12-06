import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';

class Principal {
  const Principal({required this.id, required this.name, required this.primaryColor, this.logoUrl});
  final String id;
  final String name;
  final String primaryColor; // hex #RRGGBB
  final String? logoUrl;

  Color get color {
    final hex = primaryColor.replaceFirst('#', '');
    final v = int.tryParse(hex, radix: 16) ?? 0x3B5BDB;
    return Color(0xFF000000 | v);
  }

  factory Principal.fromJson(Map<String, dynamic> j) => Principal(
        id: j['id'] as String,
        name: j['name'] as String,
        primaryColor: (j['primaryColor'] as String?) ?? '#3B5BDB',
        logoUrl: j['logoUrl'] as String?,
      );
}

class PrincipalApi {
  PrincipalApi(this._dio);
  final Dio _dio;
  Future<List<Principal>> list() async {
    final r = await _dio.get<List<dynamic>>('/principals');
    return (r.data ?? const [])
        .whereType<Map>()
        .map((e) => Principal.fromJson(e.cast<String, dynamic>()))
        .toList();
  }
}

final principalApiProvider = Provider<PrincipalApi>((ref) => PrincipalApi(ref.watch(apiClientProvider)));

final principalsProvider = FutureProvider<List<Principal>>((ref) => ref.watch(principalApiProvider).list());

/// Currently selected principal id (null = all).
final selectedPrincipalIdProvider = StateProvider<String?>((_) => null);

/// Effective theme accent colour for the selected principal.
final principalThemeColorProvider = Provider<Color>((ref) {
  final id = ref.watch(selectedPrincipalIdProvider);
  if (id == null) return AppColors.brand500;
  final list = ref.watch(principalsProvider).asData?.value ?? const <Principal>[];
  for (final p in list) {
    if (p.id == id) return p.color;
  }
  return AppColors.brand500;
});

class PrincipalSwitcher extends ConsumerWidget {
  const PrincipalSwitcher({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(principalsProvider);
    final selected = ref.watch(selectedPrincipalIdProvider);
    return async.when(
      loading: () => const SizedBox.shrink(),
      error: (_, __) => const SizedBox.shrink(),
      data: (list) {
        if (list.length <= 1) return const SizedBox.shrink();
        return DropdownButton<String?>(
          value: selected,
          hint: const Text('All principals'),
          items: [
            const DropdownMenuItem<String?>(value: null, child: Text('All principals')),
            ...list.map((p) => DropdownMenuItem<String?>(
                  value: p.id,
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Container(width: 10, height: 10, decoration: BoxDecoration(color: p.color, shape: BoxShape.circle)),
                    const SizedBox(width: 6),
                    Text(p.name),
                  ]),
                )),
          ],
          onChanged: (v) => ref.read(selectedPrincipalIdProvider.notifier).state = v,
        );
      },
    );
  }
}
