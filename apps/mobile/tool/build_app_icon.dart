// Builds every branding asset from the one raw brand logo.
//
// The source is `public/avenza_logo.png` at the repository root: the Neusaat
// Avenza mark on a transparent canvas with wide empty margins. (Until
// 2026-12-05 it was the old MG `logo.jpeg`; the notes below about JPEG white
// removal still apply if a source without alpha is ever used again.)
//
// `logo.jpeg` was a JPEG with no alpha and uneven white margins, so it cannot be
// used directly anywhere:
//
//  * Fed to flutter_launcher_icons it produced an adaptive foreground whose ink
//    reached 37.6% of the canvas radius. Android only guarantees the centre
//    72dp of the 108dp canvas is visible — a radius of 33.3% — so every
//    circular and squircle launcher mask clipped the mark. That is the
//    "zoomed-in and cropped" look.
//  * The foreground was also *opaque*, which makes the `<background>` layer
//    dead weight: the launcher masks a plain white tile, foreground parallax
//    slides a white block against the background, and Android 13+ themed icons
//    have nothing to theme.
//  * In-app it was rendered untrimmed, so the mark sat visibly off-centre
//    inside the drawer and splash chips.
//
// This produces four assets instead, all sharing one trimmed, centred,
// white-removed copy of the mark:
//
//   app_icon.png       legacy launcher icon (pre-API 26) — opaque white plate,
//                      because legacy icons are unmasked and a transparent one
//                      would show the launcher wallpaper through the letters.
//   app_icon_fg.png    adaptive foreground — transparent, safe-zone scaled.
//   app_icon_mono.png  monochrome silhouette for Android 13+ themed icons.
//   logo_mark.png      the mark on its own, for BrandMark / splash / login.
//
// It also writes the Android status-bar icon, `ic_stat_avenza.png`, into each
// drawable density. A status-bar icon keeps only alpha, so it is the mark in
// white on transparent, filling the 24dp box less the 2dp keyline. The
// launcher icons can't stand in: the full one is an opaque square (a white
// block in the status bar), the monochrome layer is half empty (a speck).
//
// Run after changing the logo:
//   dart run tool/build_app_icon.dart && dart run flutter_launcher_icons
import 'dart:io';
import 'dart:math' as math;

import 'package:image/image.dart' as img;

/// Output canvas edge, in px. 1024 is what Play Store artwork wants and gives
/// every mipmap density a clean power-of-two downscale.
const _canvas = 1024;

/// Longest edge of the mark, as a share of the canvas.
///
/// Chosen by measurement, not taste. At 0.62 the mark's ink reached 37.6% of
/// the canvas radius against an adaptive safe radius of 33.3%, so it was
/// clipped. 0.50 brings that to ~30%, which keeps the whole mark inside the
/// 66dp safe circle with room for the foreground parallax launchers apply.
const _logoScale = 0.50;

/// Where the raw brand logo lives, relative to this tool.
const _sourcePath = '../../public/avenza_logo.png';

const _outDir = 'assets/branding';

const _resDir = 'android/app/src/main/res';

/// Status-bar icon edge per density: 24dp.
const _statusDensities = {'mdpi': 24, 'hdpi': 36, 'xhdpi': 48, 'xxhdpi': 72, 'xxxhdpi': 96};

/// Alpha at or below which a pixel is treated as background rather than ink.
const _alphaFloor = 12;

void main() {
  final source = File(_sourcePath);
  if (!source.existsSync()) {
    stderr.writeln('Brand logo not found at ${source.absolute.path}');
    exitCode = 1;
    return;
  }

  final decoded = img.decodeImage(source.readAsBytesSync());
  if (decoded == null) {
    stderr.writeln('Could not decode ${source.path}');
    exitCode = 1;
    return;
  }

  // A source with real transparency is trimmed on alpha alone (after dropping
  // near-invisible edge noise). A source without alpha is a white-background
  // JPEG: trim its white border, turn white into alpha, then trim again —
  // compression noise means its border is *nearly* white, and a few percent of
  // almost-invisible margin would otherwise shrink everything measured below.
  final mark = decoded.hasAlpha
      ? img.trim(_dropFaintAlpha(decoded), mode: img.TrimMode.transparent)
      : img.trim(_whiteToAlpha(img.trim(decoded, mode: img.TrimMode.topLeftColor)), mode: img.TrimMode.transparent);

  // The in-app mark: the artwork alone, tightly cropped and transparent. Every
  // in-app surface pads it itself, so it must arrive with no baked-in margin.
  //
  // Half the launcher canvas: the largest in-app use is the 128dp splash plate,
  // which needs 512px even at 4x density. Shipping the full 1024px cost ~670 KB
  // of APK for detail no screen can show.
  _write('$_outDir/logo_mark.png', _fit(mark, _canvas ~/ 2, 1.0));

  final scaled = _fit(mark, _canvas, _logoScale);

  _write('$_outDir/app_icon_fg.png', scaled);
  _write('$_outDir/app_icon_mono.png', _silhouette(scaled));
  _write('$_outDir/app_icon.png', _onWhite(scaled));

  for (final entry in _statusDensities.entries) {
    _write('$_resDir/drawable-${entry.key}/ic_stat_avenza.png', _statusIcon(mark, entry.value));
  }

  final radius = _inkRadiusFraction(scaled);
  stdout.writeln('Wrote 4 branding assets and the status-bar icon from ${source.path}');
  stdout.writeln('  mark ink radius: ${(radius * 100).toStringAsFixed(1)}% of canvas '
      '(adaptive safe zone is 33.3%)');
  if (radius > 0.333) {
    stderr.writeln('  WARNING: outside the adaptive safe zone — launcher masks will clip it.');
    exitCode = 1;
  }
}

