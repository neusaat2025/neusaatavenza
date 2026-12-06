// The unsaved-changes guard, rendered.
//
// Reported from the field: every entry form in the app lives in a modal sheet,
// and every way out of one threw away what had been typed without a word — no
// question, no undo. A rep who filled in eight fields of a new doctor and
// brushed the barrier lost the lot.
//
// These are rendered rather than source-scanned because the interesting claims
// are all about behaviour under real gestures: that a *clean* form still closes
// without interrogating anyone, that "Keep editing" leaves the typing intact,
// and — the one that actually bit during implementation — that the baseline
// survives a rebuild.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/shared/widgets/unsaved_changes_guard.dart';

/// A sheet-like route holding one text field behind the guard.
class _Form extends StatefulWidget {
  const _Form({this.prefill = '', this.extra});
  final String prefill;

  /// Stands in for a dropdown or date — state no controller can see.
  final ValueNotifier<String?>? extra;

  @override
  State<_Form> createState() => _FormState();
}

class _FormState extends State<_Form> {
  // A map, and `.values` passed to the guard: this is how the real forms do it,
  // and it is a fresh iterable on every build.
  final _controllers = <String, TextEditingController>{};
  TextEditingController _c(String k) => _controllers.putIfAbsent(k, TextEditingController.new);

  late final _extras = FormExtras(() => [widget.extra?.value]);

  @override
  void initState() {
    super.initState();
    _c('name').text = widget.prefill;
  }

  @override
  Widget build(BuildContext context) {
    return UnsavedChangesGuard(
      controllers: _controllers.values,
      alsoDirty: () => _extras.isDirty,
      child: Scaffold(
        body: Column(
          children: [
            TextField(controller: _c('name')),
            // Forces a parent rebuild without touching the controllers.
            TextButton(onPressed: () => setState(() {}), child: const Text('rebuild')),
          ],
        ),
      ),
    );
  }
}

/// Opens [_Form] as a route and reports whether it ever came back.
Future<void> _open(
  WidgetTester tester, {
  String prefill = '',
  ValueNotifier<String?>? extra,
  required List<String> closed,
}) async {
  await tester.pumpWidget(MaterialApp(
    home: Builder(
      builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () async {
            await Navigator.of(context).push(
              MaterialPageRoute<void>(builder: (_) => _Form(prefill: prefill, extra: extra)),
            );
            closed.add('closed');
          },
          child: const Text('open'),
        ),
      ),
    ),
  ));
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

/// The dismissal every route out of a sheet ends up calling — Android back and
/// a barrier tap both land on `maybePop`, and Cancel buttons are wired to it
/// explicitly so all four ask the same question.
Future<void> _dismiss(WidgetTester tester) async {
  final ctx = tester.element(find.byType(TextField));
  Navigator.maybePop(ctx);
  await tester.pumpAndSettle();
}

