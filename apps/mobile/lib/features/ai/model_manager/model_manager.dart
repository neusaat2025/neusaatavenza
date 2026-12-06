import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:background_downloader/background_downloader.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../../../core/rbac/permissions.dart';
import '../ai_messages.dart';
import '../llama_client.dart';
import 'device_profiler.dart';
import 'model_catalog.dart';

enum DownloadStatus { idle, downloading, paused, verifying, ready, failed }

/// What the AI is doing right now, from the point of view of a feature that
/// wants to use it.
///
/// Every AI surface reads this instead of guessing. Before it existed, "the
/// model is downloading", "the model is being hashed", "the model is mmapping"
/// and "the model failed to load" were all indistinguishable from "idle", so a
/// rep who sent a message during any of them saw nothing happen at all.
enum AiPhase {
  /// Nothing downloaded — the rep has not set AI up.
  noModel,

  /// Bytes still arriving.
  downloading,

  /// Downloaded, being hashed against the catalogue.
  verifying,

  /// Verified, being read into memory by llama.cpp.
  loading,

  /// Loaded and able to answer.
  ready,

  /// Present but unusable. [ModelManagerState.error] says why.
  failed,
}

class ModelManagerState {
  const ModelManagerState({
    this.availableModels = kModelCatalog,
    this.downloadedModelIds = const [],
    this.activeModelId,
    this.deviceProfile,
    this.recommendedId,
    this.downloadProgress = const {},
    this.downloadStatus = const {},
    this.lastBenchmark,
    this.error,
    this.phase = AiPhase.noModel,
  });

  final List<ModelEntry> availableModels;
  final List<String> downloadedModelIds;
  final String? activeModelId;
  final DeviceProfile? deviceProfile;
  final String? recommendedId;
  final Map<String, double> downloadProgress;
  final Map<String, DownloadStatus> downloadStatus;
  final BenchmarkResult? lastBenchmark;
  final String? error;
  final AiPhase phase;

  bool get hasAnyModel => downloadedModelIds.isNotEmpty;
  ModelEntry? get activeModel =>
      activeModelId == null ? null : modelById(activeModelId!);

  ModelManagerState copyWith({
    List<ModelEntry>? availableModels,
    List<String>? downloadedModelIds,
    String? activeModelId,
    DeviceProfile? deviceProfile,
    String? recommendedId,
    Map<String, double>? downloadProgress,
    Map<String, DownloadStatus>? downloadStatus,
    BenchmarkResult? lastBenchmark,
    String? error,
    AiPhase? phase,
    bool clearError = false,
    bool clearActive = false,
  }) {
    return ModelManagerState(
      availableModels: availableModels ?? this.availableModels,
      downloadedModelIds: downloadedModelIds ?? this.downloadedModelIds,
      activeModelId: clearActive ? null : (activeModelId ?? this.activeModelId),
      deviceProfile: deviceProfile ?? this.deviceProfile,
      recommendedId: recommendedId ?? this.recommendedId,
      downloadProgress: downloadProgress ?? this.downloadProgress,
      downloadStatus: downloadStatus ?? this.downloadStatus,
      lastBenchmark: lastBenchmark ?? this.lastBenchmark,
      error: clearError ? null : (error ?? this.error),
      phase: phase ?? this.phase,
    );
  }
}

class ModelManager extends AsyncNotifier<ModelManagerState> {
  static const _kActiveModelPref = 'ai.active_model_id';
  static const _kBenchmarkPref = 'ai.benchmark_tps';
  static const _kDismissCountPref = 'ai.setup_dismiss_count';

  Directory? _modelsDir;
  final FlutterSecureStorage _prefs = const FlutterSecureStorage();

  // Live download tasks, keyed by model id — lets us pause/resume/cancel.
  final Map<String, DownloadTask> _activeTasks = {};
  bool _notificationsConfigured = false;
  // Both are memoised in-flight futures, so a second caller awaits the first
  // rather than starting competing work on the same file.
  Future<void>? _hydrating;
  Future<LlamaClient?>? _loading;
  final Set<String> _policyCancelled = {};

  bool get _aiAllowed => ref.read(permissionsProvider).valueOrNull?.canAi() == true;

