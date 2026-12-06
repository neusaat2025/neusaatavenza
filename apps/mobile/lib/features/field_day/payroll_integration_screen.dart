import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/api/dio_client.dart';
import '../../core/rbac/permissions.dart';
import '../auth/auth_notifier.dart';

/// Read-only technical reconciliation. Server authorization remains authoritative.
class PayrollIntegrationScreen extends ConsumerStatefulWidget {
  const PayrollIntegrationScreen({super.key});
  @override
  ConsumerState<PayrollIntegrationScreen> createState() =>
      _PayrollIntegrationState();
}

class _PayrollIntegrationState extends ConsumerState<PayrollIntegrationScreen> {
  List<Map<String, dynamic>> _rows = [];
  String _view = 'incidents';
  String? _error;
  String? _owner;
  int _page = 1, _total = 0, _request = 0;
  bool _loading = false;
  bool get _allowed =>
      ref.read(authNotifierProvider).valueOrNull?.user?.isAdmin == true &&
      (ref
              .read(permissionsProvider)
              .valueOrNull
              ?.can('integrations', AccessLevel.full) ??
          false);
  String? get _identity {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    return user == null ? null : '${user.tenantId}:${user.id}';
  }

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  Future<void> _load() async {
    if (!mounted || !_allowed) return;
    final owner = _identity;
    final request = ++_request;
    setState(() {
      _loading = true;
      _error = null;
      _rows = [];
      _total = 0;
      _owner = owner;
    });
    try {
      final result = await ref
          .read(apiClientProvider)
          .get<dynamic>('/payroll-integration/$_view', queryParameters: {
        'page': _page,
        'status': _view == 'incidents' ? 'open' : 'held'
      });
      if (!mounted || request != _request || owner != _identity || !_allowed) {
        return;
      }
      final data = Map<String, dynamic>.from(result.data as Map);
      setState(() {
        _rows = (data['items'] as List)
            .map((v) => Map<String, dynamic>.from(v as Map))
            .toList();
        _total = (data['total'] as num).toInt();
      });
    } catch (_) {
      if (mounted && request == _request) {
        setState(() {
          _error =
              'Could not load integration status. Check your connection and administrator access, then retry.';
        });
      }
    } finally {
      if (mounted && request == _request) {
        setState(() {
          _loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(authNotifierProvider);
    ref.listen(authNotifierProvider, (_, next) {
      if (_owner != _identity) {
        _request++;
        _rows = [];
        _owner = null;
        if (_allowed) {
          Future.microtask(_load);
        }
      }
    });
    ref.watch(permissionsProvider);
    ref.listen(permissionsProvider, (_, next) {
      if (_allowed && (_owner != _identity || _owner == null)) {
        Future.microtask(_load);
      }
    });
    final allowed = _allowed;
    return Scaffold(
        appBar: AppBar(title: const Text('HRMS sync status'), actions: [
          IconButton(
              tooltip: 'Refresh',
              onPressed: allowed && !_loading ? _load : null,
              icon: const Icon(Icons.refresh))
        ]),
        body: !allowed
            ? const Center(
                child: Padding(
                    padding: EdgeInsets.all(24),
                    child: Text(
                        'Full integration access and an administrator account are required.')))
            : Column(children: [
                const Padding(
                    padding: EdgeInsets.all(16),
                    child: Text(
                        'Pilot mode. A delivery receipt is not attendance approval or payment. Resolve configuration issues in the web HRMS settings. Older failed records remain queued for retry.')),
                Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: DropdownButtonFormField<String>(
                        initialValue: _view,
                        decoration:
                            const InputDecoration(labelText: 'Review queue'),
                        items: const [
                          DropdownMenuItem(
                              value: 'incidents',
                              child: Text('Preparation failures')),
                          DropdownMenuItem(
                              value: 'outbox', child: Text('Held deliveries')),
                        ],
                        onChanged: _loading
                            ? null
                            : (value) {
                                if (value == null) return;
                                setState(() {
                                  _view = value;
                                  _page = 1;
                                });
                                _load();
                              })),
                if (_error != null)
                  Padding(
                      padding: const EdgeInsets.all(16),
                      child: Text(_error!,
                          style: TextStyle(
                              color: Theme.of(context).colorScheme.error))),
                Expanded(
                    child: _loading
                        ? const Center(child: CircularProgressIndicator())
                        : _owner != _identity
                            ? const SizedBox.shrink()
                            : _rows.isEmpty
                                ? const Center(
                                    child: Text('No records in this queue.'))
                                : ListView.builder(
                                    padding: const EdgeInsets.all(16),
                                    itemCount: _rows.length,
                                    itemBuilder: (context, index) {
                                      final row = _rows[index];
                                      final reason = (row['reasonCode'] ??
                                              row['lastErrorCode'] ??
                                              'Pending review')
                                          .toString()
                                          .replaceAll('_', ' ');
                                      return Card(
                                          child: Padding(
                                              padding: const EdgeInsets.all(16),
                                              child: Column(
                                                  crossAxisAlignment:
                                                      CrossAxisAlignment.start,
                                                  children: [
                                                    Text(reason,
                                                        style: Theme.of(context)
                                                            .textTheme
                                                            .titleSmall),
                                                    const SizedBox(height: 6),
                                                    Text(
                                                        '${row['sourceType']} • ${row['sourceId']}'),
                                                    if (row['revision'] != null)
                                                      Text(
                                                          'Revision ${row['revision']} • ${row['attempts']} attempts'),
                                                    if (row['receiptId'] !=
                                                        null)
                                                      Text(
                                                          'HRMS receipt: ${row['receiptId']}'),
                                                    Text(
                                                        'Status: ${row['status']}'),
                                                  ])));
                                    })),
                SafeArea(
                    top: false,
                    child: Row(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          TextButton(
                              onPressed: _loading || _page <= 1
                                  ? null
                                  : () {
                                      setState(() => _page--);
                                      _load();
                                    },
                              child: const Text('Previous')),
                          Text('Page $_page • $_total records'),
                          TextButton(
                              onPressed: _loading || _page * 50 >= _total
                                  ? null
                                  : () {
                                      setState(() => _page++);
                                      _load();
                                    },
                              child: const Text('Next')),
                        ])),
              ]));
  }
}
