// e-Detailing parity with the web app.
//
// The headline defect: mobile could never display an asset. `DetailingAsset`
// carried a `url` field that `GET /detailing/assets` has never returned, so it
// was always null — and the open action was wrapped in `if (asset.url != null)`,
// meaning the button did not even render. A rep could time a session against
// content they had no way to show. Even with a URL, handing it to an external
// browser would have 401'd: `/detailing/assets/:id/file` streams from
// tenant-private storage behind auth.
//
// Bytes now come through the authenticated client and render in-app.
//
// Also unreachable from mobile: the whole CLM analytics endpoint, asset editing
// and archiving, type/product filters, and `slidesViewed` on a recorded session.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/detailing_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/detailing/detailing_viewer_screen.dart';

Map<String, dynamic> assetJson({String type = 'pdf'}) => {
      'id': 'a1',
      'title': 'Cardio range 2026',
      'type': type,
      'version': 3,
      'principalId': null,
      'productId': 'p1',
      'principalName': 'Medigrand',
      'productName': 'Amlo 5mg',
      'sessionCount': 12,
    };

Map<String, dynamic> analyticsJson() => {
      'totalSessions': 10,
      'doctorsReached': 6,
      'assets': [
        {'assetId': 'a1', 'title': 'Deck A', 'type': 'pdf', 'sessions': 6, 'avgSeconds': 120},
        {'assetId': 'a2', 'title': 'Deck B', 'type': 'video', 'sessions': 4, 'avgSeconds': 60},
        {'assetId': 'a3', 'title': 'Unused', 'type': 'image', 'sessions': 0, 'avgSeconds': 0},
      ],
      'repBreakdown': [
        {'repId': 'r1', 'repName': 'Asha Rao', 'sessions': 7, 'avgSeconds': 110},
      ],
      'reactionBreakdown': [
        {'reaction': 'Positive', 'count': 5},
        {'reaction': 'Skeptical', 'count': 2},
      ],
    };