  /// Wire up the OS download notification (persistent progress bar with
  /// pause/resume/cancel buttons) so a long model download is visible and
  /// controllable even when the app is in the background.
  void _configureNotifications() {
    if (_notificationsConfigured) return;
    _notificationsConfigured = true;
    FileDownloader().configureNotification(
      running: const TaskNotification('Downloading Avenza AI', 'Setting up your assistant — {progress}'),
      paused: const TaskNotification('Download paused', 'Tap resume to continue — {progress}'),
      complete: const TaskNotification('Avenza AI is ready', 'Your assistant is set up on this phone.'),
      error: const TaskNotification('Download failed', 'Avenza AI could not be downloaded. Try again on Wi-Fi.'),
      progressBar: true,
      tapOpensFile: false,
    );
  }

  /// Cheap. Nothing here may hash a file, probe the device or load a model.
  ///
  /// This provider is watched from the dashboard, so everything it awaits is on
  /// the cold-start path for every rep — including the ones who never open an AI
  /// surface. It used to await a SHA-256 of a multi-gigabyte file on the UI
  /// isolate, then a device probe, then an mmap and warm-up of the model itself.
  /// All three now happen later: the profile in [_hydrate] after the first
  /// frame, the hash and the load in [ensureModelLoaded] on first actual use.
  @override
  Future<ModelManagerState> build() async {
    _configureNotifications();
    final docs = await getApplicationDocumentsDirectory();
    _modelsDir = Directory(p.join(docs.path, 'models'));
    if (!await _modelsDir!.exists()) await _modelsDir!.create(recursive: true);

    ref.listen(permissionsProvider, (_, next) {
      if (next.valueOrNull?.canAi() != true) unawaited(disableForPolicy());
    });
    if (!_aiAllowed) {
      unawaited(_cancelPolicyDownloads());
      return const ModelManagerState();
    }

    final downloaded = await _scanDownloaded();
    final active = await _prefs.read(key: _kActiveModelPref);

    var state = ModelManagerState(
      downloadedModelIds: downloaded,
      activeModelId: (active != null && downloaded.contains(active)) ? active : null,
      // "Set up and will answer" — the load itself is lazy, and flips the phase
      // to `loading` while it runs so nothing ever waits on a silent screen.
      phase: downloaded.isEmpty ? AiPhase.noModel : AiPhase.ready,
    );

    // If we have a model downloaded but no active id set, auto-activate it. The
    // recommendation is not known yet, so fall back to the newest file;
    // [_hydrate] corrects this once the profile arrives.
    if (state.activeModelId == null && downloaded.isNotEmpty) {
      state = state.copyWith(activeModelId: downloaded.last);
      await _prefs.write(key: _kActiveModelPref, value: downloaded.last);
    }

    // Both after the return value is settled, so neither is on the cold path.
    unawaited(_hydrate());
    unawaited(_restoreDownloads());
    return state;
  }

  /// The expensive part of what [build] used to do, moved off the startup path.
  ///
  /// Profiles the device and sweeps any model file that has no verification
  /// stamp (an install that predates stamping, or a file left by a crash).
  /// Hashing happens on a background isolate, so a sweep cannot jank the UI.
  /// Memoised, so the sweep runs once — but only once it has actually run.
  /// A bail-out that stayed memoised would leave [ModelManagerState.deviceProfile]
  /// null forever, and `downloadModel` reads its free-storage figure from there.
  Future<void> _hydrate() => _hydrating ??= _doHydrate()
      .catchError((Object _) {})
      .whenComplete(() {
        if (state.value?.deviceProfile == null) _hydrating = null;
      });

  Future<void> _doHydrate() async {
    try {
      final profile = await DeviceProfiler.profile();
      final recommended = DeviceProfiler.recommendModel(profile);
      final current = state.value;
      if (current == null) return;
      state = AsyncData(current.copyWith(
        deviceProfile: profile,
        recommendedId: recommended.id,
      ));

      for (final id in [...current.downloadedModelIds]) {
        final entry = modelById(id);
        if (entry == null) continue;
        if (await _isStamped(entry)) continue;
        if (await _verifyAndStamp(entry)) continue;
        // Corrupt or truncated: drop it rather than let a load fail later.
        await _removeFile(entry);
        final c = state.value;
        if (c == null) return;
        state = AsyncData(c.copyWith(
          downloadedModelIds: c.downloadedModelIds.where((x) => x != id).toList(),
          clearActive: c.activeModelId == id,
        ));
      }
    } catch (e) {
      if (kDebugMode) debugPrint('Model hydrate failed: $e');
    }
  }

