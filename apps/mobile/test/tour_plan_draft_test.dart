// Adding a day to a tour plan has to survive leaving the screen.
//
// Reported from the field: a day was added, another menu opened, and the day
// was gone on return. It was never a save failure — the day only ever existed
// in `_days`, a local list, and `_dirty` was set so the Save draft button lit
// up. Nothing guarded that flag on navigation, so opening another menu
// discarded the work with no warning and no save.
//
// It also decides when a sample plan starts holding stock. Sample selections
// are held on the day until the plan is saved, so a day that is never persisted
// reserves nothing — which is right, but only if adding a day actually
// persists.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String _read(String path) => File(path).readAsStringSync();

void main() {
  const screen = 'lib/features/tour_plan/tour_plan_screen.dart';

  group('a day edit persists straight away', () {
    test('adding, editing or removing a day saves the draft', () {
      final source = _read(screen);
      expect(
        source,
        contains('await _save(silent: true)'),
        reason: 'Without this the day lives only in local state and leaving the '
            'screen throws it away.',
      );
    });

    test('the automatic save is quiet, the manual one is not', () {
      // One confirmation per day edit is noise; the explicit button should
      // still confirm.
      final source = _read(screen);
      expect(source, contains('Future<bool> _save({bool silent = false})'));
      expect(source, contains("if (mounted && !silent) showAppSnack(context, 'Draft saved')"));
    });

    test('a failed save stays loud and keeps the work recoverable', () {
      // `_dirty` is only cleared on success, so the Save draft button stays
      // live and the day can be retried rather than silently abandoned.
      final source = _read(screen);
      final saveBody = source.substring(
        source.indexOf('Future<bool> _save({bool silent = false})'),
        source.indexOf('Future<void> _submit()'),
      );
      final clear = saveBody.indexOf('_dirty = false;');
      final fail = saveBody.indexOf('catch');
      expect(clear, greaterThan(-1));
      expect(
        clear,
        lessThan(fail),
        reason: '`_dirty = false` must sit on the success path, before the '
            'catch — clearing it in a finally would drop the work on failure.',
      );
      expect(saveBody, contains("_reason(e, 'Save failed')"));
    });
  });

  group('removals actually reach the server', () {
    test('the complete product-level sample snapshot travels with every day', () {
      final api = _read('lib/core/api/tour_plan_api.dart');
      expect(api, contains("'sampleSelections': samplePlans.map((sample) => sample.toJson()).toList()"));
      expect(api, contains("'days': days.map((d) => d.toJson()).toList()"));
    });

    test('a cleared day is not refilled from the server', () {
      // Hydration used to skip any day with lines, which is indistinguishable
      // from a day the rep deliberately emptied — so removing samples could not
      // stick even locally.
      final source = _read(screen);
      expect(source, contains('if (!_hydratedDays.add(key)) continue'));
      expect(
        source,
        isNot(contains('if (day.samplePlans.isNotEmpty) continue')),
        reason: 'That is the version that cannot tell "not merged yet" from '
            '"deliberately cleared".',
      );
    });

    test('the merge marker resets when the month or the plan changes', () {
      final source = _read(screen);
      expect('_hydratedDays.clear()'.allMatches(source).length, greaterThanOrEqualTo(2));
    });
  });

  group('capacity conflicts are reported, not swallowed', () {
    test('the save distinguishes a taken batch from a generic failure', () {
      // Day and sample writes now fail together. A blocked saved batch gets a
      // guided release-and-reallocate action instead of a generic snackbar.
      final source = _read(screen);
      expect(source, contains("data['error'] == 'reservation_blocked'"));
      expect(source, contains('_offerFefoReallocation'));
      expect(source, contains('ref.invalidate(sampleStockProvider)'));
    });
  });

  group('samples follow the day', () {
    test('they are written after the plan exists, never before', () {
      // Each line is stamped with the tour plan it belongs to, and that stamp is
      // what lets a rejected plan release its reservations. Writing first would
      // leave every line unstamped and reserving forever.
      final source = _read(screen);
      final save = source.substring(
        source.indexOf('Future<bool> _save({bool silent = false})'),
        source.indexOf('Future<void> _submit()'),
      );
      expect(
        save.indexOf('tourPlanApiProvider'),
        lessThan(save.indexOf('_refreshSampleQueries()')),
      );
    });

    test('a day never saved reserves nothing', () {
      // The picker returns a selection and the day holds it; only the plan save
      // writes it. So the reservation appears exactly when the day does.
      expect(_read('lib/features/samples/plan_samples_sheet.dart'),
          isNot(contains('savePlan(')));
      expect(_read('lib/core/api/tour_plan_api.dart'), contains("'sampleSelections'"));
    });
  });
}
