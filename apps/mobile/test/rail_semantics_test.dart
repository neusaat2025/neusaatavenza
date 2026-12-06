// The tablet rail had no labels for screen readers (Android test 6 Dec 2026,
// BUG-016): each item must expose its full module name as a button.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('rail items are labelled buttons', () {
    final source = File('lib/shared/widgets/app_shell.dart').readAsStringSync();
    final pill = source.indexOf('class _GmailRailCollapsedPill');
    final semantics = source.indexOf('return Semantics(', pill);
    expect(semantics, greaterThan(pill));
    final block = source.substring(semantics, semantics + 200);
    expect(block, contains('button: true'));
    expect(block, contains('label: label'));
    expect(block, contains('selected: selected'));
  });

  // Without its own container, the modal barrier of each page in the nested
  // navigator hid the whole shell (rail and top bar) from TalkBack.
  test('pages sit in their own semantics container', () {
    final source = File('lib/shared/widgets/app_shell.dart').readAsStringSync();
    final container = source.indexOf('container: true');
    final child = source.indexOf('widget.child', container);
    expect(container, greaterThan(0));
    expect(child, greaterThan(container));
    expect(child - container, lessThan(1200));
  });
}
