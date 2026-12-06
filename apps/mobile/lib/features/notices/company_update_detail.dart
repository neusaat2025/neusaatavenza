import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../shared/sheet_insets.dart';
import 'package:dio/dio.dart';
import 'package:pdfx/pdfx.dart';
import 'package:uuid/uuid.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:video_player/video_player.dart';
import '../../core/api/dio_client.dart';
import 'company_updates_api.dart';
import 'company_update_likes.dart';
import 'notices_screen.dart';
import '../notifications/notifications_screen.dart';

class CompanyUpdateDetail extends ConsumerStatefulWidget {
  const CompanyUpdateDetail({super.key, required this.id, this.cached});
  final String id;
  final UpdateJson? cached;
  @override
  ConsumerState<CompanyUpdateDetail> createState() =>
      _CompanyUpdateDetailState();
}

class _CompanyUpdateDetailState extends ConsumerState<CompanyUpdateDetail> {
  UpdateJson? post;
  List<UpdateJson> comments = [];
  String? cursor, error;
  bool loading = true, busy = false, stale = false;
  final text = TextEditingController();
  String mutation = const Uuid().v4();
  @override
  void initState() {
    super.initState();
    post = widget.cached == null
        ? null
        : Map<String, dynamic>.from(widget.cached!);
    loading = widget.cached == null;
    _load();
  }

