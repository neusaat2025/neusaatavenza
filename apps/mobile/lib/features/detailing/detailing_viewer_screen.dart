import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:pdfx/pdfx.dart';
import 'package:video_player/video_player.dart';

import '../../core/api/detailing_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/haptics.dart';

/// What a finished detailing session recorded.
class DetailingViewerResult {
  const DetailingViewerResult({required this.seconds, this.slidesViewed});

  /// Wall-clock time the asset was on screen.
  final int seconds;

  /// Distinct pages reached, for a paged asset.
  final int? slidesViewed;
}

/// Full-screen, distraction-free viewer for one detailing asset.
///
/// This is the part that has never worked. The library read a `url` field
/// `GET /detailing/assets` has never returned, so the open action was hidden
/// behind a null check and never rendered — a rep could time a session against
/// content they could not display. Bytes now come through the authenticated
/// client, because the file endpoint is tenant-private and auth-gated.
class DetailingViewerScreen extends ConsumerStatefulWidget {
  const DetailingViewerScreen({required this.asset, super.key});
  final DetailingAsset asset;

  @override
  ConsumerState<DetailingViewerScreen> createState() => _DetailingViewerScreenState();
}

class _DetailingViewerScreenState extends ConsumerState<DetailingViewerScreen> {
  Timer? _timer;
  int _seconds = 0;
  bool _chromeVisible = true;

  PdfControllerPinch? _pdf;
  VideoPlayerController? _video;
  File? _videoFile;