/// Centre [source] on a transparent [canvas]-square, scaled so its longest edge
/// is [scale] of the canvas. Aspect ratio is preserved, so a non-square mark is
/// never stretched.
img.Image _fit(img.Image source, int canvas, double scale) {
  final target = (canvas * scale).round();
  final longest = math.max(source.width, source.height);
  final factor = target / longest;
  final resized = img.copyResize(
    source,
    width: math.max(1, (source.width * factor).round()),
    height: math.max(1, (source.height * factor).round()),
    interpolation: img.Interpolation.cubic,
  );
  final out = img.Image(width: canvas, height: canvas, numChannels: 4);
  return img.compositeImage(
    out,
    resized,
    dstX: ((canvas - resized.width) / 2).round(),
    dstY: ((canvas - resized.height) / 2).round(),
  );
}

/// Replace a white background with transparency.
///
/// `min(r,g,b)` is how much white is mixed into a pixel, so it doubles as the
/// inverse of coverage: pure white becomes fully transparent, a saturated
/// stroke stays fully opaque, and an anti-aliased edge lands in between. The
/// colour is then un-premultiplied so edges keep their hue instead of fading
/// towards grey.
img.Image _whiteToAlpha(img.Image source) {
  final out = img.Image(width: source.width, height: source.height, numChannels: 4);
  for (var y = 0; y < source.height; y++) {
    for (var x = 0; x < source.width; x++) {
      final p = source.getPixel(x, y);
      final white = math.min(p.r, math.min(p.g, p.b)).toDouble();
      final alpha = 255.0 - white;
      // Anything under ~5% opacity is JPEG ringing around the border, not
      // artwork. Left in, it is invisible but still non-zero, so it defeats the
      // alpha trim below and leaves the mark a few percent smaller than the
      // scale asks for.
      if (alpha <= _alphaFloor) {
        out.setPixelRgba(x, y, 0, 0, 0, 0);
        continue;
      }
      final k = alpha / 255.0;
      int unmix(num channel) => ((channel - white) / k).round().clamp(0, 255);
      out.setPixelRgba(x, y, unmix(p.r), unmix(p.g), unmix(p.b), alpha.round());
    }
  }
  return out;
}

/// Clear pixels at or below [_alphaFloor]: invisible, but non-zero alpha
/// would stop the transparent trim from reaching the artwork.
img.Image _dropFaintAlpha(img.Image source) {
  final out = img.Image(width: source.width, height: source.height, numChannels: 4);
  for (var y = 0; y < source.height; y++) {
    for (var x = 0; x < source.width; x++) {
      final p = source.getPixel(x, y);
      if (p.a <= _alphaFloor) {
        out.setPixelRgba(x, y, 0, 0, 0, 0);
      } else {
        out.setPixelRgba(x, y, p.r, p.g, p.b, p.a);
      }
    }
  }
  return out;
}

/// A flat black silhouette at the artwork's own alpha, which is what Android
/// tints for a themed icon. Colour is irrelevant — only alpha survives.
img.Image _silhouette(img.Image source) {
  final out = img.Image(width: source.width, height: source.height, numChannels: 4);
  for (var y = 0; y < source.height; y++) {
    for (var x = 0; x < source.width; x++) {
      out.setPixelRgba(x, y, 0, 0, 0, source.getPixel(x, y).a);
    }
  }
  return out;
}

/// The mark in white on transparent, its longest edge 20 of the 24dp box.
/// Drawn large and averaged down, so thin strokes stay smooth at 24px.
img.Image _statusIcon(img.Image mark, int edge) {
  final large = _fit(mark, edge * 8, 20 / 24);
  final small = img.copyResize(large, width: edge, height: edge, interpolation: img.Interpolation.average);
  final out = img.Image(width: edge, height: edge, numChannels: 4);
  for (final p in small) {
    out.setPixelRgba(p.x, p.y, 255, 255, 255, p.a);
  }
  return out;
}

/// Flatten onto an opaque white plate, for the unmasked legacy icon.
img.Image _onWhite(img.Image source) {
  final out = img.Image(width: source.width, height: source.height)
    ..clear(img.ColorRgb8(255, 255, 255));
  return img.compositeImage(out, source);
}

/// How far the artwork's ink reaches from the centre, as a share of the canvas
/// edge — directly comparable with the adaptive safe radius of 33.3%.
double _inkRadiusFraction(img.Image source) {
  final cx = source.width / 2, cy = source.height / 2;
  var maxR = 0.0;
  for (var y = 0; y < source.height; y++) {
    for (var x = 0; x < source.width; x++) {
      if (source.getPixel(x, y).a < 16) continue;
      final r = math.sqrt(math.pow(x + 0.5 - cx, 2) + math.pow(y + 0.5 - cy, 2));
      if (r > maxR) maxR = r;
    }
  }
  return maxR / source.width;
}

void _write(String path, img.Image image) {
  File(path)
    ..createSync(recursive: true)
    ..writeAsBytesSync(img.encodePng(image));
}
