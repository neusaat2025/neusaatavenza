import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/api/dio_client.dart';

Future<Map<String, dynamic>?> pickOrderParty(BuildContext context, String kind,
        {bool primary = false, String? territoryId}) =>
    showModalBottomSheet<Map<String, dynamic>>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (_) =>
            _Picker(kind: kind, primary: primary, territoryId: territoryId));

class _Picker extends ConsumerStatefulWidget {
  const _Picker({required this.kind, required this.primary, this.territoryId});
  final String kind;
  final bool primary;
  final String? territoryId;
  @override
  ConsumerState<_Picker> createState() => _PickerState();
}

class _PickerState extends ConsumerState<_Picker> {
  final _search = TextEditingController();
  List<Map<String, dynamic>> _items = [];
  int _page = 1, _generation = 0;
  bool _busy = false, _more = false;
  String _error = '';
  @override
  void initState() {
    super.initState();
    _load(true);
  }

  @override
  void dispose() {
    _generation++;
    _search.dispose();
    super.dispose();
  }

  Future<void> _load(bool reset) async {
    final generation = ++_generation;
    if (reset) _page = 1;
    setState(() {
      _busy = true;
      _error = '';
    });
    try {
      final r = await ref.read(apiClientProvider).get<Map<String, dynamic>>(
          widget.primary ? '/orders/options' : '/secondary-orders/options',
          queryParameters: {
            'kind': widget.kind,
            'q': _search.text,
            'page': _page,
            if (widget.territoryId != null) 'territoryId': widget.territoryId
          });
      if (!mounted || generation != _generation) return;
      final rows = (r.data?['items'] as List? ?? [])
          .map((r) => Map<String, dynamic>.from(r as Map))
          .toList();
      setState(() {
        _items = reset ? rows : [..._items, ...rows];
        _more = r.data?['hasMore'] == true;
      });
    } catch (_) {
      if (mounted && generation == _generation) {
        setState(
            () => _error = 'Could not load options. Check your connection.');
      }
    } finally {
      if (mounted && generation == _generation) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => SizedBox(
      height: MediaQuery.sizeOf(context).height * .75,
      child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(children: [
            Text('Select ${widget.kind}',
                style: Theme.of(context).textTheme.titleLarge),
            TextField(
                controller: _search,
                decoration: const InputDecoration(
                    labelText: 'Search by name',
                    suffixIcon: Icon(Icons.search)),
                onSubmitted: (_) => _load(true)),
            TextButton(
                onPressed: () => _load(true), child: const Text('Search')),
            if (_busy) const LinearProgressIndicator(),
            if (_error.isNotEmpty) Text(_error),
            Expanded(
                child: ListView(children: [
              if (!_busy && _items.isEmpty)
                const ListTile(
                    title: Text(
                        'No eligible records in your assigned Headquarters.')),
              ..._items.map((r) => ListTile(
                  title: Text('${r['name']}'),
                  subtitle: Text('${r['city'] ?? ''}'),
                  onTap: () => Navigator.pop(context, r))),
              if (_more)
                TextButton(
                    onPressed: _busy
                        ? null
                        : () {
                            _page++;
                            _load(false);
                          },
                    child: const Text('Load more')),
            ])),
          ])));
}
