// Every popup that takes input is either guarded or listed here with a reason.
//
// The behaviour of the guard itself is pinned by unsaved_changes_guard_test.dart.
// This file pins its *reach*: it walks the app, finds every popup with a text
// input in it, and fails on any that neither guards its input nor appears on the
// exclusion list below. A form added next month is caught by this, which is the
// only reason the sweep stays done.
//
// It also pins the two ways a guard can be present and still not work:
//
//   * the sheet is opened without disabling drag-to-dismiss — a drag calls
//     `Navigator.pop` directly and never consults `PopScope`, so the guard is
//     bypassed by the single most likely gesture on a bottom sheet;
//   * a Cancel button calls `Navigator.pop` instead of `Navigator.maybePop`,
//     which is the same bypass wearing a button.
//
// Source-level on purpose. Rendering forty-odd sheets would mean standing up
// forty-odd provider harnesses, and would pin those harnesses rather than the
// rule. What is being asserted here is a property of the source.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Popups whose only text input is a search or filter box.
///
/// These must NOT be guarded. A typed query is not work to lose, and stopping
/// someone on the way out of a search to ask whether they meant to discard it
/// turns the search box into a trap. Listing them makes that a decision on the
/// record rather than an oversight.
const _searchOnly = {
  '_StockistPicker': 'search box — picks an existing stockist',
  '_ParentPickerSheet': 'search box — picks a parent org unit',
  '_ChemistPickerSheet': 'search box — picks an existing chemist',
  '_DoctorPicker': 'search box — picks an existing doctor',
  '_ColleaguePicker': 'search box — picks a teammate',
  '_TerritorySearchSheet': 'search box — picks a territory from the master',
  'PresentSheet': 'search box — picks who is being detailed',
  'DcrFiltersSheet': 'filter fields; filters are a view, not unsaved work',
  'ExpenseFiltersSheet': 'filter fields; filters are a view, not unsaved work',
  'RcpaFiltersSheet': 'filter fields; filters are a view, not unsaved work',
  'PlanDetailingSheet': 'search box — picks detailing material for a plan stop',
  '_MaterialPicker': 'search box — picks detailing material during a visit',
  '_Picker': 'search box — picks the party for an order',
  '_PlacementPickerSheet':
      'search box — picks a route or area; a typed new name is the pick itself',
  '_ProductMultiPickerSheet':
      'search box and category filter; ticked products return to the caller',
};

/// Guarded another way, deliberately.
const _guardedElsewhere = {
  'EventDetailSheet':
      'the feedback field lives in _FeedbackEditor, which already saves on blur '
          'and has its own Save button — a different mechanism, not an unguarded one',
  'CompanyUpdateComposer':
      'its own PopScope(canPop: false) asks "Discard unsaved changes?" when '
          'dirty, and notices_screen opens it with enableDrag: false',
  'CompanyUpdateDetail':
      'its own PopScope(canPop: false) asks "Discard unsent comment?", and '
          'notices_screen opens it with enableDrag: false',
  '_FieldDayDetail':
      'the sheet has no field; its only input is the resolve-alert audit '
          'comment dialog, opened with barrierDismissible: false',
};

// ---------------------------------------------------------------------------

List<File> _dartFiles() {
  final out = <File>[];
  for (final e in Directory('lib').listSync(recursive: true)) {
    if (e is File && e.path.endsWith('.dart')) out.add(e);
  }
  return out;
}

/// Index just past the comment or string literal starting at [i], else null.
///
/// Dart comments routinely contain apostrophes ("the rep's plan"); without this
/// a scanner treats one as an opening quote and swallows the rest of the file.
int? _skip(String s, int i) {
  if (s.startsWith('//', i)) {
    final n = s.indexOf('\n', i);
    return n < 0 ? s.length : n;
  }
  if (s.startsWith('/*', i)) {
    final n = s.indexOf('*/', i);
    return n < 0 ? s.length : n + 2;
  }
  final c = s[i];
  if (c == "'" || c == '"') {
    var j = i + 1;
    while (j < s.length) {
      if (s[j] == r'\') {
        j += 2;
        continue;
      }
      if (s[j] == c) return j + 1;
      j++;
    }
    return s.length;
  }
  return null;
}

