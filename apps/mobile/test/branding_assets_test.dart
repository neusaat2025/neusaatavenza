// The launcher icon, checked as geometry rather than by eye.
//
// The icon looked "zoomed-in and cropped" beside MG HRMS because it was: the
// adaptive foreground's ink reached 37.6% of the canvas radius, and Android
// only guarantees the centre 72dp of the 108dp canvas survives masking — a
// radius of 33.3%. Every circular and squircle launcher clipped it.
//
// These assert the geometry so a future logo swap that forgets
// `tool/build_app_icon.dart`, or changes `_logoScale`, fails here instead of
// shipping.
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;

/// Android guarantees the centre 72dp of the 108dp adaptive canvas is visible.
/// As a radius that is 36/108 of the canvas edge.
const double kAdaptiveSafeRadius = 72 / 2 / 108;

img.Image load(String path) {
  final file = File(path);
  expect(file.existsSync(), isTrue, reason: '$path is missing — run tool/build_app_icon.dart');
  final image = img.decodeImage(file.readAsBytesSync());
  expect(image, isNotNull, reason: '$path could not be decoded');
  return image!;
}

/// How far visible ink reaches from the centre, as a share of the canvas edge.
double inkRadius(img.Image image) {
  final cx = image.width / 2, cy = image.height / 2;
  var maxR = 0.0;
  for (var y = 0; y < image.height; y++) {
    for (var x = 0; x < image.width; x++) {
      final p = image.getPixel(x, y);
      if (p.a < 16) continue;
      // On an opaque asset, white counts as background rather than ink.
      if (p.r > 244 && p.g > 244 && p.b > 244) continue;
      final r = math.sqrt(math.pow(x + 0.5 - cx, 2) + math.pow(y + 0.5 - cy, 2));
      if (r > maxR) maxR = r;
    }
  }
  return maxR / image.width;
}

