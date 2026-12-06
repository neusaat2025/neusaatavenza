import 'package:flutter/material.dart';

/// WhatsApp's actual brand mark, at whatever size the caller needs.
///
/// Every share affordance used to carry `Icons.chat` tinted `#25D366` — a
/// generic speech bubble in WhatsApp's green, recognisable only if you already
/// knew what it meant. This renders the real logo asset instead, so a rep
/// scanning a list of orders can tell at a glance which button opens WhatsApp.
class WhatsAppMark extends StatelessWidget {
  const WhatsAppMark({this.size = 20, this.color = brandGreen, super.key});

  /// WhatsApp's own green. Kept here so callers tinting text or a border to
  /// match do not each carry their own copy of the hex.
  static const Color brandGreen = Color(0xFF25D366);

  static const String _asset = 'assets/whatsappicon/WhatsApp.svg.webp';

  final double size;

  /// [brandGreen] renders the logo in its own colours, unaltered — this is
  /// what every caller in this app actually wants, including on the
  /// WhatsApp-green "Update all" button: the asset's own bubble blends into a
  /// same-coloured background and its white handset already reads correctly
  /// against it, with nothing to tint.
  ///
  /// Any other value collapses the whole two-tone mark to a flat silhouette
  /// in that colour, because the asset has no transparent cutout for the
  /// handset to tint selectively — it is a white shape drawn on top of an
  /// opaque green one. That flattening was tried for the button above and
  /// looked like a blank white disc, not a WhatsApp icon; kept here only as a
  /// general capability for a surface where [brandGreen] itself would be the
  /// wrong colour.
  final Color color;

  @override
  Widget build(BuildContext context) => Semantics(
        label: 'WhatsApp',
        child: SizedBox.square(
          dimension: size,
          child: color == brandGreen
              ? Image.asset(_asset, fit: BoxFit.contain)
              : ColorFiltered(
                  colorFilter: ColorFilter.mode(color, BlendMode.srcIn),
                  child: Image.asset(_asset, fit: BoxFit.contain),
                ),
        ),
      );
}