void main() {
  group('a form with nothing typed in it', () {
    testWidgets('closes without asking', (tester) async {
      // The failure mode a careless guard introduces: interrogating somebody who
      // opened a sheet, looked, and backed out. That is worse than the bug.
      final closed = <String>[];
      await _open(tester, closed: closed);

      await _dismiss(tester);

      expect(find.text('Discard your changes?'), findsNothing);
      expect(closed, ['closed']);
    });

    testWidgets('an edit form pre-filled with existing values is clean',
        (tester) async {
      // Opening a doctor to look at their details and backing out must not claim
      // there are changes — the prefill is the baseline, not an edit.
      final closed = <String>[];
      await _open(tester, prefill: 'Dr Anand Rao', closed: closed);

      await _dismiss(tester);

      expect(find.text('Discard your changes?'), findsNothing);
      expect(closed, ['closed']);
    });
  });

  group('a form with something typed in it', () {
    testWidgets('asks instead of closing', (tester) async {
      final closed = <String>[];
      await _open(tester, closed: closed);

      await tester.enterText(find.byType(TextField), 'Dr Anand Rao');
      await tester.pump();
      await _dismiss(tester);

      expect(find.text('Discard your changes?'), findsOneWidget);
      expect(closed, isEmpty, reason: 'the sheet must still be open');
    });

    testWidgets('"Keep editing" leaves the sheet open with the text intact',
        (tester) async {
      final closed = <String>[];
      await _open(tester, closed: closed);
      await tester.enterText(find.byType(TextField), 'Dr Anand Rao');
      await tester.pump();
      await _dismiss(tester);

      await tester.tap(find.text('Keep editing'));
      await tester.pumpAndSettle();

      expect(closed, isEmpty);
      expect(find.text('Dr Anand Rao'), findsOneWidget);
    });

    testWidgets('"Discard" closes it', (tester) async {
      final closed = <String>[];
      await _open(tester, closed: closed);
      await tester.enterText(find.byType(TextField), 'Dr Anand Rao');
      await tester.pump();
      await _dismiss(tester);

      await tester.tap(find.text('Discard'));
      await tester.pumpAndSettle();

      expect(closed, ['closed']);
    });

    testWidgets('typing then clearing it back is clean again', (tester) async {
      // Dirtiness is measured against the baseline, not "was ever touched".
      final closed = <String>[];
      await _open(tester, prefill: 'Dr Anand Rao', closed: closed);

      await tester.enterText(find.byType(TextField), 'Dr Anand R');
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'Dr Anand Rao');
      await tester.pump();
      await _dismiss(tester);

      expect(find.text('Discard your changes?'), findsNothing);
      expect(closed, ['closed']);
    });
  });

  group('the baseline survives a rebuild', () {
    testWidgets('a parent rebuild does not forget what was typed', (tester) async {
      // The bug this pins: forms pass `_controllers.values`, which is a fresh
      // iterable on every build even though the controllers are the same
      // objects. Re-attaching on iterable identity therefore re-took the
      // baseline on every rebuild — and the form never read as dirty at all.
      final closed = <String>[];
      await _open(tester, closed: closed);

      await tester.enterText(find.byType(TextField), 'Dr Anand Rao');
      await tester.pump();
      await tester.tap(find.text('rebuild'));
      await tester.pumpAndSettle();

      await _dismiss(tester);

      expect(find.text('Discard your changes?'), findsOneWidget);
      expect(closed, isEmpty);
    });
  });

  group('state no controller can see', () {
    testWidgets('a picked value alone is enough to ask', (tester) async {
      // Choosing a territory and a tier without typing anything is a filled-in
      // form. Watching only the text inputs would let it go silently.
      final extra = ValueNotifier<String?>(null);
      addTearDown(extra.dispose);
      final closed = <String>[];
      await _open(tester, extra: extra, closed: closed);

      extra.value = 'ter-1';
      await tester.pump();
      await _dismiss(tester);

      expect(find.text('Discard your changes?'), findsOneWidget);
      expect(closed, isEmpty);
    });

    testWidgets('is re-read on dismissal, not trusted from the last rebuild',
        (tester) async {
      // Nothing rebuilds the guard when a dropdown changes, so a cached flag
      // would still be reading false at the moment the sheet is dismissed.
      final extra = ValueNotifier<String?>(null);
      addTearDown(extra.dispose);
      final closed = <String>[];
      await _open(tester, extra: extra, closed: closed);

      extra.value = 'ter-1'; // deliberately no pump: the guard never rebuilds
      await _dismiss(tester);

      expect(find.text('Discard your changes?'), findsOneWidget);
      expect(closed, isEmpty);
    });
  });

  group('FormExtras', () {
    test('takes its baseline on first read, not at declaration', () {
      // Forms declare it `late final` so the baseline lands after initState has
      // filled the fields from an existing record.
      var value = 'draft';
      final extras = FormExtras(() => [value]);
      expect(extras.isDirty, isFalse);

      value = 'edited';
      expect(extras.isDirty, isTrue);

      value = 'draft';
      expect(extras.isDirty, isFalse, reason: 'compared, not latched');
    });

    test('notices a list that grows', () {
      var items = <String>['a'];
      final extras = FormExtras(() => [items.length]);
      items = ['a', 'b'];
      expect(extras.isDirty, isTrue);
    });
  });
}
