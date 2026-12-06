// The Pigeon wire, with a grammar field on it.
//
// llama.cpp's grammar engine and `json-schema-to-grammar` were already compiled
// into the plugin's binary. What was missing was a way to reach them: 0.2.6's
// `ChatRequest` carries no grammar, so constrained decoding was unreachable
// from Dart no matter what the native side supported.
//
// This runs on the host and proves only the wire — that the field exists,
// survives encode/decode, and lands where the Kotlin side reads it. Whether the
// grammar actually constrains sampling is a native question that needs a device,
// and no host test can stand in for it.
//
// Rebuild the fork with scripts/apply-llama-fork.sh.
import 'package:flutter_test/flutter_test.dart';
import 'package:llama_flutter_android/llama_flutter_android.dart';

/// One instance, shared by every request built here.
///
/// `ChatMessage` is generated and has no `==`, so two identical messages are
/// not equal. Sharing the list keeps the positional comparison below about
/// field order, which is what it is meant to test.
final messages = [ChatMessage(role: 'user', content: 'which doctors have I missed')];

ChatRequest request({String? grammar}) => ChatRequest(
      messages: messages,
      maxTokens: 64,
      temperature: 0.2,
      topP: 0.9,
      topK: 40,
      minP: 0.05,
      typicalP: 1.0,
      repeatPenalty: 1.1,
      frequencyPenalty: 0,
      presencePenalty: 0,
      repeatLastN: 64,
      mirostat: 0,
      mirostatTau: 5,
      mirostatEta: 0.1,
      penalizeNewline: true,
      grammar: grammar,
    );

void main() {
  group('ChatRequest carries a grammar', () {
    test('the field exists and holds what it was given', () {
      expect(request(grammar: 'root ::= "{" "}"').grammar, 'root ::= "{" "}"');
    });

    test('it is optional, so every existing caller is unaffected', () {
      expect(request().grammar, isNull);
    });

    test('it survives the encode/decode round trip', () {
      // The half that actually reaches Kotlin. A field present on the Dart
      // object but absent from `encode()` would type-check, pass review, and
      // silently generate unconstrained on the device.
      final decoded = ChatRequest.decode(request(grammar: 'root ::= "yes"').encode());

      expect(decoded.grammar, 'root ::= "yes"');
    });

    test('is appended last, so no existing field shifts position', () {
      // Pigeon encodes positionally. Inserting the grammar anywhere but the end
      // would renumber every field after it, and the Kotlin side would read a
      // temperature as a top-k with no error anywhere.
      final withGrammar = request(grammar: 'root ::= "yes"').encode() as List<Object?>;
      final without = request().encode() as List<Object?>;

      expect(withGrammar.length, without.length);
      expect(withGrammar.last, 'root ::= "yes"');
      expect(withGrammar.sublist(0, withGrammar.length - 1), without.sublist(0, without.length - 1));
    });

    test('a payload from a peer that predates the field decodes as null', () {
      // Not hypothetical: the published 0.2.6 sends 17 fields. Reading index 17
      // unguarded would throw RangeError on every message from an unpatched
      // build, including a half-upgraded install.
      final short = (request().encode() as List<Object?>).sublist(0, 17);

      expect(ChatRequest.decode(short).grammar, isNull);
    });
  });
}
