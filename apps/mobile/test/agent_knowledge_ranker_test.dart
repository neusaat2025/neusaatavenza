// Which guidance cards the model is shown.
//
// This replaced `.take(8)` off an unranked cache. The failure it fixes is not a
// crash — it is eight cards about other products crowding out the one that
// answers the question, on a device where prompt tokens are the scarcest
// resource there is.
//
// The assertions that matter most are the two safety ones: a card must be
// reachable by its prohibited claims as well as its approved messages, and a
// question this ranker cannot place must still return guidance rather than
// silently returning none.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/knowledge_ranker.dart';

Map<String, dynamic> card(
  String title, {
  List<String> approved = const [],
  List<String> prohibited = const [],
  String? updatedAt,
}) =>
    {
      'title': title,
      'approvedMessages': approved,
      'prohibitedClaims': prohibited,
      if (updatedAt != null) 'updatedAt': updatedAt,
    };

void main() {
  group('terms worth matching on', () {
    test('drops the words every question contains', () {
      expect(knowledgeTerms('what can I say about CardioMax'), ['cardiomax']);
    });

    test('drops initials and one-letter words', () {
      // A single letter matches half the cache once prefix matching applies.
      expect(knowledgeTerms('is B P covered'), ['covered']);
    });

    test('counts a repeated word once', () {
      expect(knowledgeTerms('cardiomax cardiomax dosing'), hasLength(2));
    });

    test('is empty for a question with nothing in it', () {
      expect(knowledgeTerms('what is it?'), isEmpty);
    });
  });

  group('scoring', () {
    test('a card named for the product beats one that mentions it', () {
      final named = card('CardioMax', approved: ['Once daily']);
      final mentions = card('Neurofen', approved: ['Unlike CardioMax, no rebound']);
      final terms = knowledgeTerms('CardioMax dosing');

      expect(knowledgeScore(named, terms), greaterThan(knowledgeScore(mentions, terms)));
    });

    test('a partial brand name still finds the card', () {
      // How a rep types a brand they are half-remembering, and what the app's
      // own FTS queries already do with their `*` suffix.
      expect(knowledgeScore(card('CardioMax'), knowledgeTerms('cardio dosing')), greaterThan(0));
    });

    test('scores nothing when the question had no usable terms', () {
      expect(knowledgeScore(card('CardioMax'), knowledgeTerms('what is it?')), 0);
    });
  });

  group('ranking', () {
    test('puts the relevant card first', () {
      final ranked = rankKnowledge(
        [card('Neurofen'), card('Gastrolite'), card('CardioMax')],
        'what can I claim for CardioMax',
      );

      expect(ranked.first['title'], 'CardioMax');
    });

    test('drops unrelated cards rather than padding to the limit', () {
      // The whole point. Every card left out is prompt tokens not spent, which
      // on this device is time not spent.
      final ranked = rankKnowledge(
        [card('Neurofen'), card('Gastrolite'), card('CardioMax')],
        'CardioMax',
      );

      expect(ranked, hasLength(1));
    });

    test('reaches a card through its prohibited claims', () {
      // The safety case. A rep asking "can I say it prevents stroke?" must reach
      // the card that forbids exactly that; indexing only the approved half
      // makes the compliance guidance unreachable by the question most likely to
      // need it.
      final ranked = rankKnowledge(
        [
          card('Neurofen', approved: ['Rapid onset']),
          card('CardioMax', prohibited: ['Do not claim stroke prevention']),
        ],
        'can I say it prevents stroke',
      );

      expect(ranked.first['title'], 'CardioMax');
    });

    test('returns recent guidance when it cannot place the question', () {
      // Returning nothing would be a silent downgrade from the old behaviour:
      // a question this ranker cannot place is exactly the one where a general
      // card may still help.
      final ranked = rankKnowledge(
        [card('Neurofen'), card('CardioMax')],
        'how do I handle a difficult receptionist',
      );

      expect(ranked, hasLength(2));
    });

    test('breaks a tie by recency, so a reissued card outranks the old one', () {
      final ranked = rankKnowledge(
        [
          card('CardioMax', updatedAt: '2024-01-01T00:00:00.000Z'),
          card('CardioMax', approved: ['Reissued'], updatedAt: '2026-06-01T00:00:00.000Z'),
        ],
        'CardioMax',
      );

      expect(ranked.first['approvedMessages'], ['Reissued']);
    });

    test('sorts a card with no updatedAt last rather than throwing', () {
      final ranked = rankKnowledge(
        [
          card('CardioMax'),
          card('CardioMax', approved: ['Dated'], updatedAt: '2026-06-01T00:00:00.000Z'),
        ],
        'CardioMax',
      );

      expect(ranked.first['approvedMessages'], ['Dated']);
    });

    test('caps the prompt even when everything is relevant', () {
      final cards = List.generate(30, (i) => card('CardioMax variant $i'));
      final ranked = rankKnowledge(cards, 'CardioMax');

      expect(ranked, hasLength(8));
    });

    test('honours a caller-supplied limit', () {
      final cards = List.generate(30, (i) => card('CardioMax variant $i'));

      expect(rankKnowledge(cards, 'CardioMax', limit: 3), hasLength(3));
    });

    test('returns nothing when there is no guidance cached', () {
      expect(rankKnowledge(const [], 'CardioMax'), isEmpty);
    });

    test('survives a card missing every optional field', () {
      // `entity_cache` holds whatever the API returned, and an older payload
      // predates half these fields.
      expect(rankKnowledge([<String, dynamic>{}], 'CardioMax'), hasLength(1));
    });

    test('does not reorder the caller list in place', () {
      // The page's items are rendered elsewhere; sorting them under the UI
      // would reorder the guidance screen as a side effect of asking a question.
      final cards = [card('Neurofen'), card('CardioMax')];
      rankKnowledge(cards, 'CardioMax');

      expect(cards.first['title'], 'Neurofen');
    });
  });
}
