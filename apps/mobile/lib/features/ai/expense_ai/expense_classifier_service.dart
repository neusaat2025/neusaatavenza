import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_mlkit_text_recognition/google_mlkit_text_recognition.dart';

import '../../../core/rbac/permissions.dart';
import '../ai_provider.dart';
import '../llama_client.dart';
import '../model_manager/model_manager.dart';

class ExpenseClassification {
  const ExpenseClassification({
    required this.category,
    this.amount,
    this.currency = '₹',
    this.justification = '',
  });
  final String category; // 'Travel' | 'Food' | 'Lodging' | 'Other'
  final num? amount;
  final String currency;
  final String justification;
}

class ExpenseClassifierService {
  ExpenseClassifierService(this._ref);
  final Ref _ref;

  static const _travelKeywords = {'petrol', 'fuel', 'auto', 'cab', 'uber', 'ola', 'bus', 'train', 'metro', 'taxi'};
  static const _foodKeywords = {'lunch', 'dinner', 'tea', 'coffee', 'snack', 'snacks', 'food', 'meal', 'breakfast'};
  static const _lodgingKeywords = {'hotel', 'lodge', 'stay', 'accommodation', 'inn', 'guesthouse', 'oyo', 'airbnb'};

  /// Fast regex+keyword classifier. Always returns something.
  ExpenseClassification ruleBased(String text) {
    final lower = text.toLowerCase();
    String category = 'Other';
    if (_travelKeywords.any(lower.contains)) {
      category = 'Travel';
    } else if (_foodKeywords.any(lower.contains)) {
      category = 'Food';
    } else if (_lodgingKeywords.any(lower.contains)) {
      category = 'Lodging';
    }
    final m = RegExp(r'(?:rs\.?|inr|₹)?\s*([0-9]+(?:[.,][0-9]{1,2})?)\s*(?:rs|rupees|inr|₹)?', caseSensitive: false).firstMatch(text);
    num? amount;
    if (m != null) {
      amount = num.tryParse(m.group(1)!.replaceAll(',', ''));
    }
    return ExpenseClassification(
      category: category,
      amount: amount,
      justification: text.length > 20 ? text : '$category — $text',
    );
  }

  /// AI-backed extraction (returns rule-based result if the model is not loaded).
  Future<ExpenseClassification> classify(String text) async {
    // Cheap check first: an empty string must not trigger a model load.
    if (text.trim().isEmpty || _ref.read(permissionsProvider).valueOrNull?.canAi() != true) return ruleBased(text);
    final llama = await _ref.read(modelManagerProvider.notifier).ensureModelLoaded();
    if (llama == null) return ruleBased(text);

    _ref.read(aiBusyProvider.notifier).update((n) => n + 1);
    try {
      final json = await requestJson(
        llama,
        system:
            'Extract expense fields. Return ONLY valid JSON. Schema: {"category":"Travel"|"Food"|"Lodging"|"Other","amount":number|null,"currency":"₹","justification":string}',
        user:
            'Description: $text\nExamples:\n"Auto to Koramangala clinic" → Travel\n"Lunch with Dr Sharma" → Food\n"Hotel Mysore 2 nights" → Lodging',
        maxTokens: 128,
      );
      if (json == null) return ruleBased(text);
      return ExpenseClassification(
        category: (json['category'] ?? 'Other').toString(),
        amount: json['amount'] is num ? json['amount'] as num : num.tryParse('${json['amount']}'),
        currency: (json['currency'] ?? '₹').toString(),
        justification: (json['justification'] ?? '').toString(),
      );
    } catch (_) {
      return ruleBased(text);
    } finally {
      _ref.read(aiBusyProvider.notifier).update((n) => (n - 1).clamp(0, 1 << 30));
    }
  }

  /// Run on-device OCR over a receipt image, then classify the extracted text.
  Future<({ExpenseClassification result, String rawText})> fromReceipt(File image) async {
    final recognizer = TextRecognizer(script: TextRecognitionScript.latin);
    try {
      final input = InputImage.fromFile(image);
      final result = await recognizer.processImage(input);
      final text = result.text;
      final classification = await classify(text.replaceAll('\n', ' '));
      return (result: classification, rawText: text);
    } finally {
      await recognizer.close();
    }
  }
}

final expenseClassifierProvider = Provider<ExpenseClassifierService>((ref) {
  return ExpenseClassifierService(ref);
});
