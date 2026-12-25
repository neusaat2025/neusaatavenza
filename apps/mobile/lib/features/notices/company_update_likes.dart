import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'company_updates_api.dart';

Future<void> showCompanyUpdateLikes(
  BuildContext context, {
  required String postId,
  required String title,
  required int count,
}) =>
    showModalBottomSheet<void>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => FractionallySizedBox(
        heightFactor: .72,
        child: _CompanyUpdateLikes(
            postId: postId, title: title, initialCount: count),
      ),
    );

class _CompanyUpdateLikes extends ConsumerStatefulWidget {
  const _CompanyUpdateLikes(
      {required this.postId, required this.title, required this.initialCount});
  final String postId;
  final String title;
  final int initialCount;

  @override
  ConsumerState<_CompanyUpdateLikes> createState() =>
      _CompanyUpdateLikesState();
}

class _CompanyUpdateLikesState extends ConsumerState<_CompanyUpdateLikes> {
  final scroll = ScrollController();
  final rows = <UpdateJson>[];
  String? cursor, error;
  late int total;
  bool loading = true, paging = false;

  @override
  void initState() {
    super.initState();
    total = widget.initialCount;
    scroll.addListener(_nearEnd);
    _load(false);
  }

  @override
  void dispose() {
    scroll
      ..removeListener(_nearEnd)
      ..dispose();
    super.dispose();
  }

  void _nearEnd() {
    if (scroll.hasClients && scroll.position.extentAfter < 180) _load(true);
  }

  Future<void> _load(bool more) async {
    if (more && (paging || cursor == null)) return;
    if (more) setState(() => paging = true);
    try {
      final result = await ref.read(companyUpdatesApiProvider).get(
          '/${widget.postId}/likes',
          {'limit': 20, if (more) 'cursor': cursor});
      if (!mounted) return;
      setState(() {
        final incoming = (result['rows'] as List? ?? [])
            .map((row) => Map<String, dynamic>.from(row as Map));
        if (!more) rows.clear();
        final known = rows.map((row) => row['id']).toSet();
        rows.addAll(incoming.where((row) => known.add(row['id'])));
        cursor = result['nextCursor'] as String?;
        total = (result['total'] as num?)?.toInt() ?? rows.length;
        error = null;
      });
    } catch (e) {
      if (mounted) setState(() => error = _likeError(e));
    } finally {
      if (mounted) {
        setState(() {
          loading = false;
          paging = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Column(children: [
        ListTile(
          title: const Text('Liked by',
              style: TextStyle(fontWeight: FontWeight.bold)),
          subtitle: Text(
              '$total ${total == 1 ? 'person likes' : 'people like'} “${widget.title}”',
              maxLines: 2,
              overflow: TextOverflow.ellipsis),
          trailing: IconButton(
              tooltip: 'Close',
              onPressed: () => Navigator.pop(context),
              icon: const Icon(Icons.close)),
        ),
        const Divider(height: 1),
        Expanded(
          child: loading
              ? const Center(child: CircularProgressIndicator())
              : rows.isEmpty
                  ? Center(
                      child: error == null
                          ? const Text('No likes yet.')
                          : _Retry(error: error!, onRetry: () => _load(false)))
                  : ListView.separated(
                      controller: scroll,
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      itemCount: rows.length + 1,
                      separatorBuilder: (_, __) => const Divider(
                          height: 1, indent: 72, endIndent: 16),
                      itemBuilder: (context, index) {
                        if (index == rows.length) {
                          if (paging) {
                            return const Padding(
                                padding: EdgeInsets.all(20),
                                child: Center(
                                    child: CircularProgressIndicator(
                                        strokeWidth: 2)));
                          }
                          if (error != null) {
                            return _Retry(
                                error: error!, onRetry: () => _load(true));
                          }
                          return const SizedBox(height: 12);
                        }
                        final like = rows[index];
                        final name = like['name']?.toString().trim() ?? '';
                        final designation =
                            like['designation']?.toString().trim();
                        final role = like['role']
                                ?.toString()
                                .replaceAll('_', ' ') ??
                            '';
                        return ListTile(
                          leading: CircleAvatar(
                              child: Text(name.isEmpty
                                  ? '?'
                                  : name[0].toUpperCase())),
                          title: Text(name.isEmpty ? 'Employee' : name,
                              maxLines: 1, overflow: TextOverflow.ellipsis),
                          subtitle: Text(
                              designation?.isNotEmpty == true
                                  ? designation!
                                  : _titleCase(role),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis),
                        );
                      },
                    ),
        ),
      ]);
}

class _Retry extends StatelessWidget {
  const _Retry({required this.error, required this.onRetry});
  final String error;
  final VoidCallback onRetry;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.all(16),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(error, textAlign: TextAlign.center),
          TextButton(onPressed: onRetry, child: const Text('Retry')),
        ]),
      );
}

String _titleCase(String value) => value
    .split(' ')
    .where((part) => part.isNotEmpty)
    .map((part) => '${part[0].toUpperCase()}${part.substring(1)}')
    .join(' ');

String _likeError(Object error) {
  if (error is DioException) {
    final data = error.response?.data;
    if (data is Map && data['message'] != null) return data['message'].toString();
    if (error.response == null) return 'Connect to the internet and retry.';
  }
  return 'Could not load the people who liked this update.';
}
