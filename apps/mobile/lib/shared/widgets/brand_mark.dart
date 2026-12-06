import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../core/branding/tenant_branding.dart';
import '../../core/theme/tokens.dart';

/// The bundled Neusaat Avenza mark, as one asset for every in-app surface.
///
/// `logo.jpeg` is the raw brand file: no alpha, and uneven white margins on
/// each side. Rendering it directly — which the drawer, the login header and
/// the splash all used to do — meant the mark sat visibly off-centre inside its
/// chip and ran edge to edge, because its own baked-in margin was doing the
/// padding rather than the layout. `logo_mark.png` is that file trimmed to the
/// artwork and made transparent by `tool/build_app_icon.dart`.
const String kBrandMarkAsset = 'assets/branding/logo_mark.png';

/// The animated mark (a glow sweeping along the arrow) on a white square, for
/// the splash. Built from `public/avenza_logo_gif.gif`: cropped to a centred
/// square and its background snapped to pure white.
const String kBrandMarkAnimatedAsset = 'assets/branding/logo_animated.gif';

/// Share of a branding chip the mark occupies, edge to edge.
///
/// Derived from the launcher rather than picked: the adaptive icon draws the
/// mark at 54dp inside a 72dp visible tile, which is 75%. Matching it here is
/// what makes the icon in the app drawer, the nav drawer and the splash read as
/// the same size instead of three different ones.
const double kBrandMarkFill = 0.75;

/// The tenant's logo, falling back to its initials on a brand gradient.
///
/// Both the login screen and the navigation drawer used to render only
/// `iconText` on a gradient chip — the uploaded `iconUrl` was never displayed
/// anywhere in the app, so a tenant that had set a logo on web still saw a
/// generic pill on mobile.
///
/// Mirrors web, which renders the image when present and the first three
/// characters of `iconText` otherwise.
class BrandMark extends StatelessWidget {
  const BrandMark({
    required this.branding,
    this.size = 44,
    this.onLight = false,
    super.key,
  });

  final TenantBranding branding;
  final double size;

  /// True when the mark sits on a light surface (the drawer) rather than on
  /// the brand gradient (the login header) — only affects the fallback border.
  final bool onLight;

  @override
  Widget build(BuildContext context) {
    final radius = BorderRadius.circular(size * 0.28);
    final initials = (branding.iconText.isEmpty ? 'NA' : branding.iconText)
        .characters
        .take(3)
        .toString()
        .toUpperCase();

    // With no tenant logo the chip used to render text initials on a
    // gradient. Now that the app ships its own mark, an unbranded tenant gets
    // the real Neusaat Avenza logo instead — which is what puts it in the nav
    // drawer header and the tablet rail, not just on the launcher.
    final usesBundledLogo = branding.iconUrl.isEmpty;

    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        // Both the bundled mark and an uploaded logo are drawn for a light
        // background, so either way the chip needs a white plate.
        color: Colors.white,
        borderRadius: radius,
        border: onLight ? Border.all(color: Theme.of(context).dividerColor) : null,
        boxShadow: AppElevation.level1(Theme.of(context).brightness),
      ),
      clipBehavior: Clip.antiAlias,
      alignment: Alignment.center,
      child: usesBundledLogo
          ? Padding(
              // `logo_mark.png` is trimmed to the artwork, so the inset here is
              // the *only* thing keeping the mark off the chip's rounded
              // corners — the raw jpeg used to supply some of it accidentally.
              padding: EdgeInsets.all(size * (1 - kBrandMarkFill) / 2),
              child: Image.asset(
                kBrandMarkAsset,
                width: size,
                height: size,
                fit: BoxFit.contain,
                // Small chips downscale a 1024px asset hard; without this the
                // mark's thin strokes alias badly on a 36dp drawer chip.
                filterQuality: FilterQuality.medium,
                errorBuilder: (context, _, __) => _InitialsFallback(initials: initials, size: size),
              ),
            )
          : Padding(
              // An uploaded tenant logo gets the same breathing room, so
              // switching a tenant's branding never changes the layout.
              padding: EdgeInsets.all(size * (1 - kBrandMarkFill) / 2),
              child: CachedNetworkImage(
                imageUrl: branding.iconUrl,
                width: size,
                height: size,
                fit: BoxFit.contain,
                // Keep tenant logos on disk between launches. A slow or broken
                // request still shows the bundled mark, so branding never
                // appears as an empty/loading square.
                placeholder: (context, _) => Image.asset(
                  kBrandMarkAsset,
                  width: size,
                  height: size,
                  fit: BoxFit.contain,
                  filterQuality: FilterQuality.medium,
                ),
                errorWidget: (context, _, __) => Image.asset(
                  kBrandMarkAsset,
                  width: size,
                  height: size,
                  fit: BoxFit.contain,
                  filterQuality: FilterQuality.medium,
                ),
              ),
            ),
    );
  }
}

class _InitialsFallback extends StatelessWidget {
  const _InitialsFallback({required this.initials, required this.size});

  final String initials;
  final double size;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: const BoxDecoration(gradient: AppGradients.brand),
      child: SizedBox(
        width: size,
        height: size,
        child: Center(
          child: Text(
            initials,
            style: AppTextStyles.headingMd.copyWith(
              color: Colors.white,
              fontWeight: FontWeight.w800,
              fontSize: size * 0.36,
            ),
          ),
        ),
      ),
    );
  }
}
