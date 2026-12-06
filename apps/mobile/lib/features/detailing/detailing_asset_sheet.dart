import 'package:dio/dio.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/detailing_api.dart';
import '../../core/api/products_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Edit an existing asset's title and product.
///
/// These are the two fields `PATCH /detailing/assets/:id` accepts. Creating an
/// asset needs a file chooser for arbitrary documents, which this app has no
/// dependency for — that stays on the web console, alongside the other
/// desk-bound bulk workflows.
class DetailingAssetSheet extends ConsumerStatefulWidget {
  const DetailingAssetSheet({this.existing, super.key});

  /// Null means "create". Mobile did not offer it because choosing a PDF or a
  /// deck needs a document picker, which the app had no dependency for.
  final DetailingAsset? existing;

  @override
  ConsumerState<DetailingAssetSheet> createState() => _DetailingAssetSheetState();
}

class _DetailingAssetSheetState extends ConsumerState<DetailingAssetSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_productId, _file]);


  late final TextEditingController _title =
      TextEditingController(text: widget.existing?.title ?? '');
  late String? _productId = widget.existing?.productId;
  String _search = '';

  bool _saving = false;
  String? _error;

  /// The chosen file, for the create case.
  PlatformFile? _file;

  bool get _isCreate => widget.existing == null;

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  bool get _dirty =>
      _title.text.trim() != (widget.existing?.title ?? '').trim() ||
      _productId != widget.existing?.productId ||
      _file != null;

  /// Enough to create: a file, a title and a product. The API requires all
  /// three, so the button stays disabled rather than producing a 400.
  bool get _canCreate =>
      _file != null && _title.text.trim().isNotEmpty && (_productId ?? '').isNotEmpty;

  /// The asset type the API expects, from the file's extension.
  DetailingAssetType _typeFor(String name) {
    final ext = name.toLowerCase().split('.').last;
    if (ext == 'pdf') return DetailingAssetType.pdf;
    if (['png', 'jpg', 'jpeg', 'webp', 'gif'].contains(ext)) return DetailingAssetType.image;
    if (['mp4', 'mov', 'webm', 'm4v'].contains(ext)) return DetailingAssetType.video;
    return DetailingAssetType.deck;
  }

  Future<void> _pickFile() async {
    final picked = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      // The same set the web console accepts, so an asset uploaded from a phone
      // is not a different kind of thing from one uploaded at a desk.
      allowedExtensions: const [
        'pdf', 'png', 'jpg', 'jpeg', 'webp',
        'mp4', 'mov', 'webm', 'ppt', 'pptx',
      ],
      withData: true,
    );
    if (picked == null || picked.files.isEmpty) return;
    final file = picked.files.first;
    if (file.bytes == null) {
      if (mounted) setState(() => _error = 'That file could not be read.');
      return;
    }
    setState(() {
      _file = file;
      _error = null;
      // A sensible default the user can edit, rather than an empty field.
      if (_title.text.trim().isEmpty) {
        _title.text = file.name.replaceAll(RegExp(r'\.[^.]+$'), '');
      }
    });
  }

  Future<void> _create() async {
    final file = _file;
    if (file?.bytes == null) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final key = await ref.read(detailingApiProvider).uploadFile(
            bytes: file!.bytes!,
            filename: file.name,
          );
      if (key.isEmpty) throw Exception('Upload did not return a file key.');
      await ref.read(detailingApiProvider).createAsset(
            title: _title.text.trim(),
            type: _typeFor(file.name),
            s3Key: key,
            productId: _productId!,
          );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) {
        setState(() => _error = ApiFailure.from(e).userMessage);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _save() async {
    final asset = widget.existing;
    if (asset == null) return;
    final title = _title.text.trim();
    if (title.isEmpty) {
      setState(() => _error = 'Give the asset a title.');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ref.read(detailingApiProvider).updateAsset(
            asset.id,
            title: title == asset.title ? null : title,
            productId: _productId == asset.productId ? null : _productId,
          );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      final message = e is DioException && e.response?.data is Map
          ? (e.response!.data as Map)['message']?.toString()
          : null;
      if (mounted) setState(() => _error = message ?? 'Could not save the changes.');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final asset = widget.existing;


    final all = ref.watch(managedProductsProvider).valueOrNull ?? const [];
    final products = _search.isEmpty
        ? all
        : all
            .where((p) => p.name.toLowerCase().contains(_search.toLowerCase()))
            .toList();

    return UnsavedChangesGuard(
        controllers: [_title],
        alsoDirty: () => _extras.isDirty,
        child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(_isCreate ? 'Add asset' : 'Edit asset',
                  style: AppTextStyles.headingLg),
              if (_isCreate) ...[
                const SizedBox(height: AppSpacing.md),
                // The file first: title and product mean nothing without it,
                // and picking one fills the title in.
                OutlinedButton.icon(
                  onPressed: _saving ? null : _pickFile,
                  icon: const Icon(Icons.attach_file, size: 18),
                  label: Text(_file?.name ?? 'Choose a file'),
                ),
                if (_file != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text(
                      '${_typeFor(_file!.name).label} · ${(_file!.size / 1024 / 1024).toStringAsFixed(1)} MB',
                      style: AppTextStyles.labelSm
                          .copyWith(color: scheme.onSurfaceVariant),
                    ),
                  ),
              ],
              if (asset != null) ...[
                const SizedBox(height: 2),
                // Type and version belong to a stored asset; on create the file
                // row above already says what was chosen.
                Text('${asset.type.toUpperCase()} · v${asset.version}',
                    style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
              ],
              const SizedBox(height: AppSpacing.lg),
              TextField(
                controller: _title,
                enabled: !_saving,
                decoration: const InputDecoration(labelText: 'Title'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.md),
              Text('PRODUCT',
                  style: AppTextStyles.labelSm.copyWith(
                    fontWeight: FontWeight.w800,
                    letterSpacing: 1,
                    color: scheme.onSurfaceVariant,
                  )),
              const SizedBox(height: 6),
              TextField(
                decoration: const InputDecoration(
                  hintText: 'Search products…',
                  prefixIcon: Icon(Icons.search),
                  isDense: true,
                ),
                onChanged: (v) => setState(() => _search = v),
              ),
              const SizedBox(height: 6),
              Flexible(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxHeight: 240),
                  child: products.isEmpty
                      ? Padding(
                          padding: const EdgeInsets.all(AppSpacing.md),
                          child: Text('No products match',
                              style: AppTextStyles.bodySm
                                  .copyWith(color: scheme.onSurfaceVariant)),
                        )
                      : ListView.builder(
                          shrinkWrap: true,
                          itemCount: products.length,
                          itemBuilder: (context, i) {
                            final p = products[i];
                            final selected = _productId == p.id;
                            return ListTile(
                              dense: true,
                              selected: selected,
                              title: Text(p.name, style: AppTextStyles.bodySm),
                              trailing: selected
                                  ? const Icon(Icons.check_circle,
                                      size: 18, color: AppColors.brand500)
                                  : null,
                              onTap: _saving
                                  ? null
                                  : () => setState(() => _productId = p.id),
                            );
                          },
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
                    child: PrButton(_isCreate ? 'Upload' : 'Save changes',
                        loading: _saving,
                        // Create needs a file, a title and a product — all three
                        // are required by the API, so the button stays disabled
                        // rather than producing a 400.
                        onPressed: _isCreate
                            ? (_canCreate ? _create : null)
                            : (_dirty ? _save : null)),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      );
  }
}