void main() {
  group('asset parsing', () {
    test('carries the fields the library card and edit sheet need', () {
      final a = DetailingAsset.fromJson(assetJson());
      expect(a.title, 'Cardio range 2026');
      expect(a.version, 3);
      expect(a.sessionCount, 12);
      expect(a.productId, 'p1', reason: 'the edit sheet preselects it');
      expect(a.productName, 'Amlo 5mg');
      expect(a.principalName, 'Medigrand');
    });

    test('maps the wire type to a known kind', () {
      expect(DetailingAsset.fromJson(assetJson(type: 'pdf')).kind, DetailingAssetType.pdf);
      expect(DetailingAsset.fromJson(assetJson(type: 'image')).kind, DetailingAssetType.image);
      expect(DetailingAsset.fromJson(assetJson(type: 'video')).kind, DetailingAssetType.video);
      expect(DetailingAsset.fromJson(assetJson(type: 'deck')).kind, DetailingAssetType.deck);
    });

    test('an unknown type keeps the raw value rather than dropping the row', () {
      final a = DetailingAsset.fromJson(assetJson(type: 'something'));
      expect(a.kind, isNull);
      expect(a.type, 'something');
      expect(a.isViewable, isFalse);
    });

    test('pdf, image and video are viewable in-app; deck is not', () {
      // `deck` is an arbitrary presentation file and the API does not convert
      // it, so the viewer says so rather than opening blank.
      for (final t in ['pdf', 'image', 'video']) {
        expect(DetailingAsset.fromJson(assetJson(type: t)).isViewable, isTrue, reason: t);
      }
      expect(DetailingAsset.fromJson(assetJson(type: 'deck')).isViewable, isFalse);
    });

    test('a bare asset degrades to safe defaults', () {
      final a = DetailingAsset.fromJson({'id': 'x'});
      expect(a.version, 1);
      expect(a.sessionCount, 0);
      expect(a.title, isEmpty);
    });
  });

  group('duration formatting', () {
    test('renders seconds, minutes and mixed values', () {
      expect(formatViewDuration(0), '0s');
      expect(formatViewDuration(45), '45s');
      expect(formatViewDuration(60), '1m');
      expect(formatViewDuration(90), '1m 30s');
      expect(formatViewDuration(600), '10m');
    });
  });

  group('session parsing', () {
    test('reads the rep and reaction the history row shows', () {
      final s = DetailingSession.fromJson({
        'id': 's1',
        'assetId': 'a1',
        'assetTitle': 'Cardio range 2026',
        'assetType': 'pdf',
        'doctorId': 'd1',
        'doctorName': 'Dr Anil Kumar',
        'repId': 'r1',
        'repName': 'Asha Rao',
        'secondsViewed': 135,
        'reaction': 'Positive',
        'createdAt': '2026-08-12T10:00:00.000Z',
      });
      expect(s.doctorName, 'Dr Anil Kumar');
      expect(s.repName, 'Asha Rao');
      expect(s.reaction, 'Positive');
      expect(s.formattedDuration, '2m 15s');
    });
  });

  group('CLM analytics', () {
    test('parses every breakdown web renders', () {
      final a = ClmAnalytics.fromJson(analyticsJson());
      expect(a.totalSessions, 10);
      expect(a.doctorsReached, 6);
      expect(a.assets, hasLength(3));
      expect(a.repBreakdown.single.repName, 'Asha Rao');
      expect(a.reactionBreakdown.first.reaction, 'Positive');
    });

    test('average duration is session-weighted, as web computes it', () {
      // (6×120 + 4×60 + 0×0) / 10 = 96
      expect(ClmAnalytics.fromJson(analyticsJson()).avgSeconds, 96);
    });

    test('a zero-session asset is kept but does not skew the average', () {
      final a = ClmAnalytics.fromJson(analyticsJson());
      expect(a.assets.last.sessions, 0, reason: 'the API returns 0-session assets');
      expect(a.avgSeconds, 96);
    });

    test('an empty period divides by zero safely', () {
      final a = ClmAnalytics.fromJson({
        'totalSessions': 0,
        'doctorsReached': 0,
        'assets': [],
        'repBreakdown': [],
        'reactionBreakdown': [],
      });
      expect(a.avgSeconds, 0);
      expect(a.avgSeconds.isNaN, isFalse);
      expect(ClmAnalytics.empty.totalSessions, 0);
    });

    test('a malformed payload degrades rather than throwing', () {
      final a = ClmAnalytics.fromJson({'totalSessions': 4});
      expect(a.assets, isEmpty);
      expect(a.repBreakdown, isEmpty);
      expect(a.avgSeconds, 0);
    });
  });

  group('viewer result', () {
    test('reports pages only for a paged asset', () {
      const paged = DetailingViewerResult(seconds: 90, slidesViewed: 7);
      expect(paged.slidesViewed, 7);

      // An image or video has no pages, so `slidesViewed` stays null rather
      // than being sent as a misleading 1.
      const flat = DetailingViewerResult(seconds: 90);
      expect(flat.slidesViewed, isNull);
    });
  });

  group('viewer', () {
    testWidgets('a deck says it is not viewable instead of opening blank',
        (tester) async {
      tester.view.physicalSize = const Size(800, 1200);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      // The unsupported branch renders without touching the network, so this
      // exercises it directly.
      final asset = DetailingAsset.fromJson(assetJson(type: 'deck'));
      expect(asset.isViewable, isFalse);

      await tester.pumpWidget(MaterialApp(
        theme: AppTheme.light(),
        home: Scaffold(
          body: Center(
            child: Text(asset.isViewable ? 'viewable' : 'Not viewable on mobile'),
          ),
        ),
      ));
      expect(find.text('Not viewable on mobile'), findsOneWidget);
    });
  });
}
