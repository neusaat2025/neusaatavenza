// The navigation drawer must not invent numbers.
//
// `_moduleBadge` returned fixed strings — `'4 due'` beside Visits, `'1'` on
// DCR, `'New'` on Expenses, `'3'` on Notices — for every user on every device,
// regardless of what they actually had waiting. A rep with forty pending visits
// and a rep with none saw the same "4 due".
//
// Beyond being wrong, a badge that never changes trains people to ignore
// badges, which costs the counts that will eventually be real.
//
// A source-level check because the defect is a literal in a widget: no runtime
// assertion would catch someone re-adding a decorative badge later.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  // Comments are stripped first: the removal is documented in the source, and
  // that note quotes the old values. The rule is about what the code does, not
  // what the comments say about it.
  final shell = File('lib/shared/widgets/app_shell.dart')
      .readAsLinesSync()
      .where((line) => !line.trimLeft().startsWith('//'))
      .join('\n');

  test('the drawer declares no hardcoded badge values', () {
    for (final invented in ["'4 due'", "'New'", '_moduleBadge']) {
      expect(shell, isNot(contains(invented)), reason: invented);
    }
  });

  test('no nav item is given a literal count', () {
    // Catches the shape rather than the exact strings, so a different set of
    // invented numbers fails too.
    final literalBadge = RegExp(r"badgeCount:\s*'[^']*'");
    expect(literalBadge.hasMatch(shell), isFalse,
        reason: 'a badge must come from data, not a literal');
  });

  test('the drawer still renders its nav items', () {
    // Guards the removal itself: deleting the badge must not have taken the
    // capsule items with it.
    expect(shell, contains('_GmailCapsuleItem'));
    expect(shell, contains('label: item.label'));
  });
}
