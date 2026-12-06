library;

enum ModelTier {
  light,
  balanced,
  powerful;

  /// The pack name a user sees. Deliberately says nothing about the engine,
  /// its size in parameters or what it needs — see [ModelEntry.name].
  String get label => switch (this) {
        ModelTier.light => 'Lite',
        ModelTier.balanced => 'Plus',
        ModelTier.powerful => 'Pro',
      };
}

class ModelEntry {
  const ModelEntry({
    required this.id,
    required this.name,
    required this.description,
    required this.sizeGb,
    required this.ramRequiredGb,
    required this.contextWindow,
    required this.tier,
    required this.downloadUrl,
    this.sha256,
  });

  /// Internal only — the on-disk file name and the stored "active" key. Never
  /// displayed, and **never renamed**: the orphan sweep in `model_manager`
  /// deletes any downloaded file whose id is not in this catalogue.
  final String id;

  /// What the user sees: "Avenza AI Plus". Which engine sits underneath is not
  /// something a rep needs, and naming it tells competitors exactly what we use.
  final String name;
  final String description;
  final double sizeGb;
  final double ramRequiredGb;
  final int contextWindow;
  final ModelTier tier;
  final String downloadUrl;
  final String? sha256;

  String get filename => '$id.gguf';
}

/// Ordered most to least capable. The device profiler takes the **first entry
/// that fits**, which now means the fastest adequate model rather than the
/// strongest one that happens to fit in RAM.
///
/// Qwen3 4B was removed. It is 2.5 GB — past the size an app can reasonably
/// ask an Indian field rep to download, on a phone whose storage is the real
/// constraint — and its 4.5 GB RAM requirement excluded the target hardware
/// anyway. Decode is memory-bandwidth-bound, so a 4B model on a CPU is slow
/// even where it fits: fitting in memory and being usable are different tests.
///
/// A device that already downloaded it loses the file on next launch — the
/// orphan sweep in `model_manager` deletes GGUFs with no catalogue entry. That
/// is the intended outcome here: it reclaims 2.5 GB and moves the device onto
/// a model it can actually run.
///
/// Download URLs are pinned to a **commit SHA**, never `resolve/main`. Each
/// [ModelEntry.sha256] is the hash of one specific file, so a mutable ref meant
/// that any upstream re-upload — a requant, a metadata fix — would start failing
/// verification on every device at once. Because the file is deleted when its
/// hash does not match, that presented as an unbreakable download-and-delete
/// loop with no way to recover from inside the app.
///
/// To move to a newer build: fetch the new revision and its LFS oid together
/// (`POST https://huggingface.co/api/models/<repo>/paths-info/<rev>`) and update
/// the URL and [ModelEntry.sha256] in the same commit.
const List<ModelEntry> kModelCatalog = [
  ModelEntry(
    id: 'qwen3-1.7b-q4',
    name: 'Avenza AI Plus',
    description: 'Best answers. For phones with more memory.',
    sizeGb: 1.3,
    ramRequiredGb: 2.6,
    contextWindow: 4096,
    tier: ModelTier.balanced,
    downloadUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3-1.7B-GGUF/resolve/dcb19155b962dbb6389f4691a982043a8e651022/Qwen_Qwen3-1.7B-Q4_K_M.gguf',
    sha256: '72c5c3cb38fa32d5256e2fe30d03e7a64c6c79e668ad84057e3bd66e250b24fb',
  ),
  ModelEntry(
    id: 'qwen3-0.6b-q4',
    name: 'Avenza AI Lite',
    description: 'Quick and light. Works on most phones.',
    sizeGb: 0.5,
    ramRequiredGb: 1.2,
    contextWindow: 2048,
    tier: ModelTier.light,
    downloadUrl: 'https://huggingface.co/bartowski/Qwen_Qwen3-0.6B-GGUF/resolve/60b85c0e3d8fe0f6474f406922a26d12aca4550d/Qwen_Qwen3-0.6B-Q4_K_M.gguf',
    sha256: '9acfc1e001311f34b4252001b626f2e466d592a42065f66571bff3790d4e1b14',
  ),
];

ModelEntry? modelById(String id) {
  for (final model in kModelCatalog) {
    if (model.id == id) return model;
  }
  return null;
}
