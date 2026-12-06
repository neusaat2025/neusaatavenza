import 'package:flutter/material.dart';

import '../../core/api/elearning_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Write or amend one assessment question.
///
/// Mobile could neither add nor edit questions — a course created on the phone
/// could not be published from the phone, because publishing needs at least one
/// question and there was no way to write one. Editing did not exist on either
/// platform: fixing a typo meant deleting the question and retyping it, which
/// also lost its place in the paper.
///
/// Returns the values to save, or null when dismissed.
typedef QuestionDraft = ({String text, List<String> options, int correctIndex});

class QuestionEditorSheet extends StatefulWidget {
  const QuestionEditorSheet({this.initial, this.existingAttempts = 0, super.key});

  /// The question being amended. Null writes a new one.
  final LearningQuestion? initial;

  /// How many people have already sat this assessment. Editing does not rescore
  /// them, so an author is told before they change the wording.
  final int existingAttempts;

  @override
  State<QuestionEditorSheet> createState() => _QuestionEditorSheetState();
}

class _QuestionEditorSheetState extends State<QuestionEditorSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_correctIndex, _options.length]);


  late final TextEditingController _text;
  late final List<TextEditingController> _options;
  int _correctIndex = 0;
  String? _error;

  bool get _isEdit => widget.initial != null;

  @override
  void initState() {
    super.initState();
    final initial = widget.initial;
    _text = TextEditingController(text: initial?.text ?? '');
    // Four blanks is the shape the web form offers; the API accepts two to six
    // and drops the empty ones on save.
    final existing = initial?.options ?? const <String>[];
    _options = List.generate(
      existing.length < 4 ? 4 : existing.length,
      (i) => TextEditingController(text: i < existing.length ? existing[i] : ''),
    );
    _correctIndex = initial?.correctIndex ?? 0;
  }

  @override
  void dispose() {
    _text.dispose();
    for (final c in _options) {
      c.dispose();
    }
    super.dispose();
  }

  /// The options actually filled in, and where the marked answer lands in them.
  ///
  /// Blank options are dropped, so the marked answer has to be re-located
  /// rather than carried by index — otherwise marking option 3 and leaving
  /// option 2 blank would submit an index pointing at the wrong answer.
  ({List<String> options, int correctIndex})? _collect() {
    final filled = <String>[];
    var correct = -1;
    for (var i = 0; i < _options.length; i++) {
      final value = _options[i].text.trim();
      if (value.isEmpty) continue;
      if (i == _correctIndex) correct = filled.length;
      filled.add(value);
    }
    if (filled.length < ELearningApi.minOptions) return null;
    if (correct < 0) return null;
    return (options: filled, correctIndex: correct);
  }

  void _submit() {
    final text = _text.text.trim();
    if (text.isEmpty) {
      setState(() => _error = 'Write the question.');
      return;
    }
    final collected = _collect();
    if (collected == null) {
      setState(() => _error =
          'Give at least ${ELearningApi.minOptions} options and mark the correct one.');
      return;
    }
    Navigator.of(context).pop((
      text: text,
      options: collected.options,
      correctIndex: collected.correctIndex,
    ));
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return UnsavedChangesGuard(
        controllers: [_text, ..._options],
        alsoDirty: () => _extras.isDirty,
        child: SafeArea(
        child: Padding(
          // `sheetBottomInset`, not `viewInsets.bottom`: the save button would
          // otherwise sit behind the navigation bar whenever the keyboard is shut.
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(_isEdit ? 'Edit question' : 'New question',
                  style: AppTextStyles.headingLg),
              const SizedBox(height: 2),
              Text('Mark the correct answer with the radio beside it.',
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
  
              if (_isEdit && widget.existingAttempts > 0) ...[
                const SizedBox(height: AppSpacing.sm),
                // Said before they save, not after: a stored attempt is a record
                // of what happened, so editing does not move anybody's result.
                Text(
                  '${widget.existingAttempts} '
                  '${widget.existingAttempts == 1 ? "person has" : "people have"} '
                  'already sat this assessment. Their results are not recalculated.',
                  style: AppTextStyles.labelSm.copyWith(color: AppColors.warning),
                ),
              ],
  
              const SizedBox(height: AppSpacing.lg),
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      TextField(
                        controller: _text,
                        autofocus: !_isEdit,
                        textCapitalization: TextCapitalization.sentences,
                        maxLines: null,
                        decoration: const InputDecoration(
                          labelText: 'Question *',
                          hintText: 'What does RCPA stand for?',
                        ),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      // `RadioGroup` owns the selection; `Radio.groupValue` and
                      // its `onChanged` were deprecated after Flutter 3.32.
                      RadioGroup<int>(
                        groupValue: _correctIndex,
                        onChanged: (v) => setState(() => _correctIndex = v ?? 0),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            for (var i = 0; i < _options.length; i++)
                              Padding(
                                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                                child: Row(
                                  children: [
                                    Radio<int>(value: i),
                                    Expanded(
                                      child: TextField(
                                        controller: _options[i],
                                        decoration: InputDecoration(
                                          labelText: 'Option ${i + 1}',
                                          isDense: true,
                                        ),
                                        onChanged: (_) => setState(() {}),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                          ],
                        ),
                      ),
                      if (_options.length < ELearningApi.maxOptions)
                        Align(
                          alignment: Alignment.centerLeft,
                          child: TextButton.icon(
                            onPressed: () => setState(
                                () => _options.add(TextEditingController())),
                            icon: const Icon(Icons.add, size: 16),
                            label: const Text('Add option'),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.sm),
                Text(_error!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              Row(
                children: [
                  Expanded(
                    child: PrButton('Cancel',
                        variant: PrButtonVariant.ghost,
                        onPressed: () => Navigator.maybePop(context)),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    flex: 2,
                    child: PrButton(_isEdit ? 'Save question' : 'Add question',
                        onPressed: _submit),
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
