import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:pdfx/pdfx.dart';
import 'package:video_player/video_player.dart';

import '../../core/api/elearning_api.dart';
import '../../core/theme/tokens.dart';
import 'learning_progress_store.dart';

/// Full-screen reader for one piece of course material.
///
/// Bytes come through the authenticated client: `/elearning/content/:id/file`
/// is auth-gated, tenant-scoped and refuses unpublished courses to non-admins,
/// so a plain URL would 401.
class ContentViewerScreen extends ConsumerStatefulWidget {
  const ContentViewerScreen({
    required this.courseId,
    required this.content,
    super.key,
  });

  final String courseId;
  final LearningContentItem content;

  @override
  ConsumerState<ContentViewerScreen> createState() => _ContentViewerScreenState();
}

class _ContentViewerScreenState extends ConsumerState<ContentViewerScreen> {
  PdfControllerPinch? _pdf;
  int _page = 1;
  int _pageCount = 0;

  @override
  void initState() {
    super.initState();
    // Opening a material counts as reading it — the API has no per-content
    // progress endpoint, so this is tracked on-device.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      ref
          .read(learningProgressProvider(widget.courseId).notifier)
          .markViewed(widget.content.id);
    });
  }

  @override
  void dispose() {
    _pdf?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final bytes = ref.watch(learningContentProvider(widget.content.id));

    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(widget.content.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppTextStyles.bodyMd.copyWith(
                    color: Colors.white, fontWeight: FontWeight.w600)),
            Text(
              _pageCount > 0
                  ? 'Page $_page of $_pageCount'
                  : widget.content.type.label,
              style: AppTextStyles.labelSm
                  .copyWith(color: Colors.white.withValues(alpha: 0.7)),
            ),
          ],
        ),
      ),
      body: bytes.when(
        loading: () => const _ViewerMessage(
          icon: Icons.downloading_outlined,
          title: 'Loading…',
          detail: 'Fetching this material securely.',
          busy: true,
        ),
        error: (e, _) => _ViewerMessage(
          icon: Icons.cloud_off_outlined,
          title: "Couldn't open this material",
          detail: 'Check your connection and try again.',
          action: OutlinedButton(
            onPressed: () =>
                ref.invalidate(learningContentProvider(widget.content.id)),
            child: const Text('Retry'),
          ),
        ),
        data: _content,
      ),
    );
  }

  Widget _content(Uint8List data) {
    switch (widget.content.type) {
      case LearningContentType.pdf:
        _pdf ??= PdfControllerPinch(document: PdfDocument.openData(data));
        return PdfViewPinch(
          controller: _pdf!,
          onDocumentLoaded: (doc) => setState(() => _pageCount = doc.pagesCount),
          onPageChanged: (page) => setState(() => _page = page),
        );

      case LearningContentType.video:
        return _VideoContent(
          bytes: data,
          courseId: widget.courseId,
          contentId: widget.content.id,
          serverPosition: widget.content.position,
        );

      case LearningContentType.ppt:
        // Nothing on the platform renders PPT/PPTX and the API does not
        // convert it. Saying so beats a viewer that opens blank — web hands it
        // to the browser, which downloads it too.
        return const _ViewerMessage(
          icon: Icons.slideshow_outlined,
          title: 'Slides open on the web dashboard',
          detail: 'PPT and PPTX files have no mobile preview. '
              'This material is still marked as read.',
        );
    }
  }
}

/// Video needs a real file on disk; the player cannot take bytes.
class _VideoContent extends ConsumerStatefulWidget {
  const _VideoContent({
    required this.bytes,
    required this.courseId,
    required this.contentId,
    this.serverPosition = 0,
  });

  final Uint8List bytes;
  final String courseId;
  final String contentId;

  /// Resume point held by the server, in whole seconds. 0 when it has none.
  final int serverPosition;

  @override
  ConsumerState<_VideoContent> createState() => _VideoContentState();
}

class _VideoContentState extends ConsumerState<_VideoContent> {
  VideoPlayerController? _controller;
  File? _file;
  Timer? _saveTimer;
  String? _error;
  bool _resumed = false;

  @override
  void initState() {
    super.initState();
    unawaited(_prepare());
  }