  /// Which models are on disk, by filename only.
  ///
  /// Deliberately does not verify — see [build]. A file that is present but not
  /// yet stamped is still reported, and [_hydrate] or [ensureModelLoaded]
  /// settles whether it is genuine before anything tries to run it.
  Future<List<String>> _scanDownloaded() async {
    final dir = _modelsDir!;
    final ids = <String>[];
    await for (final f in dir.list()) {
      if (f is! File || !f.path.endsWith('.gguf')) continue;
      final base = p.basenameWithoutExtension(f.path);
      if (modelById(base) == null) {
        // Orphan from a catalogue entry that no longer exists — it is dead
        // weight of a gigabyte or more, so reclaim it.
        await f.delete();
        continue;
      }
      ids.add(base);
    }
    return ids;
  }

  /// Bring the active model into memory, loading it if this is the first use.
  ///
  /// Every AI feature calls this instead of assuming something already loaded
  /// it at startup. Concurrent callers share one load — the second caller awaits
  /// the first rather than starting a competing mmap of the same file.
  ///
  /// Returns null when there is no usable model, which is the single honest
  /// "AI unavailable" signal.
  Future<LlamaClient?> ensureModelLoaded() async {
    if (!_aiAllowed) return null;
    final client = ref.read(llamaClientProvider);
    if (client.isLoaded) {
      _setPhase(AiPhase.ready);
      return client;
    }
    return _loading ??= _load(client).whenComplete(() => _loading = null);
  }

  Future<LlamaClient?> _load(LlamaClient client) async {
    if (!_aiAllowed) return null;
    final current = state.value;
    final id = current?.activeModelId;
    if (id == null) {
      _setPhase(AiPhase.noModel);
      return null;
    }
    final entry = modelById(id);
    if (entry == null) {
      _setPhase(AiPhase.noModel);
      return null;
    }

    // Verify before the first load only. After a download the stamp is already
    // written, so the steady-state cost here is two stat() calls. When it is
    // not stamped this hashes gigabytes, which is why the phase is published:
    // the rep needs to be told that rather than watch a dead screen.
    if (!await _isStamped(entry)) {
      _setPhase(AiPhase.verifying);
      if (!await _verifyAndStamp(entry)) {
        await _removeFile(entry);
        _fail(id, 'The download was damaged and has been removed. Please download again.');
        return null;
      }
    }

    _setPhase(AiPhase.loading);
    try {
      await client.load(id, p.join(_modelsDir!.path, entry.filename),
          contextSize: entry.contextWindow);
      _setPhase(AiPhase.ready);
      return client;
    } catch (e) {
      // Previously swallowed outside debug builds, so the UI said "Loaded"
      // while the runtime was dead.
      _fail(id, friendlyAiError(e));
      return null;
    }
  }

  void _setPhase(AiPhase phase) {
    final c = state.value;
    if (c == null || c.phase == phase) return;
    state = AsyncData(c.copyWith(phase: phase, clearError: phase != AiPhase.failed));
  }

  void _fail(String modelId, String message) {
    final c = state.value;
    if (c == null) return;
    state = AsyncData(c.copyWith(
      phase: AiPhase.failed,
      error: message,
      downloadStatus: {...c.downloadStatus, modelId: DownloadStatus.failed},
    ));
  }

  /// Let the model go, without forgetting which one is active.
  ///
  /// A loaded model holds one to three gigabytes. Keeping that resident while
  /// the rep is in the camera, the map and the offline queue is what gets the
  /// whole app killed, so it is released whenever the app is backgrounded or
  /// Android reports memory pressure, and reloaded on next use.
  Future<void> releaseModel() async {
    final client = ref.read(llamaClientProvider);
    if (!client.isLoaded) return;
    await client.unload();
    // Still downloaded and still selected — only not resident. The next
    // question reloads it and republishes `loading` while that happens.
    _setPhase(AiPhase.ready);
  }