  @override
  void dispose() {
    text.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final api = ref.read(companyUpdatesApiProvider);
      final p = await api.get('/${widget.id}');
      if (!mounted) return;
      setState(() {
        post = p;
        stale = false;
      });
      if (p['isPublished'] == true) {
        await api.write('/${widget.id}/read', 'PATCH',
            {'revision': p['publicationRevision']});
        if (mounted) {
          setState(() => post = {...p, 'unread': false});
        }
        ref.invalidate(companyUpdatesUnreadProvider);
        ref.invalidate(notificationsProvider);
      }
      await _comments(false);
    } catch (e) {
      if (mounted) {
        setState(() {
          error = updateError(e);
          if (e is DioException &&
              e.response == null &&
              widget.cached != null) {
            post = widget.cached;
            stale = true;
          }
        });
      }
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _comments(bool more) async {
    final r = await ref.read(companyUpdatesApiProvider).get(
        '/${widget.id}/comments',
        {if (more && cursor != null) 'cursor': cursor});
    if (mounted) {
      setState(() {
        comments = [
          if (more) ...comments,
          ...(r['rows'] as List).map((c) => Map<String, dynamic>.from(c as Map))
        ];
        cursor = r['nextCursor'] as String?;
      });
    }
  }

  Future<void> _moreComments() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await _comments(true);
    } catch (e) {
      if (mounted) setState(() => error = updateError(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _close() async {
    if (text.text.trim().isNotEmpty) {
      final discard = await showDialog<bool>(
          context: context,
          builder: (c) => AlertDialog(
                  title: const Text('Discard unsent comment?'),
                  actions: [
                    TextButton(
                        onPressed: () => Navigator.pop(c, false),
                        child: const Text('Keep editing')),
                    TextButton(
                        onPressed: () => Navigator.pop(c, true),
                        child: const Text('Discard'))
                  ]));
      if (discard != true) return;
    }
    if (mounted) Navigator.pop(context, post);
  }

  Future<bool> _action(Future<void> Function() fn) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await fn();
      await _comments(false);
      final p = await ref.read(companyUpdatesApiProvider).get('/${widget.id}');
      if (mounted) {
        setState(() => post = {
              ...p,
              'unread': post?['unread'] ?? p['unread'],
            });
      }
      return true;
    } catch (e) {
      if (mounted) setState(() => error = updateError(e));
      return false;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _edit(UpdateJson c) async {
    final controller = TextEditingController(text: c['body'] as String);
    final body = await showDialog<String>(
        context: context,
        builder: (ctx) => AlertDialog(
                title: const Text('Edit comment'),
                content: TextField(
                    controller: controller, maxLength: 1000, maxLines: 4),
                actions: [
                  TextButton(
                      onPressed: () => Navigator.pop(ctx),
                      child: const Text('Cancel')),
                  TextButton(
                      onPressed: () => Navigator.pop(ctx, controller.text),
                      child: const Text('Save'))
                ]));
    controller.dispose();
    if (body?.trim().isNotEmpty == true) {
      await _action(() async {
        await ref.read(companyUpdatesApiProvider).write(
            '/${widget.id}/comments/${c['id']}', 'PATCH', {'body': body});
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = post;
    return PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, result) {
          if (!didPop) _close();
        },
        child: Padding(
            padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
            child: Column(children: [
              ListTile(
                  title: Text(p?['title']?.toString() ?? 'Company update',
                      style: const TextStyle(fontWeight: FontWeight.bold)),
                  trailing: IconButton(
                      onPressed: busy ? null : _close,
                      icon: const Icon(Icons.close),
                      tooltip: 'Close')),
              if (loading) const LinearProgressIndicator(),
              Expanded(
                  child: ListView(padding: const EdgeInsets.all(16), children: [
                if (p != null) ...[
                  Text(
                      '${p['authorName']} · ${updateDate(p['publishedAt'] ?? p['createdAt'])}',
                      style: Theme.of(context).textTheme.bodySmall),
                  if (stale)
                    const Text(
                        'Cached update · read state will sync when reopened online'),
                  const SizedBox(height: 16),
                  UpdateText(p['body'] as String),
                  for (final a in p['attachments'] as List? ?? [])
                    Padding(
                        padding: const EdgeInsets.symmetric(vertical: 8),
                        child: UpdateMedia(
                            file: Map<String, dynamic>.from(a as Map))),
                  if ((p['likeCount'] as num? ?? 0) > 0)
                    Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton.icon(
                            onPressed: () => showCompanyUpdateLikes(context,
                                postId: p['id'] as String,
                                title: p['title'] as String,
                                count: (p['likeCount'] as num).toInt()),
                            icon: const Icon(Icons.people_outline, size: 18),
                            label: Text(
                                '${p['likeCount']} ${(p['likeCount'] as num) == 1 ? 'person likes' : 'people like'} this update'))),
                  const Divider(),
                  Text('Comments (${p['commentCount'] ?? 0})',
                      style: Theme.of(context).textTheme.titleMedium),
                  for (final c in comments)
                    Card(
                        child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                      '${c['authorName']} · ${updateDate(c['createdAt'])}${c['createdAt'] != c['updatedAt'] ? ' · Edited' : ''}',
                                      style: Theme.of(context)
                                          .textTheme
                                          .bodySmall),
                                  const SizedBox(height: 6),
                                  UpdateText(c['body'] as String),
                                  Wrap(children: [
                                    if (c['canEdit'] == true)
                                      TextButton(
                                          onPressed:
                                              busy ? null : () => _edit(c),
                                          child: const Text('Edit')),
                                    if (c['canDelete'] == true)
                                      TextButton(
                                          onPressed: busy
                                              ? null
                                              : () => _action(() async {
                                                    await ref
                                                        .read(
                                                            companyUpdatesApiProvider)
                                                        .write(
                                                            '/${widget.id}/comments/${c['id']}',
                                                            'DELETE');
                                                  }),
                                          child: const Text('Remove'))
                                  ])
                                ]))),
                  if (cursor != null)
                    TextButton(
                        onPressed: busy ? null : _moreComments,
                        child: const Text('More comments')),
                ],
                if (error != null)
                  Column(children: [
                    Text(error!,
                        style: TextStyle(
                            color: Theme.of(context).colorScheme.error)),
                    TextButton(onPressed: _load, child: const Text('Retry'))
                  ]),
              ])),
              if (p?['capabilities']?['comment'] == true)
                SafeArea(
                    top: false,
                    child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Column(children: [
                          if (error != null)
                            Text(error!,
                                style: TextStyle(
                                    color:
                                        Theme.of(context).colorScheme.error)),
                          TextField(
                              controller: text,
                              maxLength: 1000,
                              minLines: 1,
                              maxLines: 4,
                              onChanged: (_) => setState(() {}),
                              decoration: const InputDecoration(
                                  hintText: 'Write a comment…',
                                  labelText: 'Comment')),
                          Align(
                              alignment: Alignment.centerRight,
                              child: FilledButton(
                                  onPressed: busy ||
                                          stale ||
                                          text.text.trim().isEmpty
                                      ? null
                                      : () async {
                                          final posted = await _action(() async {
                                            await ref
                                                .read(companyUpdatesApiProvider)
                                                .write('/${widget.id}/comments',
                                                    'POST', {
                                              'body': text.text,
                                              'mutationId': mutation
                                            });
                                            text.clear();
                                            mutation = const Uuid().v4();
                                          });
                                          if (posted && mounted) {
                                            Navigator.pop(context, post);
                                          }
                                        },
                                  child:
                                      Text(busy ? 'Posting…' : 'Post comment')))
                        ]))),
              if (p != null && p['capabilities']?['comment'] != true)
                const Padding(
                    padding: EdgeInsets.all(16),
                    child: Text('Comments are closed for this update.')),
            ])));
  }
}

