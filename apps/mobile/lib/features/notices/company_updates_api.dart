import 'dart:convert';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../core/api/dio_client.dart';
import '../auth/auth_notifier.dart';

typedef UpdateJson = Map<String, dynamic>;
typedef FeedQuery = ({String filter, String search, String category});
const defaultUpdatesQuery = (filter: 'all', search: '', category: '');

class UpdatesPage {
  UpdatesPage(this.data, {this.stale = false});
  final UpdateJson data;
  final bool stale;
  List<UpdateJson> get rows => (data['rows'] as List? ?? [])
      .map((r) => Map<String, dynamic>.from(r as Map))
      .toList();
  String? get cursor => data['nextCursor'] as String?;
  int get unread => (data['unreadCount'] as num?)?.toInt() ?? 0;
  int get total => (data['total'] as num?)?.toInt() ?? rows.length;
  bool get manage => data['canManage'] == true;
}

class CompanyUpdatesApi {
  CompanyUpdatesApi(this.dio);
  final Dio dio;
  Future<UpdateJson> get(String path, [UpdateJson? query]) async =>
      Map<String, dynamic>.from((await dio.get<dynamic>('/announcements$path',
              queryParameters: query))
          .data as Map);
  Future<UpdateJson> write(String path, String method,
          [UpdateJson? data]) async =>
      Map<String, dynamic>.from((await dio.request<dynamic>(
              '/announcements$path',
              data: data,
              options: Options(method: method)))
          .data as Map);
  Future<UpdatesPage> feed(FeedQuery q, {String? cursor}) async =>
      UpdatesPage(await get('/feed', {
        'limit': 10,
        'filter': q.filter,
        'search': q.search,
        if (q.category.isNotEmpty) 'category': q.category,
        if (cursor != null) 'cursor': cursor
      }));
  Future<String> media(String id) async {
    final r = await get('/attachments/$id/ticket');
    return '${dio.options.baseUrl.replaceFirst(RegExp(r'/$'), '')}${r['path']}';
  }

  Future<UpdateJson> upload(
      String path, String name, void Function(int, int) progress) async {
    final data = FormData.fromMap(
        {'file': await MultipartFile.fromFile(path, filename: name)});
    return Map<String, dynamic>.from((await dio.post<dynamic>(
            '/announcements/attachments/upload',
            data: data,
            onSendProgress: progress))
        .data as Map);
  }
}

final companyUpdatesApiProvider =
    Provider((ref) => CompanyUpdatesApi(ref.watch(apiClientProvider)));
final companyUpdatesProvider =
    FutureProvider.family<UpdatesPage, FeedQuery>((ref, q) async {
  var current = true;
  ref.onDispose(() => current = false);
  final user = ref.watch(authNotifierProvider).valueOrNull?.user;
  if (user == null) return UpdatesPage({'rows': []});
  final key = 'company_updates.v1.${user.tenantId}.${user.id}.${jsonEncode([
        q.filter,
        q.search,
        q.category
      ])}';
  final prefs = await SharedPreferences.getInstance();
  try {
    final page = await ref.watch(companyUpdatesApiProvider).feed(q);
    // Cache only the default feed, never every search the user types.
    if (current && q == defaultUpdatesQuery) {
      await prefs.setString(key, jsonEncode(page.data));
    }
    return page;
  } on DioException catch (e) {
    if (e.response != null) {
      rethrow; // Access changes never fall back to private cached content.
    }
    final cached = q == defaultUpdatesQuery ? prefs.getString(key) : null;
    if (cached != null) {
      return UpdatesPage(Map<String, dynamic>.from(jsonDecode(cached) as Map),
          stale: true);
    }
    rethrow;
  }
});
final companyUpdatesUnreadProvider = FutureProvider<int>((ref) async {
  final user = ref.watch(authNotifierProvider).valueOrNull?.user;
  if (user == null) return 0;
  final result =
      await ref.watch(companyUpdatesApiProvider).get('/feed', {'limit': 1});
  return (result['unreadCount'] as num?)?.toInt() ?? 0;
});
String updateError(Object e) {
  if (e is DioException) {
    final data = e.response?.data;
    if (data is Map && data['message'] is String) {
      return data['message'] as String;
    }
    if (e.response == null) {
      return 'Connection unavailable. Your text is kept; reconnect and retry.';
    }
  }
  return 'Could not complete this action. Please retry.';
}