  Future<void> downloadModel(ModelEntry entry) async {
    if (!_aiAllowed) return;
    // Re-entrancy guard. Two taps produced two DownloadTasks writing the same
    // filename, and the second overwrote `_activeTasks[id]`, so pause and cancel
    // then addressed a task nobody was watching.
    if (_activeTasks.containsKey(entry.id)) return;

    var cur = state.value;
    if (cur == null) return;
    // The profile is no longer fetched at startup, so it may not have landed
    // yet. Without this, `freeStorageGb ?? 0` reads as a full disk and every
    // download is refused.
    if (cur.deviceProfile == null) {
      await _hydrate();
      cur = state.value;
      if (cur == null) return;
    }
    final freeStorage = cur.deviceProfile?.freeStorageGb ?? 0;
    if (freeStorage < entry.sizeGb * 2 + 0.75) {
      state = AsyncData(cur.copyWith(error: 'Not enough free space on your phone for this pack.'));
      return;
    }
    final progress = Map<String, double>.from(cur.downloadProgress)..[entry.id] = 0.0;
    final status = Map<String, DownloadStatus>.from(cur.downloadStatus)
      ..[entry.id] = DownloadStatus.downloading;
    state = AsyncData(cur.copyWith(
      downloadProgress: progress,
      downloadStatus: status,
      phase: AiPhase.downloading,
      clearError: true,
    ));

    final task = DownloadTask(
      taskId: _taskIdFor(entry.id),
      url: entry.downloadUrl,
      filename: entry.filename,
      baseDirectory: BaseDirectory.applicationDocuments,
      directory: 'models',
      updates: Updates.statusAndProgress,
      requiresWiFi: true,
      allowPause: true,
      retries: 2,
    );
    _activeTasks[entry.id] = task;

    // enqueue, not download(). `download()` returns a future that lives in this
    // process only: kill the app mid-download and nothing is left to observe the
    // task, so progress, pause and resume all became no-ops and the next launch
    // started the multi-gigabyte transfer again from zero. Enqueued tasks are
    // tracked in the downloader's own database, and [_onTaskUpdate] picks them
    // back up in [_restoreDownloads] on the next launch.
    final accepted = await FileDownloader().enqueue(task);
    if (!accepted) {
      _activeTasks.remove(entry.id);
      _setStatus(entry.id, DownloadStatus.failed, error: 'The download could not be started.');
    }
  }

  static String _taskIdFor(String modelId) => 'model_$modelId';

  static String? _modelIdFor(Task task) =>
      task.taskId.startsWith('model_') ? task.taskId.substring(6) : null;

  /// Single sink for every download update, whether the task was enqueued in
  /// this process or recovered from a previous one.
  Future<void> _onTaskUpdate(TaskUpdate update) async {
    final id = _modelIdFor(update.task);
    if (id == null) return;
    final entry = modelById(id);
    if (entry == null) return;

    if (update is TaskProgressUpdate) {
      if (!_aiAllowed) return;
      final c = state.value;
      if (c == null) return;
      // Negative values are the package's sentinels for paused/failed/canceled,
      // not real progress — writing them would run the progress bar backwards.
      if (update.progress < 0) return;
      state = AsyncData(c.copyWith(
        downloadProgress: {...c.downloadProgress, id: update.progress},
      ));
      return;
    }

    if (update is! TaskStatusUpdate) return;
    switch (update.status) {
      case TaskStatus.complete:
        _activeTasks.remove(id);
        if (_aiAllowed) await _finishDownload(entry);
      case TaskStatus.paused:
        _setStatus(id, DownloadStatus.paused);
      case TaskStatus.running:
      case TaskStatus.enqueued:
        _activeTasks[id] = update.task as DownloadTask;
        _setStatus(id, DownloadStatus.downloading);
      case TaskStatus.canceled:
        _activeTasks.remove(id);
        if (!_policyCancelled.remove(id)) await _removeFile(entry);
      case TaskStatus.failed:
      case TaskStatus.notFound:
      case TaskStatus.waitingToRetry:
        if (update.status == TaskStatus.waitingToRetry) return;
        _activeTasks.remove(id);
        // A partial file left behind would be picked up as a downloaded model
        // by the next scan and then fail its hash.
        await _removeFile(entry);
        _setStatus(id, DownloadStatus.failed,
            error: 'The download stopped. Check your Wi-Fi and try again.');
    }
  }

