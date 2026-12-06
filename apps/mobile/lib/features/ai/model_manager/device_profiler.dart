import 'dart:io';

import 'package:flutter/services.dart';

import 'model_catalog.dart';

class DeviceProfile {
  const DeviceProfile({
    required this.totalRamGb,
    required this.availableRamGb,
    required this.cpuCores,
    required this.freeStorageGb,
    required this.batteryPercent,
    required this.thermalStatus,
  });

  final double totalRamGb;
  final double availableRamGb;
  final int cpuCores;
  final double freeStorageGb;
  final int batteryPercent;
  final int thermalStatus;

  bool get thermallyLimited => thermalStatus >= 4;

  Map<String, dynamic> toJson() => {
        'totalRamGb': totalRamGb,
        'availableRamGb': availableRamGb,
        'cpuCores': cpuCores,
        'freeStorageGb': freeStorageGb,
        'batteryPercent': batteryPercent,
        'thermalStatus': thermalStatus,
      };
}

class DeviceProfiler {
  static const _channel = MethodChannel('com.neusaat.avenza/device_profile');

  static Future<DeviceProfile> profile() async {
    if (Platform.isAndroid) {
      try {
        final data = await _channel.invokeMapMethod<String, dynamic>('getProfile');
        if (data != null) {
          return DeviceProfile(
            totalRamGb: _gb(data['totalRamBytes']),
            availableRamGb: _gb(data['availableRamBytes']),
            cpuCores: (data['cpuCores'] as num?)?.toInt() ?? Platform.numberOfProcessors,
            freeStorageGb: _gb(data['freeStorageBytes']),
            batteryPercent: (data['batteryPercent'] as num?)?.toInt() ?? -1,
            thermalStatus: (data['thermalStatus'] as num?)?.toInt() ?? 0,
          );
        }
      } catch (_) {}
    }
    final cores = Platform.numberOfProcessors;
    final total = (cores * 0.75).clamp(3.0, 8.0);
    return DeviceProfile(
      totalRamGb: total,
      availableRamGb: total * 0.6,
      cpuCores: cores,
      freeStorageGb: 4,
      batteryPercent: -1,
      thermalStatus: 0,
    );
  }

  /// Minimum decode speed at which a model is worth keeping.
  ///
  /// Below this a turn takes long enough that a rep standing in a clinic
  /// corridor gives up, and the answer costs more battery than it is worth.
  /// It matches the "Slow" boundary the benchmark already reports.
  static const double minimumTokensPerSecond = 6;

  /// The model to install, given what the device claims — and, if it has been
  /// measured, what it actually achieved.
  ///
  /// RAM and storage are necessary conditions, not sufficient ones: decode is
  /// memory-bandwidth-bound, so a phone can hold a model comfortably and still
  /// produce two tokens a second. When a real benchmark exists it therefore
  /// overrides the spec sheet, and the recommendation drops a tier.
  ///
  /// One step down, not straight to the smallest: the measurement says this
  /// model is too slow, not that every model is.
  /// Whether this phone can take this pack, and if not, why — in the terms the
  /// setup screen explains it ("needs a phone with more memory"), never as a
  /// RAM figure.
  static PackFit fitOf(DeviceProfile profile, ModelEntry model) {
    final memoryFits = model.ramRequiredGb <= profile.availableRamGb * 0.85;
    final tierFits = switch (model.tier) {
      ModelTier.powerful => profile.totalRamGb >= 7.5,
      ModelTier.balanced => profile.totalRamGb >= 5.5,
      ModelTier.light => profile.totalRamGb >= 2.75,
    };
    if (!memoryFits || !tierFits) return PackFit.needsMoreMemory;
    if (profile.freeStorageGb < model.sizeGb * 2 + 0.75) return PackFit.needsSpace;
    return PackFit.fits;
  }

  static bool canRun(DeviceProfile profile, ModelEntry model) =>
      fitOf(profile, model) == PackFit.fits;

  static ModelEntry recommendModel(
    DeviceProfile profile, [
    List<ModelEntry> catalog = kModelCatalog,
    double? measuredTokensPerSecond,
  ]) {
    // One rule for both the recommendation and the per-pack verdict on the
    // setup screen, so the screen can never recommend a pack it calls unfit.
    final fits = catalog.where((model) => canRun(profile, model)).toList();
    if (fits.isEmpty) return catalog.last;

    final tooSlow = measuredTokensPerSecond != null &&
        measuredTokensPerSecond < minimumTokensPerSecond;
    // `fits` keeps catalogue order — most capable first — so the next entry is
    // the next step down. Where there is no next entry the device is already on
    // the lightest model and there is nothing further to give up.
    if (tooSlow && fits.length > 1) return fits[1];
    return fits.first;
  }

  static double _gb(dynamic bytes) => ((bytes as num?)?.toDouble() ?? 0) / 1024 / 1024 / 1024;
}

/// How a pack suits this phone.
enum PackFit {
  fits,

  /// Not enough memory — no amount of clearing space will help.
  needsMoreMemory,

  /// Would run, but the phone is short of free storage for the download.
  needsSpace,
}