/// Index of the bracket closing the one at [open].
int _closeAt(String s, int open) {
  var depth = 0;
  var i = open;
  while (i < s.length) {
    final j = _skip(s, i);
    if (j != null) {
      i = j;
      continue;
    }
    final c = s[i];
    if (c == '{' || c == '(' || c == '[') depth++;
    if (c == '}' || c == ')' || c == ']') {
      depth--;
      if (depth == 0) return i;
    }
    i++;
  }
  return s.length - 1;
}

/// The body of the class declared at [from], plus its State class if it has one.
String _bodyOf(String src, int from, String name) {
  final open = src.indexOf('{', from);
  if (open < 0) return '';
  var body = src.substring(open, _closeAt(src, open) + 1);

  final bare = name.startsWith('_') ? name.substring(1) : name;
  final st = RegExp('class\\s+\\w*${RegExp.escape(bare)}State\\s+extends\\s+(?:Consumer)?State<')
      .firstMatch(src);
  if (st != null) {
    final o = src.indexOf('{', st.end);
    if (o >= 0) body += src.substring(o, _closeAt(src, o) + 1);
  }
  return body;
}

final _widgetClass = RegExp(
    r'class\s+(_?\w+)\s+extends\s+(StatelessWidget|ConsumerWidget|StatefulWidget|ConsumerStatefulWidget|HookWidget)\b');
final _takesInput = RegExp(r'TextField|TextFormField|TextEditingController');

class _Popup {
  _Popup(this.name, this.path, this.body);
  final String name;
  final String path;
  final String body;

  /// A sheet either wraps its content in the primitive, or folds the same
  /// question into a `PopScope` it already owned (DcrDetailSheet does).
  bool get isGuarded =>
      body.contains('UnsavedChangesGuard(') || body.contains('confirmDiscard(');
}