  /// Verify, stamp and record a model whose bytes have landed.
  ///
  /// Deliberately does not load it: loading is lazy now, so the rep is not made
  /// to wait through a multi-gigabyte mmap at the moment they are most likely
  /// to leave the screen. The first feature that needs it calls
  /// [ensureModelLoaded].
  Future<void> _finishDownload(ModelEntry entry) async {
    if (!_aiAllowed) return;
    _setPhase(AiPhase.verifying);
    _setStatus(entry.id, DownloadStatus.verifying);
    if (!await _verifyAndStamp(entry)) {
      await _removeFile(entry);
      _fail(entry.id, 'The download was damaged and has been removed. Please download again.');
      return;
    }
    final c = state.value;
    if (c == null) return;
    final activeId = c.activeModelId ?? entry.id;
    await _prefs.write(key: _kActiveModelPref, value: activeId);
    state = AsyncData(c.copyWith(
      downloadedModelIds: {...c.downloadedModelIds, entry.id}.toList(),
      activeModelId: activeId,
      downloadStatus: {...c.downloadStatus, entry.id: DownloadStatus.ready},
      downloadProgress: {...c.downloadProgress, entry.id: 1.0},
    ));

    // Load it now, in the background, so the rep who walks straight into My
    // Agent finds it working instead of waiting through a cold load — and so a
    // model that cannot run on this device says so here, next to the Retry
    // button, rather than at the moment of the first question.
    unawaited(ensureModelLoaded());
  }

  /// Re-attach to downloads that outlived the last process.
  ///
  /// Callbacks, not `FileDownloader().updates`. That stream is a plain
  /// `StreamController` — single-subscription — and the package drops updates
  /// with only a log warning when nothing is listening
  /// (`base_downloader.dart:960,995`). Cancelling its one subscription makes
  /// every later `listen()` throw, so a single provider rebuild silently killed
  /// Dart-side progress for the rest of the process while the native
  /// notification carried on updating: the app sat at 0% through a working
  /// download. `registerCallbacks` writes into `groupStatusCallbacks`, which is
  /// consulted *before* the stream, and is a map assignment — safe to repeat.
  Future<void> _restoreDownloads() async {
    try {
      FileDownloader().registerCallbacks(
        taskStatusCallback: _onTaskUpdate,
        taskProgressCallback: _onTaskUpdate,
      );
      // Deliberately not FileDownloader().start(): it calls trackTasks with
      // markDownloadedComplete, which marks any unfinished task complete when
      // its destination file merely *exists* — and a half-written 2.5 GB model
      // does exist. That fired a bogus `complete`, failed the hash, and deleted
      // the partial download out from under the transfer that was still running.
      await FileDownloader().trackTasks(markDownloadedComplete: false);
      await FileDownloader().resumeFromBackground();
      for (final record in await FileDownloader().database.allRecords()) {
        final task = record.task;
        final id = _modelIdFor(task);
        if (id == null || task is! DownloadTask) continue;
        if (!_aiAllowed) {
          _policyCancelled.add(id);
          await FileDownloader().cancelTaskWithId(task.taskId);
          continue;
        }
        final live = switch (record.status) {
          TaskStatus.running || TaskStatus.enqueued => DownloadStatus.downloading,
          TaskStatus.paused => DownloadStatus.paused,
          _ => null,
        };
        if (live == null) continue;
        _activeTasks[id] = task;
        final c = state.value;
        if (c == null) continue;
        state = AsyncData(c.copyWith(
          downloadStatus: {...c.downloadStatus, id: live},
          downloadProgress: {
            ...c.downloadProgress,
            if (record.progress >= 0) id: record.progress,
          },
        ));
      }
    } catch (e) {
      if (kDebugMode) debugPrint('Download restore failed: $e');
    }
  }

  /// Pause an in-flight download.
  ///
  /// After a restart [_activeTasks] is repopulated by [_restoreDownloads], so
  /// this is no longer the silent no-op it used to be. Falls back to the
  /// downloader's own record when the task is not in the map.
  Future<void> pauseDownload(String modelId) async {
    final task = await _taskFor(modelId);
    if (task == null) return;
    final ok = await FileDownloader().pause(task);
    if (ok) _setStatus(modelId, DownloadStatus.paused);
  }

  /// Resume a paused download.
  Future<void> resumeDownload(String modelId) async {
    if (!_aiAllowed) return;
    final task = await _taskFor(modelId);
    if (task == null) return;
    final ok = await FileDownloader().resume(task);
    if (ok) _setStatus(modelId, DownloadStatus.downloading);
  }