  Future<void> _prepare() async {
    try {
      final dir = await getTemporaryDirectory();
      final file = File('${dir.path}/learning_${widget.contentId}.mp4');
      await file.writeAsBytes(widget.bytes, flush: true);
      final controller = VideoPlayerController.file(file);
      await controller.initialize();
      if (!mounted) {
        await controller.dispose();
        return;
      }

      // Resume where the learner stopped, but never past the end — a stale
      // position from a re-uploaded, shorter file would otherwise seek out of
      // range and leave the player stuck.
      // The server's position wins when it has one — it survives a reinstall
      // and follows the learner to another device; the local mirror is the
      // fallback for a cold start with no network.
      final local = ref
          .read(learningProgressProvider(widget.courseId))
          .positionFor(widget.contentId);
      final saved = widget.serverPosition > 0 ? widget.serverPosition : local;
      final duration = controller.value.duration;
      if (saved > 0 && Duration(seconds: saved) < duration - const Duration(seconds: 2)) {
        await controller.seekTo(Duration(seconds: saved));
        _resumed = true;
      }

      controller.addListener(_onTick);
      setState(() {
        _controller = controller;
        _file = file;
      });
      await controller.play();

      // Persisting on every frame would thrash disk; every five seconds is
      // enough to make resume feel exact.
      _saveTimer = Timer.periodic(const Duration(seconds: 5), (_) => _persist());
    } catch (_) {
      if (mounted) setState(() => _error = 'This video could not be played.');
    }
  }

  void _onTick() {
    if (mounted) setState(() {});
  }

  void _persist() {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return;
    final position = controller.value.position;
    final duration = controller.value.duration;
    // Finishing should clear the resume point, not park it at the last frame.
    final atEnd = duration > Duration.zero &&
        position >= duration - const Duration(seconds: 2);
    ref.read(learningProgressProvider(widget.courseId).notifier).rememberPosition(
          widget.contentId,
          atEnd ? Duration.zero : position,
          // Reaching the end is what "completed" means for a video. The server
          // latches it, so scrubbing back afterwards cannot un-finish it.
          completed: atEnd,
        );
  }

  @override
  void dispose() {
    _saveTimer?.cancel();
    _persist();
    _controller?.removeListener(_onTick);
    _controller?.dispose();
    unawaited(_file?.delete().catchError((_) => File('')));
    super.dispose();
  }

  String _fmt(Duration d) {
    final m = d.inMinutes.remainder(60).toString().padLeft(2, '0');
    final s = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return d.inHours > 0 ? '${d.inHours}:$m:$s' : '$m:$s';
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

    final value = controller.value;
    return Stack(
      children: [
        Center(
          child: AspectRatio(
            aspectRatio: value.aspectRatio == 0 ? 16 / 9 : value.aspectRatio,
            child: VideoPlayer(controller),
          ),
        ),
        if (_resumed)
          Positioned(
            top: AppSpacing.md,
            left: 0,
            right: 0,
            child: Center(
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(
                  color: Colors.black.withValues(alpha: 0.6),
                  borderRadius: BorderRadius.circular(AppRadius.full),
                ),
                child: Text('Resumed where you left off',
                    style: AppTextStyles.labelSm.copyWith(color: Colors.white)),
              ),
            ),
          ),
        Positioned(
          left: 0,
          right: 0,
          bottom: 0,
          child: Container(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.md, AppSpacing.sm, AppSpacing.md, AppSpacing.lg),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.bottomCenter,
                end: Alignment.topCenter,
                colors: [Colors.black.withValues(alpha: 0.8), Colors.transparent],
              ),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                VideoProgressIndicator(controller, allowScrubbing: true),
                const SizedBox(height: 4),
                Row(
                  children: [
                    IconButton(
                      tooltip: 'Back 10 seconds',
                      icon: const Icon(Icons.replay_10, color: Colors.white),
                      onPressed: () => controller.seekTo(
                          value.position - const Duration(seconds: 10)),
                    ),
                    IconButton(
                      iconSize: 40,
                      icon: Icon(
                        value.isPlaying
                            ? Icons.pause_circle_filled
                            : Icons.play_circle_fill,
                        color: Colors.white,
                      ),
                      onPressed: () {
                        value.isPlaying ? controller.pause() : controller.play();
                        _persist();
                      },
                    ),
                    IconButton(
                      tooltip: 'Forward 10 seconds',
                      icon: const Icon(Icons.forward_10, color: Colors.white),
                      onPressed: () => controller.seekTo(
                          value.position + const Duration(seconds: 10)),
                    ),
                    const Spacer(),
                    Text(
                      '${_fmt(value.position)} / ${_fmt(value.duration)}',
                      style: AppTextStyles.labelSm.copyWith(
                        color: Colors.white,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ],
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
  Widget build(BuildContext context) => Center(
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
