import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';

/// Stops a half-filled form being thrown away by accident.
///
/// Every entry form in this app lives in a modal sheet that can be dismissed
/// four different ways, and all four discarded whatever had been typed without
/// a word. A rep who filled in eight fields of a new doctor and brushed the
/// barrier lost the lot.
///
/// ## Which dismissals this covers
///
/// On Flutter 3.44 the routes out of a modal sheet do **not** behave alike, and
/// that is why this is not simply a `PopScope`:
///
/// | dismissal      | goes through          | interceptable |
/// |----------------|-----------------------|---------------|
/// | Android back   | `Navigator.maybePop`  | yes           |
/// | barrier tap    | `Navigator.maybePop`  | yes           |
/// | drag down      | `Navigator.pop`       | **no**        |
/// | Cancel button  | the sheet's own code  | yes           |
///
/// `BottomSheet._handleDragEnd` calls `onClosing()`, which calls
/// `Navigator.pop(context)` outright — there is no `popDisposition` check
/// anywhere in `bottom_sheet.dart`. A `PopScope` alone would guard three routes
/// out of four and quietly let the fourth through, which is worse than no guard
/// at all because it looks protected.
///
/// So a guarded sheet gives up drag-to-dismiss, which
/// `showAdaptiveSheet(guarded: true)` arranges (`enableDrag: false` for a sheet
/// opened through `showModalBottomSheet` directly). Back, barrier and Cancel all
/// still work and all come through here.
///
/// A Cancel or Close button must call `Navigator.maybePop(context)`, not
/// `Navigator.pop`. `pop` leaves the route immediately without consulting any
/// `PopScope`, so a Cancel button spelled that way is the one exit that still
/// discards silently. Going through `maybePop` also means the button cannot
/// drift out of step with the gestures: there is one definition of "dirty" and
/// all of the dismissals read it.
///
/// Saving is different, and deliberately still calls `Navigator.pop` directly —
/// a completed save has nothing unsaved left to ask about.
///
/// ## Why `canPop` is always false
///
/// `PopScope` does not re-read `canPop` when the pop happens; the route reads
/// whatever the last build registered. Typing in a `TextField` rebuilds the
/// field, not the sheet around it, and choosing a value from a dropdown need not
/// rebuild anything at all — so a `canPop` computed at build time is routinely
/// stale at the exact moment it is consulted, and the sheet goes.
///
/// This guard therefore always intercepts and decides inside the callback, where
/// the controllers and [alsoDirty] can be read as they are *now*. The cost is
/// that Android's predictive-back animation cannot preview the pop for a guarded
/// sheet; the alternative was a guard that silently failed for dropdowns.
///
/// ## Using it
///
/// ```dart
/// UnsavedChangesGuard(
///   controllers: _controllers.values,
///   alsoDirty: () => _extras.isDirty,
///   child: Column(children: [...]),
/// )
/// ```
///
/// [alsoDirty] covers what a controller cannot see — a chosen dropdown, a
/// toggled switch, a picked date. Give it a closure, not a value, so it is
/// re-read rather than captured; [FormExtras] is the usual way to write one.
class UnsavedChangesGuard extends StatefulWidget {
  const UnsavedChangesGuard({
    required this.child,
    this.controllers = const [],
    this.alsoDirty,
    this.title = 'Discard your changes?',
    this.message = 'What you have entered here has not been saved yet.',
    super.key,
  });

  final Widget child;

  /// Text inputs to watch. Each one's value when it is first seen is its
  /// baseline, so an edit form pre-filled with existing values is clean until
  /// something actually changes.
  ///
  /// Search boxes do not belong here. A typed query is not work to lose, and
  /// asking about it on the way out makes the search feel like a trap.
  final Iterable<TextEditingController> controllers;

  /// Anything else that counts as an edit. Re-read on every check.
  final bool Function()? alsoDirty;

  final String title;
  final String message;

  @override
  State<UnsavedChangesGuard> createState() => _UnsavedChangesGuardState();
}

