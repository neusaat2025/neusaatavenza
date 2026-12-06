import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:file_picker/file_picker.dart';
import 'package:intl/intl.dart';
import 'package:uuid/uuid.dart';
import '../../shared/sheet_insets.dart';
import 'company_updates_api.dart';
import 'company_update_detail.dart';
import 'notices_screen.dart';

class CompanyUpdateComposer extends ConsumerStatefulWidget {
  const CompanyUpdateComposer({super.key, this.existing});
  final UpdateJson? existing;
  @override
  ConsumerState<CompanyUpdateComposer> createState() =>
      _CompanyUpdateComposerState();
}

class _CompanyUpdateComposerState extends ConsumerState<CompanyUpdateComposer> {
  late final TextEditingController title, body;
  late String category, audience;
  String? expiry, error;
  late bool enabled, pinned;
  bool dirty = false, busy = false, preview = false;
  double? upload;
  late List<UpdateJson> files;
  UpdateJson? saved;
  final mutation = const Uuid().v4();
  @override
  void initState() {
    super.initState();
    saved = widget.existing;
    title = TextEditingController(text: saved?['title']?.toString() ?? '');
    body = TextEditingController(text: saved?['body']?.toString() ?? '');
    category = saved?['category']?.toString() ?? 'announcement';
    audience = saved?['audience']?.toString() ?? 'all';
    expiry = saved?['expiresOn']?.toString();
    enabled = saved?['commentsEnabled'] != false;
    pinned = saved?['pinned'] == true;
    files = (saved?['attachments'] as List? ?? [])
        .map((f) => Map<String, dynamic>.from(f as Map))
        .toList();
    title.addListener(_changed);
    body.addListener(_changed);
  }

  void _changed() {
    setState(() => dirty = true);
  }

  @override
  void dispose() {
    title.dispose();
    body.dispose();
    super.dispose();
  }

  Future<void> _close() async {
    if (busy || upload != null) return;
    if (dirty) {
      final ok = await showDialog<bool>(
          context: context,
          builder: (c) => AlertDialog(
                  title: const Text('Discard unsaved changes?'),
                  actions: [
                    TextButton(
                        onPressed: () => Navigator.pop(c, false),
                        child: const Text('Keep editing')),
                    TextButton(
                        onPressed: () => Navigator.pop(c, true),
                        child: const Text('Discard'))
                  ]));
      if (ok != true) return;
    }
    if (mounted) Navigator.pop(context, false);
  }