class UpdateText extends StatelessWidget {
  const UpdateText(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) =>
      Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        SelectableText(text),
        for (final m in RegExp(r'https?://[^\s]+').allMatches(text))
          TextButton(
              onPressed: () => launchUrl(Uri.parse(m.group(0)!),
                  mode: LaunchMode.externalApplication),
              child: Text(m.group(0)!, overflow: TextOverflow.ellipsis))
      ]);
}

class UpdateMedia extends ConsumerStatefulWidget {
  const UpdateMedia({super.key, required this.file});
  final UpdateJson file;
  @override
  ConsumerState<UpdateMedia> createState() => _UpdateMediaState();
}

class _UpdateMediaState extends ConsumerState<UpdateMedia> {
  String? url, error;
  bool busy = false;
  VideoPlayerController? video;
  @override
  void initState() {
    super.initState();
    _ticket();
  }

  @override
  void dispose() {
    video?.dispose();
    super.dispose();
  }

  Future<void> _ticket() async {
    try {
      final u = await ref
          .read(companyUpdatesApiProvider)
          .media(widget.file['id'] as String);
      if (mounted) {
        setState(() {
          url = u;
          error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => error = updateError(e));
    }
  }

  Future<void> _open() async {
    setState(() => busy = true);
    try {
      final u = await ref
          .read(companyUpdatesApiProvider)
          .media(widget.file['id'] as String);
      if (!mounted) return;
      setState(() => url = u);
      if (widget.file['kind'] == 'image') {
        await showDialog<void>(
            context: context,
            builder: (c) => Dialog(
                    child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Align(
                      alignment: Alignment.centerRight,
                      child: IconButton(
                          onPressed: () => Navigator.pop(c),
                          icon: const Icon(Icons.close))),
                  Flexible(
                      child: InteractiveViewer(
                          child: Image.network(u, fit: BoxFit.contain)))
                ])));
      } else if (widget.file['kind'] == 'video') {
        await video?.dispose();
        final v = VideoPlayerController.networkUrl(Uri.parse(u));
        video = v;
        await v.initialize();
        if (mounted) {
          setState(() {});
          await v.play();
        }
      } else if (widget.file['contentType'] == 'application/pdf') {
        final bytes = await ref.read(apiClientProvider).get<List<int>>(u,
            options: Options(responseType: ResponseType.bytes));
        if (!mounted) return;
        final controller = PdfControllerPinch(
            document: PdfDocument.openData(Uint8List.fromList(bytes.data!)));
        await Navigator.of(context).push(MaterialPageRoute<void>(
            builder: (_) => Scaffold(
                appBar: AppBar(title: Text(widget.file['filename'] as String)),
                body: PdfViewPinch(controller: controller))));
        controller.dispose();
      } else {
        if (!await launchUrl(Uri.parse(u),
            mode: LaunchMode.externalApplication)) {
          throw StateError('Cannot open attachment');
        }
      }
    } catch (e) {
      if (mounted) setState(() => error = updateError(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (error != null) {
      return ListTile(
          title: Text(error!),
          trailing: TextButton(onPressed: _ticket, child: const Text('Retry')));
    }
    if (url == null) return const LinearProgressIndicator();
    if (video?.value.isInitialized == true) {
      return Column(children: [
        AspectRatio(
            aspectRatio: video!.value.aspectRatio, child: VideoPlayer(video!)),
        VideoProgressIndicator(video!, allowScrubbing: true),
        IconButton(
            onPressed: () {
              setState(() {
                video!.value.isPlaying ? video!.pause() : video!.play();
              });
            },
            icon: Icon(video!.value.isPlaying ? Icons.pause : Icons.play_arrow))
      ]);
    }
    if (widget.file['kind'] == 'image') {
      return InkWell(
          onTap: busy ? null : _open,
          child: ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 350),
              child: Image.network(url!,
                  fit: BoxFit.contain,
                  width: double.infinity,
                  errorBuilder: (_, __, ___) => TextButton(
                      onPressed: _ticket, child: const Text('Retry image')))));
    }
    return Card(
        child: ListTile(
            onTap: busy ? null : _open,
            leading: Icon(widget.file['kind'] == 'video'
                ? Icons.play_circle_outline
                : Icons.description_outlined),
            title: Text(widget.file['filename'] as String),
            subtitle: Text(busy
                ? 'Opening…'
                : widget.file['kind'] == 'video'
                    ? 'Tap to play'
                    : 'Open attachment')));
  }
}
