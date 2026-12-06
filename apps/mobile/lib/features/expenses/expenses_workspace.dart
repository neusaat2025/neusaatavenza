import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../auth/auth_notifier.dart';
import 'expenses_screen.dart';
import 'travel_claims_screen.dart';

final expenseWorkspaceTabProvider = StateProvider<int>((ref) {
  ref.watch(authNotifierProvider.select((auth) {
    final user = auth.valueOrNull?.user;
    return (user?.tenantId, user?.id);
  }));
  return 0;
});

class ExpensesWorkspace extends ConsumerStatefulWidget {
  const ExpensesWorkspace(
      {super.key, this.expenseId, this.initialScope, this.initialTab});
  final String? expenseId, initialScope, initialTab;
  @override
  ConsumerState<ExpensesWorkspace> createState() => _ExpensesWorkspaceState();
}

class _ExpensesWorkspaceState extends ConsumerState<ExpensesWorkspace>
    with SingleTickerProviderStateMixin {
  late final TabController _tabs;
  @override
  void initState() {
    super.initState();
    _tabs = TabController(
        length: 2,
        vsync: this,
        initialIndex: widget.expenseId != null
            ? 0
            : widget.initialTab == 'travel'
                ? 1
                : ref.read(expenseWorkspaceTabProvider));
    _travelVisited = _tabs.index == 1;
    _tabs.addListener(_changed);
  }

  void _changed() {
    if (_tabs.indexIsChanging) return;
    ref.read(expenseWorkspaceTabProvider.notifier).state = _tabs.index;
    setState(() {
      if (_tabs.index == 1) _travelVisited = true;
    });
  }

  @override
  void didUpdateWidget(covariant ExpensesWorkspace oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.expenseId != null && oldWidget.expenseId != widget.expenseId) {
      _tabs.animateTo(0);
    } else if (widget.initialTab != oldWidget.initialTab &&
        widget.initialTab != null) {
      _tabs.animateTo(widget.initialTab == 'travel' ? 1 : 0);
    }
  }

  @override
  void dispose() {
    _tabs.removeListener(_changed);
    _tabs.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(children: [
        Material(
          color: Theme.of(context).colorScheme.surface,
          child: TabBar(controller: _tabs, tabs: const [
            Tab(
                icon: Icon(Icons.receipt_long_outlined),
                text: 'Regular expenses'),
            Tab(
                icon: Icon(Icons.route_outlined),
                child: Text('Travel by payroll period',
                    maxLines: 2, textAlign: TextAlign.center)),
          ]),
        ),
        Expanded(
            child: IndexedStack(index: _tabs.index, children: [
          ExpensesScreen(
              expenseId: widget.expenseId, initialScope: widget.initialScope),
          // Instantiate on first use; the regular list never depends on HRMS availability.
          if (_tabs.index == 1 || _travelVisited)
            const TravelClaimsScreen(embedded: true)
          else
            const SizedBox.shrink(),
        ])),
      ]);
  bool _travelVisited = false;
}
