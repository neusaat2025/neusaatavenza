// Two defects reported from the field on the tour-plan sample planner, both of
// which look like tiny details and both of which lose real work.
//
//   1. A quantity above what the shelf holds was accepted. The ceiling read
//      `line.available + _qty[batchId]` — the *live* value — so it grew with
//      every keystroke: 8 of 8 raised the limit to 16, then to 24, without end.
//      The intent was to add back what the plan had *already saved*, because
//      the server's `reserved` subtracts exactly those rows from `available`.
//
//   2. Saving a plan and reopening it showed zero. `_seed` latched `_seeded`
//      even when the plan query had not produced a value yet, and the caller
//      invalidates that provider immediately after a save — so on reopen it was
//      *guaranteed* to be loading, and the seed ran against an empty list.
//
// Both are pinned against the source rather than a rendered widget: the sheet
// needs a shelf query, a plan query and an authenticated Dio to build, and a
// test that heavy would be pinning the harness more than the rule.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String _read(String path) => File(path).readAsStringSync().replaceAll(RegExp(r'\s+'), ' ');

void main() {
  const sheet = 'lib/features/samples/plan_samples_sheet.dart';
  const dayEditor = 'lib/features/tour_plan/day_editor_sheet.dart';

  group('the quantity ceiling', () {
    test('adds back what was already saved, not the live value', () {
      // The base moved from `line.available` to `free` — the shelf figure less
      // what the rest of today's draft holds — but the rule is unchanged: add
      // back what this plan already had *saved*, never the live value.
      final source = _read(sheet);
      expect(
        source,
        contains('final ceiling = free + (_savedQty[product.productId] ?? 0)'),
        reason: 'Feeding the live `_qty` back into its own ceiling let the '
            'limit chase the value upward without bound.',
      );
      final ceilingStart = source.indexOf('final ceiling =');
      final ceilingEnd = source.indexOf('final override =', ceilingStart);
      expect(source.substring(ceilingStart, ceilingEnd),
          isNot(contains('_qty[product.productId] ?? 0)')),
          reason: 'The ceiling must not feed its live value back into itself.');
    });

    test('the saved quantities are tracked separately from the live ones', () {
      final source = _read(sheet);
      expect(source, contains('final Map<String, int> _savedQty = {}'));
      // Seeding must fill both: one drives the steppers, the other the ceiling.
      expect(source, contains('_savedQty[p.productId]'));
      expect(source, contains('_qty[p.productId]'));
    });

    test('the stepper is still given a max to clamp against', () {
      // QtyStepper clamps typed input to `max`; the bug was the value passed in,
      // not the clamping. If this stops being wired the clamp does nothing.
      expect(_read(sheet), contains('max: ceiling'));
    });
  });

  group('seeding from the saved plan', () {
    test('does not latch while the plan query is still in flight', () {
      final source = _read(sheet);
      expect(
        source,
        isNot(contains('_seed(planned.valueOrNull ?? const [])')),
        reason: 'That seeds an empty list mid-flight and latches `_seeded`, so '
            'everything saved comes back as zero on reopen.',
      );
      expect(source, contains('if (planned.hasValue)'));
      expect(source, contains('_seed(planned.value!)'));
    });

    test('an errored plan query still lets the day be planned', () {
      // Seeded as empty rather than left unseeded — a failed lookup must not
      // block planning from scratch.
      expect(_read(sheet), contains('planned.hasError'));
    });

    test('the picker is seeded from the draft the caller is holding', () {
      // Replaces an older rule about refreshing the plan provider after a save.
      // The picker no longer saves, so there is nothing to refresh at that
      // point — the caller passes what it holds, and that is what reopening
      // shows. Reading the server alone was why a fresh selection came back
      // empty.
      final source = _read(sheet);
      expect(source, contains('this.initial = const []'));
      expect(source, contains('for (final line in widget.initial)'));
      expect(_read(dayEditor), contains('initial: draft'));
    });
  });

  group('the number on screen reflects what is actually left', () {
    test('the availability cache is refreshed after a plan is written', () {
      // `sampleAvailabilityProvider` is a plain family — not autoDispose — so a
      // key stays cached for the life of the container and never refetches on
      // its own. Nothing invalidated it, so reopening the same day after
      // planning two units showed the pre-save figure and the units looked as
      // though they had never been taken.
      final screen = _read('lib/features/tour_plan/tour_plan_screen.dart');
      expect(screen, contains('ref.invalidate(sampleAvailabilityProvider)'));
    });

    test('units held elsewhere on the same day are subtracted', () {
      // Those picks have not reached the server — the day persists when it
      // closes — so the shelf figure cannot know about them. Without this the
      // same units were offered to a second doctor on the same day.
      final source = _read(sheet);
      expect(source, contains('final Map<String, int> otherHolds'));
      expect(source, contains('product.available - (widget.otherHolds[product.productId] ?? 0)'));
      expect(
        source,
        contains('final ceiling = free + (_savedQty[product.productId] ?? 0)'),
        reason: 'The ceiling has to use the reduced figure too, or the stepper '
            'still lets the units be taken twice.',
      );
      expect(_read(dayEditor), contains('otherHolds: _holdsExcluding(id)'));
    });

    test('the ceiling can never exceed what the shelf holds', () {
      // `clamp(0, batch.available)` stops a stale or negative hold from inflating
      // the ceiling above the real shelf figure.
      expect(_read(sheet), contains('.clamp(0, batch.available)'));
    });
  });

  group('finding a product among many', () {
    test('the picker can be searched by product or batch', () {
      final source = _read(sheet);
      expect(source, contains("hintText: 'Search product or batch'"));
      expect(source, contains('product.productName.toLowerCase().contains(query)'));
      expect(source, contains('batch.batchNo.toLowerCase().contains(query)'));
    });

    test('the search box only appears when there is enough to search', () {
      // A shelf with three batches does not need a search field taking up the
      // top of the sheet.
      expect(_read(sheet), contains('if (stocked.length > _searchFrom)'));
    });

    test('an empty search result is distinguished from an empty shelf', () {
      // "Nothing available to plan" would be wrong and alarming when the stock
      // is there and the query simply matched nothing.
      final source = _read(sheet);
      expect(source, contains('No product or batch matches'));
      expect(source, contains('else if (stocked.isEmpty)'));
    });
  });

  group('FEFO authority', () {
    test('ordinary planning stays product-first and server allocated', () {
      final source = _read(sheet);
      expect(source, contains('server resolves its batch allocation using FEFO'));
      expect(source, contains("allocationMode: _overrideAllocations.containsKey"));
      expect(source, contains("'automatic_fefo'"));
    });

    test('manual batch choice is capability gated and requires a reason', () {
      final source = _read(sheet);
      expect(source, contains("permissions?.can('batches', AccessLevel.full)"));
      expect(source, contains("'Choose another batch'"));
      expect(source, contains("labelText: 'Override reason *'"));
      expect(source, contains("'audited_override'"));
    });
  });

  group('the Add samples affordance', () {
    test('is a real tap target, not a line of caption text', () {
      final source = _read(dayEditor);
      expect(
        source,
        contains('minHeight: 36'),
        reason: 'It was an icon and a 12px label in two pixels of padding — a '
            'tap target about 16dp tall, a third of the 48dp minimum.',
      );
      expect(source, contains("'Add samples'"));
    });

    test('reads as tappable and shows when something is planned', () {
      final source = _read(dayEditor);
      // A border always, and a fill once the day has samples on it, so a
      // planned day is visible scanning down the list.
      expect(source, contains('BorderSide('));
      expect(source, contains('AppColors.sales500.withValues(alpha: 0.10)'));
    });

    test('a read-only row with nothing planned stays plain text', () {
      // Nothing to offer, so it must not pretend to be a control.
      expect(_read(dayEditor), contains("if (!editable && units == 0)"));
    });
  });
}
