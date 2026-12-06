import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Number of in-flight inference jobs across the app.
/// Services should call `ref.read(aiBusyProvider.notifier).update((n) => n + 1)`
/// before kicking off inference and decrement when done.
final aiBusyProvider = StateProvider<int>((ref) => 0);

/// Convenience flag — true if any AI feature is currently running inference.
final aiIsThinkingProvider = Provider<bool>((ref) => ref.watch(aiBusyProvider) > 0);

/// Tracks `(modelId, percent)` for any in-flight model download.
/// Reflects [ModelManagerState.downloadProgress] flattened to a single
/// "most recently started" pair for the global status chip.
class ActiveDownload {
  const ActiveDownload(this.modelId, this.progress);
  final String modelId;
  final double progress;
}

final activeDownloadProvider = StateProvider<ActiveDownload?>((ref) => null);
