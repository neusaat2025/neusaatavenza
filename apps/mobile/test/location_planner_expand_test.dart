// Plan by Location — the map can be expanded to fill the sheet.
//
// The planner already opened straight onto a map with a debounced place search
// (`/tour-plan/geocode`) and nearby clients (`/tour-plan/nearby`). What it
// lacked was room: the map was a fixed 260px box, which is enough to confirm a
// location but not to pick stops out of a dense city.
//
// Expanded in place rather than pushed as a second route: the map is driven
// entirely by `_LocationPlannerState` — selection, focus, camera — so a
// separate screen would need that state mirrored or lifted, and a stop picked
// in one view would not appear in the other.
//
// Source-level, because the widget needs a geocoded centre, a live map tile
// layer and a loaded stop list before any of this renders.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final source =
      File('lib/features/tour_plan/location_planner.dart').readAsStringSync();

  // Comments stripped for the duplication checks: the shared label is
  // documented with an example of its own output, and a doc comment is not a
  // second copy of the string.
  final code = source
      .split('\n')
      .where((line) => !line.trimLeft().startsWith('//') && !line.trimLeft().startsWith('///'))
      .join('\n');

  group('expand control', () {
    test('the map offers an expand toggle', () {
      expect(source, contains("tooltip: _expanded ? 'Exit full screen' : 'Expand map'"));
      expect(source, contains('Icons.open_in_full_rounded'));
      expect(source, contains('Icons.close_fullscreen_rounded'));
    });

    test('it toggles state rather than pushing a route', () {
      // A pushed route would carry its own State and lose the selection.
      expect(source, contains('setState(() => _expanded = !_expanded)'));
      final expandRegion = source.substring(source.indexOf('_expanded'));
      expect(expandRegion, isNot(contains('Navigator.push')));
    });

    test('the existing fit-all-stops control survives beside it', () {
      expect(source, contains("tooltip: 'Fit all stops'"));
    });
  });

  group('layout', () {
    test('expanded gives the map a flex child of a bounded parent', () {
      // Only valid because the host sheet stops scrolling when told the map
      // expanded. Inside the scroll view this same line was a layout error,
      // which is why the first version of the button did nothing.
      expect(source, contains('Expanded(child: _map(scheme))'));
    });

    test('the host is told, so it can bound the subtree', () {
      expect(source, contains('final ValueChanged<bool>? onExpandedChanged'));
      expect(source, contains('widget.onExpandedChanged?.call(_expanded)'));
    });

    test('toggling refits the camera to the new viewport', () {
      // The viewport changes size on toggle, so the stops must be refitted
      // rather than left at the previous zoom. Window is clamped because the
      // toggle sits near the end of the file.
      final from = source.indexOf('_expanded = !_expanded');
      expect(from, greaterThan(-1));
      final window = source.substring(
        from,
        (from + 400).clamp(from, source.length),
      );
      expect(window, contains('_fitToStops()'));
      expect(window, contains('onExpandedChanged'));
    });

    test('inline keeps its fixed box', () {
      expect(source, contains('_map(scheme, height: 260)'));
    });

    test('the map height is a parameter, not two copies of the widget', () {
      // Duplicating the map would mean two MapControllers and two marker
      // layers to keep in step.
      expect(source, contains('Widget _map(ColorScheme scheme, {double? height})'));
      expect('Widget _map('.allMatches(code), hasLength(1));
    });

    test('expanding requires a centre, so it cannot open on an empty map', () {
      expect(source, contains('if (_expanded && _centre != null)'));
    });

    test('the selection count is shown in both layouts from one source', () {
      // The rep expands the map to pick stops; the count climbing is the
      // feedback that it worked.
      expect(source, contains('Widget _countLabel(ColorScheme scheme)'));
      expect('nearby · '.allMatches(code), hasLength(1),
          reason: 'the label must not be duplicated between layouts');
    });
  });

  group('opens on the current location', () {
    test('asks for the rep position on first frame', () {
      // Without this the planner opened on a search box and no map, which is
      // what made the search feel disconnected from the map.
      expect(source, contains('addPostFrameCallback'));
      expect(source, contains('unawaited(_useCurrentLocation())'));
    });

    test('starts from territory or a safe fallback before locating', () {
      expect(source, contains('final initial = territory ?? kFallbackCenter'));
      expect(source, contains("label: territory == null ? 'Locating you"));
    });
  });

  group('search stays connected to the map', () {
    test('typing is debounced before hitting the geocoder', () {
      // Nominatim asks for at most one request per second.
      expect(source, contains('Duration(milliseconds: 600)'));
      expect(source, contains('_debounce?.cancel()'));
    });

    test('picking a place recentres and reloads what is around it', () {
      expect(source, contains('Future<void> _pickPlace(GeocodeResult result)'));
      expect(source, contains('await _loadNearby()'));
    });

    test('the map moves even when the nearby lookup finds nothing', () {
      // `_loadNearby` fits the camera only on success, so a failed or empty
      // lookup used to leave the map on the previous place while the header
      // named the new one.
      final pick = source.substring(source.indexOf('Future<void> _pickPlace'));
      final body = pick.substring(0, pick.indexOf('await _loadNearby()'));
      expect(body, contains('_fitToStops()'));
    });
  });

  // The Add button lives in the stop callout, which is pinned to the bottom of
  // the map. If the map is unbounded, that bottom edge sits below the fold and
  // the rep has to collapse the map to add the stop they just tapped — which is
  // exactly what the expanded view is meant to avoid.
  group('the day editor bounds the expanded planner', () {
    final sheet =
        File('lib/features/tour_plan/day_editor_sheet.dart').readAsStringSync();

    test('expanded swaps the scroll view for a bounded box', () {
      expect(sheet, contains('if (_mapExpanded && editable && _planningMode == _PlanningMode.map)'));
      expect(sheet, contains('Expanded(child: planner)'));
    });

    test('it listens for the planner expanding', () {
      expect(sheet, contains('onExpandedChanged: (expanded) => setState(() => _mapExpanded = expanded)'));
    });

    test('the planner keeps its state across the re-parent', () {
      // Without a GlobalKey, moving between the two branches rebuilds the
      // planner and the rep loses their centre, stops and selection the moment
      // they expand.
      expect(sheet, contains('final _plannerKey = GlobalKey()'));
      expect(sheet, contains('key: _plannerKey'));
    });

    test('one planner instance serves both branches', () {
      expect('LocationPlanner('.allMatches(sheet), hasLength(1));
    });
  });
}