  Future<DownloadTask?> _taskFor(String modelId) async {
    final known = _activeTasks[modelId];
    if (known != null) return known;
    final found = await FileDownloader().taskForId(_taskIdFor(modelId));
    if (found is! DownloadTask) return null;
    _activeTasks[modelId] = found;
    return found;
  }

  /// Cancel an in-flight or paused download and clear its progress.
  Future<void> cancelDownload(String modelId) async {
    final task = _activeTasks[modelId];
    if (task != null) {
      await FileDownloader().cancelTaskWithId(task.taskId);
      _activeTasks.remove(modelId);
    }
    final c = state.value;
    if (c == null) return;
    state = AsyncData(c.copyWith(
      downloadStatus: {...c.downloadStatus}..remove(modelId),
      downloadProgress: {...c.downloadProgress}..remove(modelId),
    ));
  }

  /// Stop active AI safely when the tenant policy changes. Completed model
  /// files are deliberately retained for a later authorized re-enable.
  Future<void> disableForPolicy() async {
    await releaseModel();
    await _cancelPolicyDownloads();
    if (state.value != null) state = const AsyncData(ModelManagerState());
  }

  Future<void> _cancelPolicyDownloads() async {
    for (final entry in kModelCatalog) {
      final task = await _taskFor(entry.id);
      if (task == null) continue;
      _policyCancelled.add(entry.id);
      await FileDownloader().cancelTaskWithId(task.taskId);
      _activeTasks.remove(entry.id);
    }
  }

  void _setStatus(String id, DownloadStatus s, {String? error}) {
    final c = state.value;
    if (c == null) return;
    state = AsyncData(c.copyWith(
      downloadStatus: {...c.downloadStatus, id: s},
      error: error,
    ));
  }