  Future<void> _save(bool publish, {bool archive = false}) async {
    if (title.text.trim().isEmpty || body.text.trim().isEmpty) {
      setState(() => error = 'Title and message are required.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final api = ref.read(companyUpdatesApiProvider);
      final data = <String, dynamic>{
        'title': title.text,
        'body': body.text,
        'category': category,
        'audience': audience,
        'expiresOn': expiry,
        'pinned': pinned,
        'commentsEnabled': enabled,
        'attachmentIds': files.map((f) => f['id']).toList(),
        if (archive) 'archived': true
      };
      final p = saved;
      final result = await api
          .write(p == null ? '' : '/${p['id']}', p == null ? 'POST' : 'PATCH', {
        ...data,
        if (p == null) 'isPublished': false,
        if (p != null) 'expectedVersion': p['version']
      });
      saved = result;
      if (publish) {
        await api.write('/${result['id']}/publish', 'POST',
            {'expectedVersion': result['version'], 'mutationId': mutation});
      }
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() => error = updateError(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _attach() async {
    try {
      final picked = await FilePicker.platform.pickFiles(
          type: FileType.custom,
          allowedExtensions: [
            'jpg',
            'jpeg',
            'png',
            'webp',
            'mp4',
            'pdf',
            'ppt',
            'pptx'
          ],
          allowMultiple: true);
      if (picked == null) return;
      if (files.length + picked.files.length > 5) {
        setState(() => error = 'Choose up to five attachments.');
        return;
      }
      setState(() {
        upload = 0;
        error = null;
      });
      for (final f in picked.files) {
        if (f.path == null) continue;
        final data = await ref
            .read(companyUpdatesApiProvider)
            .upload(f.path!, f.name, (sent, total) {
          if (mounted) setState(() => upload = total > 0 ? sent / total : 0);
        });
        if (mounted) {
          setState(() {
            files.add(data);
            dirty = true;
          });
        }
      }
    } catch (e) {
      if (mounted) setState(() => error = updateError(e));
    } finally {
      if (mounted) setState(() => upload = null);
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, result) {
        if (!didPop) _close();
      },
      child: Padding(
          // The root modal sees the real keyboard inset. `max`, inside the
          // shared helper, avoids adding the navigation bar a second time.
          padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
          child: Column(children: [
            ListTile(
                title: Text(saved == null
                    ? 'New company update'
                    : 'Edit company update'),
                trailing: IconButton(
                    onPressed: _close, icon: const Icon(Icons.close))),
            Expanded(
                child: ListView(padding: const EdgeInsets.all(16), children: [
              TextField(
                  controller: title,
                  maxLength: 160,
                  decoration: const InputDecoration(labelText: 'Title *')),
              TextField(
                  controller: body,
                  maxLength: 8000,
                  minLines: 5,
                  maxLines: 12,
                  decoration: const InputDecoration(labelText: 'Message *')),
              DropdownButtonFormField<String>(
                  initialValue: category,
                  decoration: const InputDecoration(labelText: 'Category'),
                  items: [
                    for (final c in [
                      'announcement',
                      'news',
                      'offer',
                      'circular'
                    ])
                      DropdownMenuItem(value: c, child: Text(updateLabel(c)))
                  ],
                  onChanged: (v) {
                    setState(() {
                      category = v!;
                      dirty = true;
                    });
                  }),
              DropdownButtonFormField<String>(
                  initialValue: audience,
                  decoration: const InputDecoration(labelText: 'Audience'),
                  items: const [
                    DropdownMenuItem(value: 'all', child: Text('Everyone')),
                    DropdownMenuItem(
                        value: 'managers', child: Text('Managers')),
                    DropdownMenuItem(value: 'mrs', child: Text('Field reps'))
                  ],
                  onChanged: (v) {
                    setState(() {
                      audience = v!;
                      dirty = true;
                    });
                  }),
              ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(expiry == null
                      ? 'No expiry'
                      : 'Valid through $expiry (IST)'),
                  trailing: expiry != null
                      ? IconButton(
                          onPressed: () => setState(() {
                                expiry = null;
                                dirty = true;
                              }),
                          icon: const Icon(Icons.clear))
                      : const Icon(Icons.calendar_today),
                  onTap: () async {
                    final now = DateTime.now()
                        .toUtc()
                        .add(const Duration(hours: 5, minutes: 30));
                    final chosen = await showDatePicker(
                        context: context,
                        initialDate: DateTime.tryParse(expiry ?? '') ?? now,
                        firstDate: DateTime(2020),
                        lastDate: DateTime(2100));
                    if (chosen != null) {
                      setState(() {
                        expiry = DateFormat('yyyy-MM-dd').format(chosen);
                        dirty = true;
                      });
                    }
                  }),
              SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Allow comments'),
                  value: enabled,
                  onChanged: (v) => setState(() {
                        enabled = v;
                        dirty = true;
                      })),
              SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Pin update'),
                  value: pinned,
                  onChanged: (v) => setState(() {
                        pinned = v;
                        dirty = true;
                      })),
              const Text(
                  'Up to five files: images 10 MB, one video 100 MB, PDF or PowerPoint 25 MB.'),
              TextButton.icon(
                  onPressed: busy || upload != null ? null : _attach,
                  icon: const Icon(Icons.attach_file),
                  label: const Text('Add attachments')),
              if (upload != null) LinearProgressIndicator(value: upload),
              for (final f in files)
                ListTile(
                    title: Text(f['filename'] as String),
                    trailing: IconButton(
                        onPressed: busy
                            ? null
                            : () => setState(() {
                                  files.remove(f);
                                  dirty = true;
                                }),
                        icon: const Icon(Icons.close))),
              TextButton(
                  onPressed: () => setState(() => preview = !preview),
                  child: Text(preview ? 'Hide preview' : 'Preview')),
              if (preview)
                Card(
                    child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(title.text,
                                  style:
                                      Theme.of(context).textTheme.titleLarge),
                              UpdateText(body.text),
                              for (final f in files) UpdateMedia(file: f)
                            ]))),
            ])),
            SafeArea(
                top: false,
                child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(children: [
                      if (error != null)
                        Text(error!,
                            style: TextStyle(
                                color: Theme.of(context).colorScheme.error)),
                      Wrap(alignment: WrapAlignment.end, spacing: 8, children: [
                        if (saved?['isPublished'] == true)
                          TextButton(
                              onPressed: busy || upload != null
                                  ? null
                                  : () => _save(false, archive: true),
                              child: const Text('Archive')),
                        OutlinedButton(
                            onPressed: busy || upload != null
                                ? null
                                : () => _save(false),
                            child: Text(saved?['isPublished'] == true
                                ? 'Save correction'
                                : 'Save draft')),
                        FilledButton(
                            onPressed: busy || upload != null
                                ? null
                                : () => _save(true),
                            child: Text(busy
                                ? 'Saving…'
                                : saved?['isPublished'] == true
                                    ? 'Publish update & notify everyone'
                                    : 'Publish & notify'))
                      ])
                    ]))),
          ])));
}