class _UnsavedChangesGuardState extends State<UnsavedChangesGuard> {
  /// What each watched controller held when it first appeared.
  ///
  /// Keyed by controller rather than by position, because forms create their
  /// controllers lazily — `_controllers.putIfAbsent(key, …)` during build — so
  /// the collection grows as fields render, and it is a fresh iterable on every
  /// build even when the controllers behind it are the same objects. Keying by
  /// the object means a rebuild cannot re-take a baseline and quietly erase what
  /// had already been typed.
  final _baseline = <TextEditingController, String>{};

  @override
  void initState() {
    super.initState();
    _sync();
    // Read `alsoDirty` once now, while the form is still untouched.
    //
    // Forms declare their [FormExtras] `late final`, so it takes its baseline on
    // first read. Since nothing else reads it until the sheet is dismissed, that
    // first read would otherwise happen *after* the edit — the baseline would be
    // the edited state and no dropdown change would ever look dirty.
    widget.alsoDirty?.call();
  }

  @override
  void didUpdateWidget(UnsavedChangesGuard old) {
    super.didUpdateWidget(old);
    _sync();
  }

  /// Give any newly-seen controller a baseline, and forget ones that have gone.
  /// Existing baselines are left alone.
  void _sync() {
    final now = widget.controllers.toList();
    for (final c in now) {
      _baseline.putIfAbsent(c, () => c.text);
    }
    _baseline.removeWhere((c, _) => !now.any((live) => identical(live, c)));
  }

  /// Whether this sheet is holding unsaved input, as of right now.
  bool get _isDirty {
    for (final c in widget.controllers) {
      if (c.text != (_baseline[c] ?? '')) return true;
    }
    return widget.alsoDirty?.call() ?? false;
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      // Always false, and the decision is made below — see the class comment.
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final navigator = Navigator.of(context);
        // A clean form closes without a question, so somebody who opened a
        // sheet, looked, and backed out is never interrogated.
        if (!_isDirty ||
            await confirmDiscard(context, title: widget.title, message: widget.message)) {
          navigator.pop();
        }
      },
      child: widget.child,
    );
  }
}

/// The question itself.
///
/// "Keep editing" is the default and sits on the right where the affirmative
/// action belongs, because staying is the safe outcome — a mis-tap should not be
/// the one that destroys work. Discard is styled as destructive and worded as
/// what it does rather than as "OK".
Future<bool> confirmDiscard(
  BuildContext context, {
  String title = 'Discard your changes?',
  String message = 'What you have entered here has not been saved yet.',
}) async {
  final result = await showDialog<bool>(
    context: context,
    // The sheet sits on the root navigator, so this must too, or it would mount
    // behind the sheet it is asking about.
    useRootNavigator: true,
    builder: (dialogContext) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(true),
          style: TextButton.styleFrom(foregroundColor: AppColors.danger),
          child: const Text('Discard'),
        ),
        FilledButton(
          onPressed: () => Navigator.of(dialogContext).pop(false),
          child: const Text('Keep editing'),
        ),
      ],
    ),
  );
  return result ?? false;
}

/// Baseline-and-compare for the form state a [TextEditingController] cannot see:
/// a chosen dropdown, a picked date, a toggled switch, a map pin.
///
/// Declare it `late final`, so the baseline is taken the first time it is read —
/// after `initState` has pre-filled an edit form, and before the user can have
/// touched anything:
///
/// ```dart
/// late final _extras = FormExtras(() => [_salutation, _gender, _dob, _territoryId]);
/// ...
/// UnsavedChangesGuard(
///   controllers: _controllers.values,
///   alsoDirty: () => _extras.isDirty,
///   child: ...,
/// )
/// ```
///
/// Values are compared with `==`, so anything in the list must be a value type
/// or the same instance — `String`, `DateTime`, `num`, `bool`, an enum, an id.
/// Do not put a freshly-built list or model object in it; those are never equal
/// to their baseline and the form would read as permanently dirty. For a
/// collection that is mutated in place, put a signature of its contents in the
/// list instead: a `Set` or `Map` compares equal to itself no matter what has
/// been added to it.
class FormExtras {
  FormExtras(this.read) : _baseline = read();

  final List<Object?> Function() read;
  final List<Object?> _baseline;

  bool get isDirty {
    final now = read();
    if (now.length != _baseline.length) return true;
    for (var i = 0; i < now.length; i++) {
      if (now[i] != _baseline[i]) return true;
    }
    return false;
  }
}