  /// Hash the file and, if it matches, stamp it so no later launch re-hashes it.
  ///
  /// Runs on a background isolate: this reads gigabytes, and doing it on the UI
  /// isolate janked every frame in the app for as long as it took.
  Future<bool> _verifyAndStamp(ModelEntry entry) async {
    if (entry.sha256 == null) return false;
    final file = File(p.join(_modelsDir!.path, entry.filename));
    try {
      if (!await file.exists()) return false;
      final digest = await compute(hashFileSha256, file.path);
      if (digest == null) return false;
      if (digest.toLowerCase() != entry.sha256!.toLowerCase()) return false;
      await _prefs.write(key: _stampKey(entry.id), value: await _stampFor(file));
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Has this exact file already been verified?
  ///
  /// The stamp records size and modification time, so an unchanged file costs
  /// two stat() calls instead of a multi-gigabyte read. Any edit, truncation or
  /// partial re-download moves one of the two and forces a real re-hash.
  Future<bool> _isStamped(ModelEntry entry) async {
    try {
      final file = File(p.join(_modelsDir!.path, entry.filename));
      if (!await file.exists()) return false;
      final stored = await _prefs.read(key: _stampKey(entry.id));
      return stored != null && stored == await _stampFor(file);
    } catch (_) {
      return false;
    }
  }

  static String _stampKey(String modelId) => 'ai.verified.$modelId';

  Future<String> _stampFor(File file) async {
    final stat = await file.stat();
    return '${stat.size}:${stat.modified.millisecondsSinceEpoch}';
  }

  Future<void> _removeFile(ModelEntry entry) async {
    final file = File(p.join(_modelsDir!.path, entry.filename));
    if (await file.exists()) await file.delete();
    // Drop the stamp with the file. A later download writes to the same path,
    // and a stale stamp whose size and mtime happened to match would let an
    // unverified file straight through.
    await _prefs.delete(key: _stampKey(entry.id));
  }

  Future<void> deleteModel(String modelId) async {
    final entry = modelById(modelId);
    if (entry == null) return;
    await _removeFile(entry);
    final c = state.value;
    if (c == null) return;
    final isActive = c.activeModelId == modelId;
    if (isActive) {
      await ref.read(llamaClientProvider).unload();
      await _prefs.delete(key: _kActiveModelPref);
    }
    state = AsyncData(c.copyWith(
      downloadedModelIds: c.downloadedModelIds.where((id) => id != modelId).toList(),
      clearActive: isActive,
      downloadStatus: {...c.downloadStatus}..remove(modelId),
      downloadProgress: {...c.downloadProgress}..remove(modelId),
    ));
  }

  /// Switch which model AI features use.
  ///
  /// Only unloads. The replacement is brought in by [ensureModelLoaded] on next
  /// use, so switching returns immediately instead of blocking the settings
  /// screen through a multi-gigabyte load the rep may not be about to need.
  Future<void> setActiveModel(String modelId) async {
    if (modelById(modelId) == null) return;
    final c = state.value;
    if (c == null) return;
    if (!c.downloadedModelIds.contains(modelId)) return;
    if (c.activeModelId == modelId) return;
    await ref.read(llamaClientProvider).unload();
    await _prefs.write(key: _kActiveModelPref, value: modelId);
    state = AsyncData(c.copyWith(activeModelId: modelId));
  }

  Future<Duration> estimatedDownloadTime(ModelEntry entry) async {
    // 100 KB ping to HF CDN to estimate bandwidth.
    try {
      final sw = Stopwatch()..start();
      final uri = Uri.parse(entry.downloadUrl);
      final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
      final req = await client.getUrl(uri);
      req.headers.set('Range', 'bytes=0-102399');
      final resp = await req.close();
      var bytes = 0;
      await for (final chunk in resp) {
        bytes += chunk.length;
        if (bytes >= 100 * 1024) break;
      }
      sw.stop();
      client.close(force: true);
      if (bytes < 1024 || sw.elapsedMilliseconds <= 0) {
        return Duration(seconds: (entry.sizeGb * 600).toInt());
      }
      final bytesPerSec = bytes * 1000 / sw.elapsedMilliseconds;
      final totalBytes = entry.sizeGb * 1024 * 1024 * 1024;
      final seconds = (totalBytes / bytesPerSec).clamp(10, 24 * 3600).toInt();
      return Duration(seconds: seconds);
    } catch (_) {
      return Duration(seconds: (entry.sizeGb * 600).toInt());
    }
  }

  Future<BenchmarkResult?> runBenchmark() async {
    final client = await ensureModelLoaded();
    if (client == null) return null;
    try {
      final r = await client.benchmark();
      await _prefs.write(key: _kBenchmarkPref, value: r.tokensPerSecond.toString());
      final c = state.value;
      if (c != null) state = AsyncData(c.copyWith(lastBenchmark: r));
      return r;
    } catch (_) {
      return null;
    }
  }

  Future<int> aiSetupDismissCount() async {
    final v = await _prefs.read(key: _kDismissCountPref);
    return int.tryParse(v ?? '0') ?? 0;
  }

  Future<void> recordAiSetupDismiss() async {
    final n = await aiSetupDismissCount() + 1;
    await _prefs.write(key: _kDismissCountPref, value: n.toString());
  }

  /// Total bytes consumed by downloaded .gguf files.
  Future<int> storageUsedBytes() async {
    if (_modelsDir == null) return 0;
    var total = 0;
    await for (final f in _modelsDir!.list()) {
      if (f is File) total += await f.length();
    }
    return total;
  }
}

/// SHA-256 of a file, streamed.
///
/// Top-level and self-contained so it can be handed to [compute] — the whole
/// point is that a multi-gigabyte read happens on a background isolate and
/// never touches the frame budget. Returns null rather than throwing, because
/// the only interesting answer to the caller is "does this match".
Future<String?> hashFileSha256(String path) async {
  try {
    final digest = await sha256.bind(File(path).openRead()).first;
    return digest.toString();
  } catch (_) {
    return null;
  }
}

final modelManagerProvider =
    AsyncNotifierProvider<ModelManager, ModelManagerState>(ModelManager.new);

/// Convenience: emits a `String?` containing the active model id (or null).
final activeModelIdProvider = Provider<String?>((ref) {
  return ref.watch(modelManagerProvider).valueOrNull?.activeModelId;
});

String prettyBytes(int bytes) {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  var i = 0;
  var v = bytes.toDouble();
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return '${v.toStringAsFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${units[i]}';
}

/// JSON encoder used by services when they need to embed structured data
/// in a model prompt.
String jsonForPrompt(Object? value) {
  try {
    return const JsonEncoder().convert(value);
  } catch (_) {
    return '{}';
  }
}