  /// Highest page reached, reported as `slidesViewed`.
  int _maxPage = 1;
  int _pageCount = 0;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() => _seconds++);
    });
    // A detailing session is shown to a doctor — landscape and full bleed.
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
  }

  @override
  void dispose() {
    _timer?.cancel();
    _pdf?.dispose();
    _video?.dispose();
    // Best-effort cleanup of the temp file the video player needed on disk.
    unawaited(_videoFile?.delete().catchError((_) => File('')));
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    super.dispose();
  }

  void _finish() {
    AppHaptics.light();
    Navigator.of(context).pop(DetailingViewerResult(
      seconds: _seconds,
      // Only meaningful for a paged asset.
      slidesViewed: _pageCount > 0 ? _maxPage : null,
    ));
  }

  String get _elapsed {
    final m = _seconds ~/ 60;
    final s = _seconds % 60;
    return '${m.toString().padLeft(2, '0')}:${s.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final cacheKey = (id: widget.asset.id, version: widget.asset.version);
    final bytes = ref.watch(detailingAssetBytesProvider(cacheKey));

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _finish();
      },
      child: Scaffold(
        backgroundColor: Colors.black,
        body: Stack(
          children: [
            Positioned.fill(
              child: GestureDetector(
                // Tap anywhere to hide the chrome — the doctor should see the
                // content, not the app.
                onTap: () => setState(() => _chromeVisible = !_chromeVisible),
                child: bytes.when(
                  loading: () => const _ViewerMessage(
                    icon: Icons.downloading_outlined,
                    title: 'Loading…',
                    detail: 'Fetching the asset securely.',
                    busy: true,
                  ),
                  error: (e, _) => _ViewerMessage(
                    icon: Icons.cloud_off_outlined,
                    title: "Couldn't load this asset",
                    detail: 'Check your connection and try again.',
                    action: OutlinedButton(
                      onPressed: () =>
                          ref.invalidate(detailingAssetBytesProvider(cacheKey)),
                      child: const Text('Retry'),
                    ),
                  ),
                  data: (data) => _content(data),
                ),
              ),
            ),
            AnimatedOpacity(
              opacity: _chromeVisible ? 1 : 0,
              duration: const Duration(milliseconds: 200),
              child: IgnorePointer(
                ignoring: !_chromeVisible,
                child: _chrome(),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _content(Uint8List data) {
    switch (widget.asset.kind) {
      case DetailingAssetType.pdf:
        _pdf ??= PdfControllerPinch(document: PdfDocument.openData(data));
        return PdfViewPinch(
          controller: _pdf!,
          onDocumentLoaded: (doc) => setState(() => _pageCount = doc.pagesCount),
          onPageChanged: (page) {
            if (page > _maxPage) setState(() => _maxPage = page);
          },
        );

      case DetailingAssetType.image:
        return InteractiveViewer(
          maxScale: 5,
          child: Center(child: Image.memory(data, fit: BoxFit.contain)),
        );

      case DetailingAssetType.video:
        return _VideoContent(
          bytes: data,
          assetId: widget.asset.id,
          onReady: (controller, file) {
            _video = controller;
            _videoFile = file;
          },
        );

      case DetailingAssetType.deck:
      case null:
        // An arbitrary presentation file with no mobile renderer, and the API
        // does not convert it. Saying so beats a viewer that opens blank.
        return _ViewerMessage(
          icon: Icons.slideshow_outlined,
          title: 'Not viewable on mobile',
          detail: '${widget.asset.type.toUpperCase()} assets open on the web console. '
              'You can still record this session.',
        );
    }
  }

  Widget _chrome() {
    return SafeArea(
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(
                horizontal: AppSpacing.sm, vertical: AppSpacing.sm),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [Colors.black.withValues(alpha: 0.75), Colors.transparent],
              ),
            ),
            child: Row(
              children: [
                IconButton(
                  tooltip: 'Finish',
                  icon: const Icon(Icons.close, color: Colors.white),
                  onPressed: _finish,
                ),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(widget.asset.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.bodyMd.copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w600,
                          )),
                      if (_pageCount > 0)
                        Text('Page $_maxPage of $_pageCount',
                            style: AppTextStyles.labelSm.copyWith(
                              color: Colors.white.withValues(alpha: 0.75),
                            )),
                    ],
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.16),
                    borderRadius: BorderRadius.circular(AppRadius.full),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(Icons.timer_outlined, size: 13, color: Colors.white),
                      const SizedBox(width: 4),
                      Text(_elapsed,
                          style: AppTextStyles.labelMd.copyWith(
                            color: Colors.white,
                            fontWeight: FontWeight.w700,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          )),
                    ],
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
              ],
            ),
          ),
          const Spacer(),
          Padding(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: FilledButton.icon(
              onPressed: _finish,
              icon: const Icon(Icons.check, size: 18),
              label: const Text('Finish & record'),
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
                backgroundColor: AppColors.brand500,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Video needs a real file on disk; the player cannot take bytes.
class _VideoContent extends StatefulWidget {
  const _VideoContent({
    required this.bytes,
    required this.assetId,
    required this.onReady,
  });

  final Uint8List bytes;
  final String assetId;
  final void Function(VideoPlayerController, File) onReady;

  @override
  State<_VideoContent> createState() => _VideoContentState();
}

class _VideoContentState extends State<_VideoContent> {
  VideoPlayerController? _controller;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_prepare());
  }

  Future<void> _prepare() async {
    try {
      final dir = await getTemporaryDirectory();
      final file = File('${dir.path}/detailing_${widget.assetId}.mp4');
      await file.writeAsBytes(widget.bytes, flush: true);
      final controller = VideoPlayerController.file(file);
      await controller.initialize();
      if (!mounted) {
        await controller.dispose();
        return;
      }
      widget.onReady(controller, file);
      setState(() => _controller = controller);
      await controller.play();
    } catch (_) {
      if (mounted) setState(() => _error = 'This video could not be played.');
    }
  }

  @override
  void dispose() {
    // Ownership passed to the parent via onReady; it disposes.
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_error != null) {
      return _ViewerMessage(
          icon: Icons.videocam_off_outlined, title: 'Playback failed', detail: _error!);
    }
    final controller = _controller;
    if (controller == null) {
      return const _ViewerMessage(
        icon: Icons.movie_outlined,
        title: 'Preparing video…',
        detail: '',
        busy: true,
      );
    }
    return Center(
      child: AspectRatio(
        aspectRatio: controller.value.aspectRatio == 0 ? 16 / 9 : controller.value.aspectRatio,
        child: Stack(
          alignment: Alignment.bottomCenter,
          children: [
            VideoPlayer(controller),
            VideoProgressIndicator(controller, allowScrubbing: true),
            Center(
              child: IconButton(
                iconSize: 56,
                icon: Icon(
                  controller.value.isPlaying
                      ? Icons.pause_circle_filled
                      : Icons.play_circle_fill,
                  color: Colors.white.withValues(alpha: 0.85),
                ),
                onPressed: () => setState(() {
                  controller.value.isPlaying ? controller.pause() : controller.play();
                }),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ViewerMessage extends StatelessWidget {
  const _ViewerMessage({
    required this.icon,
    required this.title,
    required this.detail,
    this.busy = false,
    this.action,
  });

  final IconData icon;
  final String title;
  final String detail;
  final bool busy;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (busy)
              const CircularProgressIndicator(color: Colors.white)
            else
              Icon(icon, size: 40, color: Colors.white.withValues(alpha: 0.7)),
            const SizedBox(height: AppSpacing.md),
            Text(title,
                textAlign: TextAlign.center,
                style: AppTextStyles.headingSm.copyWith(color: Colors.white)),
            if (detail.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(detail,
                  textAlign: TextAlign.center,
                  style: AppTextStyles.bodySm
                      .copyWith(color: Colors.white.withValues(alpha: 0.7))),
            ],
            if (action != null) ...[
              const SizedBox(height: AppSpacing.md),
              action!,
            ],
          ],
        ),
      ),
    );
  }
}