/// Every popup in the app that takes typed input.
(List<_Popup>, Map<String, String>) _scan() {
  final sources = {for (final f in _dartFiles()) f.path.replaceAll(r'\', '/'): f.readAsStringSync()};
  final all = sources.values.join('\n');

  final popups = <_Popup>[];
  sources.forEach((path, src) {
    for (final m in _widgetClass.allMatches(src)) {
      final name = m.group(1)!;
      final body = _bodyOf(src, m.end, name);
      if (!_takesInput.hasMatch(body)) continue;
      // Only things actually presented as a popup.
      final shown = RegExp(
              r'show(?:AdaptiveSheet|ModalBottomSheet|Dialog)[\s\S]{0,400}?\b${x}\s*\('
                  .replaceAll(r'${x}', RegExp.escape(name)))
          .hasMatch(all);
      if (shown) popups.add(_Popup(name, path, body));
    }
  });
  popups.sort((a, b) => a.name.compareTo(b.name));
  return (popups, sources);
}

void main() {
  final (popups, sources) = _scan();

  test('the scan actually finds the app\'s popups', () {
    // Cheap non-vacuity check: if the walker breaks, every assertion below
    // passes on an empty list and the file becomes decoration.
    expect(popups.length, greaterThan(30),
        reason: 'found only ${popups.length} input-taking popups — the source '
            'walker has probably broken');
    expect(popups.map((p) => p.name), contains('AddDoctorSheet'));
  });

  group('every input-taking popup is accounted for', () {
    test('none is silently unguarded', () {
      final unaccounted = popups
          .where((p) =>
              !p.isGuarded &&
              !_searchOnly.containsKey(p.name) &&
              !_guardedElsewhere.containsKey(p.name))
          .map((p) => '${p.name}  (${p.path})')
          .toList();

      expect(unaccounted, isEmpty,
          reason: 'These popups take typed input and throw it away without '
              'asking. Wrap the content in an UnsavedChangesGuard, or — if the '
              'only input is a search or filter box — add it to _searchOnly '
              'with the reason:\n${unaccounted.join('\n')}');
    });

    test('nothing on an exclusion list is guarded as well', () {
      // Belt and braces on both sides: a search sheet that acquired a guard
      // would start interrogating people about their queries.
      final contradictory = popups
          .where((p) => p.isGuarded && _searchOnly.containsKey(p.name))
          .map((p) => p.name)
          .toList();
      expect(contradictory, isEmpty,
          reason: 'listed as search-only but guarded: $contradictory');
    });

    test('the exclusion lists have no dead entries', () {
      // A list that outlives the thing it excuses is how an exemption quietly
      // becomes permanent.
      final names = popups.map((p) => p.name).toSet();
      final stale = [..._searchOnly.keys, ..._guardedElsewhere.keys]
          .where((n) => !names.contains(n))
          .toList();
      expect(stale, isEmpty,
          reason: 'these are excluded but are no longer input-taking popups, '
              'so the entry can go: $stale');
    });
  });

  group('a guard that is present but bypassable', () {
    test('every guarded sheet is opened with drag-to-dismiss off', () {
      // BottomSheet._handleDragEnd calls Navigator.pop directly — no
      // popDisposition check anywhere in bottom_sheet.dart — so a guarded sheet
      // that still allows dragging is guarded against everything except the
      // gesture people actually use.
      final guarded = popups.where((p) => p.isGuarded).map((p) => p.name).toSet();
      final offenders = <String>[];

      sources.forEach((path, src) {
        for (final m
            in RegExp(r'\bshow(AdaptiveSheet|ModalBottomSheet)\s*(?:<[^>]*>)?\s*\(').allMatches(src)) {
          final open = src.indexOf('(', m.end - 1);
          final call = src.substring(m.start, _closeAt(src, open) + 1);
          for (final name in guarded) {
            if (!RegExp('\\b${RegExp.escape(name)}\\s*\\(').hasMatch(call)) continue;
            final off = m.group(1) == 'AdaptiveSheet'
                ? call.contains('guarded: true')
                : call.contains('enableDrag: false');
            if (!off) {
              final line = '\n'.allMatches(src.substring(0, m.start)).length + 1;
              offenders.add('$name at $path:$line');
            }
          }
        }
      });

      expect(offenders, isEmpty,
          reason: 'These open a guarded sheet that can still be dragged away, '
              'which bypasses the guard entirely. Pass `guarded: true` to '
              'showAdaptiveSheet, or `enableDrag: false` to '
              'showModalBottomSheet:\n${offenders.join('\n')}');
    });

    test('no guarded sheet has a Cancel button that pops directly', () {
      // `Navigator.pop` leaves without consulting PopScope. A Cancel spelled
      // that way is the one exit that still discards silently — and the one a
      // hesitant user is most likely to reach for.
      final bare = RegExp(r'Navigator\.(?:of\(context\)\.pop\(\s*\)|pop\(\s*context\s*\))');
      final offenders = <String>[];

      for (final p in popups.where((p) => p.isGuarded)) {
        for (final m in bare.allMatches(p.body)) {
          final from = (m.start - 300).clamp(0, p.body.length);
          final to = (m.end + 120).clamp(0, p.body.length);
          final window = p.body.substring(from, to);
          final isDismissButton = window.contains("'Cancel'") || window.contains("'Close'");
          // A pop straight after a successful save is correct: there is nothing
          // unsaved left to ask about.
          final isAfterSave = window.contains('onSaved') || window.contains('_save(');
          if (isDismissButton && !isAfterSave) offenders.add('${p.name} (${p.path})');
        }
      }

      expect(offenders, isEmpty,
          reason: 'Use Navigator.maybePop(context) so the button asks what the '
              'gestures ask:\n${offenders.join('\n')}');
    });
  });
}
