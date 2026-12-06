import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/ai/model_manager/device_profiler.dart';
import 'package:pharmarep_mobile/features/ai/model_manager/model_catalog.dart';

void main() {
  group('local AI device selection', () {
    // The rule changed from "strongest that fits" to "fastest that is adequate",
    // and this test changed with it rather than being deleted.
    //
    // A generously specified tablet used to be given Qwen3 4B. That entry is
    // gone: 2.5 GB is past what an app can ask an Indian field rep to download,
    // and decode is memory-bandwidth-bound, so a 4B model on a CPU is slow even
    // where it fits. Fitting in memory and being usable are different tests.
    test('gives a capable device the balanced model, not the largest that fits', () {
      const profile = DeviceProfile(
        totalRamGb: 8,
        availableRamGb: 6,
        cpuCores: 8,
        freeStorageGb: 12,
        batteryPercent: 80,
        thermalStatus: 0,
      );

      expect(DeviceProfiler.recommendModel(profile).tier, ModelTier.balanced);
    });

    test('offers nothing that cannot be downloaded over Indian mobile data', () {
      // Storage, not data cost, is the binding constraint: an MR's phone is
      // already full of WhatsApp media. Anything approaching a gigabyte and a
      // half stops being installable in practice.
      for (final model in kModelCatalog) {
        expect(model.sizeGb, lessThanOrEqualTo(1.5), reason: model.id);
      }
    });

    test('falls back to the compact model for constrained devices', () {
      const profile = DeviceProfile(
        totalRamGb: 4,
        availableRamGb: 2,
        cpuCores: 4,
        freeStorageGb: 3,
        batteryPercent: 50,
        thermalStatus: 0,
      );

      expect(DeviceProfiler.recommendModel(profile).tier, ModelTier.light);
    });


    // A measured device beats a spec sheet.
    //
    // RAM and storage are necessary conditions, not sufficient ones: decode is
    // memory-bandwidth-bound, so a phone can hold a model comfortably and still
    // manage two tokens a second. Nothing acted on the benchmark before this —
    // it was computed, displayed in the AI hub, and ignored.
    group('when the device has been benchmarked', () {
      const capable = DeviceProfile(
        totalRamGb: 8,
        availableRamGb: 6,
        cpuCores: 8,
        freeStorageGb: 12,
        batteryPercent: 80,
        thermalStatus: 0,
      );

      test('drops a tier when the measurement says the model is too slow', () {
        final chosen = DeviceProfiler.recommendModel(capable, kModelCatalog, 3);

        expect(chosen.tier, ModelTier.light);
      });

      test('keeps the better model when the measurement is acceptable', () {
        final chosen = DeviceProfiler.recommendModel(capable, kModelCatalog, 20);

        expect(chosen.tier, ModelTier.balanced);
      });

      test('is unchanged when nothing has been measured yet', () {
        expect(DeviceProfiler.recommendModel(capable).tier, ModelTier.balanced);
      });


      test('steps down one tier, not straight to the smallest', () {
        // Needs a synthetic catalogue: the shipping one has two entries, so
        // "one step down" and "the smallest" are the same model and the
        // distinction cannot be observed. It starts mattering the moment a
        // third entry lands, and a rule nothing enforces is a rule that drifts.
        //
        // The measurement says *this* model is too slow. It does not say every
        // model is, and throwing away two tiers of capability on one reading
        // gives up more than the evidence supports.
        const catalog = [
          ModelEntry(
            id: 'big',
            name: 'Big',
            description: '',
            sizeGb: 2.5,
            ramRequiredGb: 4.5,
            contextWindow: 4096,
            tier: ModelTier.powerful,
            downloadUrl: 'https://example.test/big.gguf',
          ),
          ModelEntry(
            id: 'middle',
            name: 'Middle',
            description: '',
            sizeGb: 1.3,
            ramRequiredGb: 2.6,
            contextWindow: 4096,
            tier: ModelTier.balanced,
            downloadUrl: 'https://example.test/middle.gguf',
          ),
          ModelEntry(
            id: 'small',
            name: 'Small',
            description: '',
            sizeGb: 0.5,
            ramRequiredGb: 1.2,
            contextWindow: 2048,
            tier: ModelTier.light,
            downloadUrl: 'https://example.test/small.gguf',
          ),
        ];

        expect(DeviceProfiler.recommendModel(capable, catalog, 3).id, 'middle');
      });

      test('has nothing left to give up on a constrained device', () {
        // Already on the lightest model. A slow measurement is real information
        // but there is no smaller option, and returning nothing would leave the
        // rep with no AI at all rather than slow AI.
        const tight = DeviceProfile(
          totalRamGb: 4,
          availableRamGb: 2,
          cpuCores: 4,
          freeStorageGb: 3,
          batteryPercent: 50,
          thermalStatus: 0,
        );

        final chosen = DeviceProfiler.recommendModel(tight, kModelCatalog, 1);

        expect(chosen.tier, ModelTier.light);
      });
    });

    test('every downloadable model is pinned to a SHA-256 digest', () {
      for (final model in kModelCatalog) {
        expect(model.sha256, matches(RegExp(r'^[a-f0-9]{64}$')));
        expect(Uri.parse(model.downloadUrl).scheme, 'https');
      }
    });
  });
}
