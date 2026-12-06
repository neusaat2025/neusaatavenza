import 'dart:async';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/theme/tokens.dart';

/// Search input with debounce and optional recent-search recall.
///
/// Screens previously wired `TextField.onChanged` straight into `setState`,
/// so every keystroke re-filtered (and on server-backed lists, re-queried).
/// This debounces before reporting, which matters on a field-sales app running
/// on mid-range Android hardware over patchy connections.
///
/// Pass [recentKey] to persist recent terms; omit it for purely local filters.
class PrSearchField extends StatefulWidget {
  const PrSearchField({
    required this.onChanged,
    this.hintText = 'Search…',
    this.initialValue,
    this.debounce = const Duration(milliseconds: 300),
    this.recentKey,
    this.maxRecent = 5,
    this.autofocus = false,
    super.key,
  });

  /// Called with the debounced query.
  final ValueChanged<String> onChanged;

  final String hintText;
  final String? initialValue;
  final Duration debounce;

  /// SharedPreferences key for recent searches. Null disables the feature.
  final String? recentKey;

  final int maxRecent;
  final bool autofocus;

  @override
  State<PrSearchField> createState() => _PrSearchFieldState();
}

class _PrSearchFieldState extends State<PrSearchField> {
  late final TextEditingController _controller =
      TextEditingController(text: widget.initialValue);
  final FocusNode _focus = FocusNode();
  Timer? _debounce;
  List<String> _recent = const [];
  bool _showRecent = false;

  @override
  void initState() {
    super.initState();
    _focus.addListener(_onFocusChange);
    if (widget.recentKey != null) _loadRecent();
  }

  @override
  void dispose() {
    // Cancel before disposing the controller — a pending callback would
    // otherwise fire against a torn-down State.
    _debounce?.cancel();
    _focus.removeListener(_onFocusChange);
    _focus.dispose();
    _controller.dispose();
    super.dispose();
  }

  void _onFocusChange() {
    if (!mounted) return;
    setState(() => _showRecent = _focus.hasFocus && _controller.text.isEmpty && _recent.isNotEmpty);
  }

  Future<void> _loadRecent() async {
    final prefs = await SharedPreferences.getInstance();
    if (!mounted) return;
    setState(() => _recent = prefs.getStringList('recent_search_${widget.recentKey}') ?? const []);
  }

  Future<void> _remember(String term) async {
    final key = widget.recentKey;
    if (key == null || term.trim().isEmpty) return;
    final next = <String>[term.trim(), ..._recent.where((r) => r != term.trim())]
        .take(widget.maxRecent)
        .toList();
    if (!mounted) return;
    setState(() => _recent = next);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setStringList('recent_search_$key', next);
  }

  void _onChanged(String value) {
    _debounce?.cancel();
    if (mounted && _showRecent != (value.isEmpty && _focus.hasFocus && _recent.isNotEmpty)) {
      setState(() => _showRecent = value.isEmpty && _focus.hasFocus && _recent.isNotEmpty);
    }
    _debounce = Timer(widget.debounce, () {
      widget.onChanged(value);
      // Only remember terms the user actually settled on.
      if (value.trim().length >= 2) _remember(value);
    });
  }

  void _apply(String term) {
    _debounce?.cancel();
    _controller.text = term;
    _controller.selection = TextSelection.collapsed(offset: term.length);
    setState(() => _showRecent = false);
    _focus.unfocus();
    widget.onChanged(term);
  }

  void _clear() {
    _debounce?.cancel();
    _controller.clear();
    widget.onChanged('');
    setState(() => _showRecent = _focus.hasFocus && _recent.isNotEmpty);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _controller,
          focusNode: _focus,
          autofocus: widget.autofocus,
          textInputAction: TextInputAction.search,
          onChanged: _onChanged,
          onSubmitted: (v) {
            _debounce?.cancel();
            widget.onChanged(v);
            _remember(v);
            setState(() => _showRecent = false);
          },
          decoration: InputDecoration(
            hintText: widget.hintText,
            prefixIcon: const Icon(Icons.search_rounded),
            suffixIcon: ValueListenableBuilder<TextEditingValue>(
              valueListenable: _controller,
              builder: (context, value, _) => value.text.isEmpty
                  ? const SizedBox.shrink()
                  : IconButton(
                      tooltip: 'Clear search',
                      icon: const Icon(Icons.close_rounded, size: 20),
                      onPressed: _clear,
                    ),
            ),
          ),
        ),
        if (_showRecent) ...[
          const SizedBox(height: AppSpacing.sm),
          Wrap(
            spacing: AppSpacing.sm,
            runSpacing: AppSpacing.xs,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: AppSpacing.sm),
                child: Text(
                  'RECENT',
                  style: AppTextStyles.overline.copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
              ),
              for (final term in _recent)
                ActionChip(
                  label: Text(term),
                  avatar: const Icon(Icons.history_rounded, size: 16),
                  onPressed: () => _apply(term),
                ),
            ],
          ),
        ],
      ],
    );
  }
}
