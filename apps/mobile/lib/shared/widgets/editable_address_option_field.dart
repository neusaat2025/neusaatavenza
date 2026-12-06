import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';

/// Searchable tenant suggestions with a normal editable text field. Choosing a
/// suggestion is optional: custom district/state values remain valid.
class EditableAddressOptionField extends ConsumerStatefulWidget {
  const EditableAddressOptionField({
    required this.controller,
    required this.field,
    required this.label,
    this.stateController,
    this.onChanged,
    super.key,
  });

  final TextEditingController controller;
  final String field;
  final String label;
  final TextEditingController? stateController;
  final ValueChanged<String>? onChanged;

  @override
  ConsumerState<EditableAddressOptionField> createState() => _EditableAddressOptionFieldState();
}

class _EditableAddressOptionFieldState extends ConsumerState<EditableAddressOptionField> {
  final _focus = FocusNode();
  List<String> _options = const [];

  @override
  void initState() {
    super.initState();
    widget.stateController?.addListener(_load);
    Future<void>.microtask(_load);
  }

  @override
  void didUpdateWidget(covariant EditableAddressOptionField oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.stateController != widget.stateController) {
      oldWidget.stateController?.removeListener(_load);
      widget.stateController?.addListener(_load);
      _load();
    }
  }

  Future<void> _load() async {
    try {
      final response = await ref.read(apiClientProvider).get<dynamic>('/client-address-options', queryParameters: {
        'field': widget.field,
        if ((widget.stateController?.text.trim() ?? '').isNotEmpty) 'state': widget.stateController!.text.trim(),
        'limit': 100,
      });
      final data = response.data;
      if (!mounted || data is! Map) return;
      setState(() => _options = (data['items'] as List? ?? const []).map((item) => item.toString()).toList());
    } catch (_) {
      // Suggestions are convenience only; typing must continue to work offline.
    }
  }

  @override
  void dispose() {
    widget.stateController?.removeListener(_load);
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => RawAutocomplete<String>(
        textEditingController: widget.controller,
        focusNode: _focus,
        displayStringForOption: (option) => option,
        optionsBuilder: (value) {
          final query = value.text.trim().toLowerCase();
          return _options.where((option) => query.isEmpty || option.toLowerCase().contains(query));
        },
        onSelected: (value) => widget.onChanged?.call(value),
        fieldViewBuilder: (context, controller, focusNode, onSubmitted) => TextField(
          controller: controller,
          focusNode: focusNode,
          textCapitalization: TextCapitalization.words,
          decoration: InputDecoration(labelText: widget.label, suffixIcon: const Icon(Icons.search)),
          onChanged: widget.onChanged,
          onSubmitted: (_) => onSubmitted(),
        ),
        optionsViewBuilder: (context, onSelected, options) => Align(
          alignment: Alignment.topLeft,
          child: Material(
            elevation: 6,
            borderRadius: BorderRadius.circular(12),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 240, maxWidth: 320),
              child: ListView(shrinkWrap: true, padding: EdgeInsets.zero,
                children: options.map((option) => ListTile(title: Text(option), onTap: () => onSelected(option))).toList()),
            ),
          ),
        ),
      );
}
