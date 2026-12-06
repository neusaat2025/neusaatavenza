import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/announcements_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Post or edit a notice. Mirrors web's ComposerModal field for field: title,
/// message, audience, pin, publish — the whole of what `Body` accepts.
class NoticeComposerSheet extends ConsumerStatefulWidget {
  const NoticeComposerSheet({this.existing, super.key});

  final Notice? existing;

  @override
  ConsumerState<NoticeComposerSheet> createState() => _NoticeComposerSheetState();
}

class _NoticeComposerSheetState extends ConsumerState<NoticeComposerSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_audience, _pinned, _published]);


  late final _title = TextEditingController(text: widget.existing?.title ?? '');
  late final _body = TextEditingController(text: widget.existing?.body ?? '');
  late NoticeAudience _audience = widget.existing?.audience ?? NoticeAudience.all;
  late bool _pinned = widget.existing?.pinned ?? false;
  late bool _published = widget.existing?.isPublished ?? true;

  bool _saving = false;
  String? _error;

  bool get _isEdit => widget.existing != null;

  bool get _canSave =>
      _title.text.trim().isNotEmpty && _body.text.trim().isNotEmpty;

  @override
  void dispose() {
    _title.dispose();
    _body.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final title = _title.text.trim();
    final body = _body.text.trim();
    if (title.isEmpty || body.isEmpty) {
      setState(() => _error = 'Please add a title and a message.');
      return;
    }

    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final api = ref.read(announcementsApiProvider);
      if (_isEdit) {
        await api.update(
          widget.existing!.id,
          title: title,
          body: body,
          audience: _audience,
          pinned: _pinned,
          isPublished: _published,
        );
      } else {
        await api.create(
          title: title,
          body: body,
          audience: _audience,
          pinned: _pinned,
          isPublished: _published,
        );
      }
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => _error = _reason(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  String _reason(Object error) {
    if (error is DioException) {
      if (error.response?.statusCode == 403) {
        return 'Only a manager or admin can post notices.';
      }
      final data = error.response?.data;
      final detail = data is Map ? data['detail'] : null;
      if (detail is String && detail.isNotEmpty) return detail;
    }
    return _isEdit ? 'Could not update the notice.' : 'Could not post the notice.';
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return UnsavedChangesGuard(
        controllers: [_title, _body],
        alsoDirty: () => _extras.isDirty,
        child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(_isEdit ? 'Edit notice' : 'Post a notice',
                  style: AppTextStyles.headingLg),
              const SizedBox(height: 2),
              Text('Share an update with your team. Plain text only.',
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
              const SizedBox(height: AppSpacing.lg),
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      TextField(
                        controller: _title,
                        autofocus: !_isEdit,
                        maxLength: AnnouncementsApi.maxTitleLength,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                          labelText: 'Title *',
                          hintText: 'e.g. Monthly cycle meeting on Friday',
                        ),
                        onChanged: (_) => setState(() => _error = null),
                      ),
                      const SizedBox(height: AppSpacing.sm),
                      TextField(
                        controller: _body,
                        maxLines: 6,
                        minLines: 4,
                        maxLength: AnnouncementsApi.maxBodyLength,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                          labelText: 'Message *',
                          hintText: 'Write the details of your notice here…',
                          alignLabelWithHint: true,
                        ),
                        onChanged: (_) => setState(() => _error = null),
                      ),
                      const SizedBox(height: AppSpacing.sm),
                      _label('Who can see this?', scheme),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          for (final a in NoticeAudience.values)
                            ChoiceChip(
                              label: Text(a.pickerLabel),
                              selected: _audience == a,
                              showCheckmark: false,
                              selectedColor: AppColors.brand500,
                              labelStyle: AppTextStyles.labelSm.copyWith(
                                fontWeight: FontWeight.w600,
                                color: _audience == a ? Colors.white : null,
                              ),
                              onSelected: (_) => setState(() => _audience = a),
                            ),
                        ],
                      ),
                      const SizedBox(height: AppSpacing.sm),
                      SwitchListTile.adaptive(
                        contentPadding: EdgeInsets.zero,
                        value: _pinned,
                        onChanged: _saving ? null : (v) => setState(() => _pinned = v),
                        title: const Text('Pin to top', style: AppTextStyles.labelMd),
                        subtitle: const Text('Keeps this notice above the rest'),
                      ),
                      SwitchListTile.adaptive(
                        contentPadding: EdgeInsets.zero,
                        value: _published,
                        onChanged: _saving ? null : (v) => setState(() => _published = v),
                        title: const Text('Publish now', style: AppTextStyles.labelMd),
                        subtitle: Text(_published
                            ? 'Visible to the chosen audience'
                            : 'Saved as a draft — only managers can see it'),
                      ),
                    ],
                  ),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.sm),
                Text(_error!,
                    style: AppTextStyles.labelSm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              Row(
                children: [
                  Expanded(
                    child: PrButton('Cancel',
                        variant: PrButtonVariant.ghost,
                        onPressed: _saving ? null : () => Navigator.maybePop(context)),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    flex: 2,
                    child: PrButton(
                      _isEdit ? 'Save changes' : 'Post notice',
                      loading: _saving,
                      onPressed: _canSave && !_saving ? _save : null,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      );
  }

  Widget _label(String text, ColorScheme scheme) => Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: Text(text.toUpperCase(),
            style: AppTextStyles.labelSm.copyWith(
              fontWeight: FontWeight.w800,
              letterSpacing: 1,
              color: scheme.onSurfaceVariant,
            )),
      );
}