/// Bounding box of visible ink, as (left, top, right, bottom) fractions.
({double left, double top, double right, double bottom}) inkBox(img.Image image) {
  var minX = image.width, minY = image.height, maxX = -1, maxY = -1;
  for (var y = 0; y < image.height; y++) {
    for (var x = 0; x < image.width; x++) {
      final p = image.getPixel(x, y);
      if (p.a < 16) continue;
      if (p.r > 244 && p.g > 244 && p.b > 244) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  expect(maxX, greaterThanOrEqualTo(0), reason: 'image has no visible ink at all');
  return (
    left: minX / image.width,
    top: minY / image.height,
    right: (image.width - 1 - maxX) / image.width,
    bottom: (image.height - 1 - maxY) / image.height,
  );
}

const _res = 'android/app/src/main/res';
const _densities = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];

void main() {
  group('adaptive foreground stays inside the safe zone', () {
    for (final density in _densities) {
      test('$density is not clipped by a launcher mask', () {
        final image = load('$_res/drawable-$density/ic_launcher_foreground.png');
        expect(
          inkRadius(image),
          lessThan(kAdaptiveSafeRadius),
          reason: 'ink reaches outside the 72dp safe circle, so circular and '
              'squircle launchers will crop the mark',
        );
      });
    }

    test('leaves margin for the parallax launchers apply to the foreground', () {
      // Right at the limit would still clip once a launcher shifts the layer.
      final image = load('$_res/drawable-xxxhdpi/ic_launcher_foreground.png');
      expect(inkRadius(image), lessThan(kAdaptiveSafeRadius * 0.95));
    });

    test('is not so small the mark looks lost inside the mask', () {
      // The other failure mode: double-padding, which leaves a speck in the
      // middle of a white tile.
      final image = load('$_res/drawable-xxxhdpi/ic_launcher_foreground.png');
      expect(inkRadius(image), greaterThan(0.20));
    });
  });

  group('foreground is a real layer, not an opaque tile', () {
    for (final density in _densities) {
      test('$density has transparency', () {
        // An opaque foreground makes the `<background>` layer dead weight,
        // slides a white block under foreground parallax, and leaves Android
        // 13+ themed icons with nothing to theme.
        expect(load('$_res/drawable-$density/ic_launcher_foreground.png').hasAlpha, isTrue);
      });
    }
  });

  group('the mark is centred', () {
    test('foreground margins match on both axes', () {
      // The raw logo.jpeg has uneven white margins; centring its bounding box
      // rather than its artwork put the mark visibly off-centre in the tile.
      final box = inkBox(load('$_res/drawable-xxxhdpi/ic_launcher_foreground.png'));
      expect((box.left - box.right).abs(), lessThan(0.01));
      expect((box.top - box.bottom).abs(), lessThan(0.01));
    });
  });

  group('every density is generated', () {
    for (final density in _densities) {
      test('$density has a foreground, a monochrome and a legacy icon', () {
        expect(File('$_res/drawable-$density/ic_launcher_foreground.png').existsSync(), isTrue);
        expect(File('$_res/drawable-$density/ic_launcher_monochrome.png').existsSync(), isTrue);
        expect(File('$_res/mipmap-$density/ic_launcher.png').existsSync(), isTrue);
      });
    }

    test('the monochrome layer tracks the foreground', () {
      // Android tints this for themed icons; if it drifts from the foreground
      // the themed icon stops matching the real one.
      final fg = load('$_res/drawable-xxxhdpi/ic_launcher_foreground.png');
      final mono = load('$_res/drawable-xxxhdpi/ic_launcher_monochrome.png');
      expect(mono.width, fg.width);
      expect(inkRadius(mono), closeTo(inkRadius(fg), 0.01));
      expect(mono.hasAlpha, isTrue);
    });
  });

  group('legacy icon', () {
    test('is opaque, because a legacy launcher does not mask it', () {
      // Transparency here would show the launcher wallpaper through the
      // letterforms.
      expect(load('$_res/mipmap-xxxhdpi/ic_launcher.png').hasAlpha, isFalse);
    });

    test('carries the same mark at the same scale as the adaptive foreground', () {
      final legacy = load('$_res/mipmap-xxxhdpi/ic_launcher.png');
      final foreground = load('$_res/drawable-xxxhdpi/ic_launcher_foreground.png');
      expect(inkRadius(legacy), closeTo(inkRadius(foreground), 0.02));
    });
  });

  group('adaptive icon configuration', () {
    test('declares background, foreground and monochrome layers', () {
      final xml = File('$_res/mipmap-anydpi-v26/ic_launcher.xml').readAsStringSync();
      expect(xml, contains('<background'));
      expect(xml, contains('<foreground'));
      // Without this, Android 13+ themed icons fall back to a generic mark.
      expect(xml, contains('<monochrome'));
    });

    test('a round icon exists and is referenced', () {
      // Pixel and several OEM launchers ask for this. Without it Android falls
      // back to the legacy square mipmap and crops it into a circle.
      expect(File('$_res/mipmap-anydpi-v26/ic_launcher_round.xml').existsSync(), isTrue);
      final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
      expect(manifest, contains('android:roundIcon="@mipmap/ic_launcher_round"'));
    });

    test('the foreground inset stays zero, because the asset carries its own padding', () {
      // Insetting a pre-padded asset again double-pads it.
      final xml = File('$_res/mipmap-anydpi-v26/ic_launcher.xml').readAsStringSync();
      expect(xml, contains('android:inset="0%"'));
    });
  });

  group('in-app mark', () {
    test('is transparent and tightly cropped, so layouts control its padding', () {
      final mark = load('assets/branding/logo_mark.png');
      expect(mark.hasAlpha, isTrue);
      final box = inkBox(mark);
      // No baked-in margin on the mark's longest axis — every surface applies
      // `kBrandMarkFill` itself. The *other* axis is necessarily letterboxed:
      // the mark is wider than it is tall and the canvas is square.
      final horizontal = box.left + box.right;
      final vertical = box.top + box.bottom;
      expect(math.min(horizontal, vertical), lessThan(0.01));
    });

    test('is centred on its canvas', () {
      // The raw logo.jpeg's margins are uneven; letterboxing must not inherit
      // that, or the mark sits off-centre in every chip that renders it.
      final box = inkBox(load('assets/branding/logo_mark.png'));
      expect((box.left - box.right).abs(), lessThan(0.01));
      expect((box.top - box.bottom).abs(), lessThan(0.01));
    });

    test('is small enough to ship', () {
      // The largest in-app use is a 128dp splash plate. A 1024px asset cost
      // ~670 KB of APK for detail no screen can render.
      final bytes = File('assets/branding/logo_mark.png').lengthSync();
      expect(bytes, lessThan(400 * 1024));
    });
  });
}
