/// Choosing which guidance cards the model is shown.
///
/// The agent previously took the first eight cards off the cache in whatever
/// order SQLite returned them — no query, no ranking. A rep asking about one
/// product got eight cards mostly about other products, which wastes context on
/// a device where context is the scarcest thing there is, and buries the card
/// that would have answered them.
///
/// Ranking here rather than in SQL, deliberately. `EntityCache.readModule` does
/// have an FTS5 path, but it ANDs every term — correct for a search bar, where
/// each extra word narrows, and useless for a whole question, where ANDing
/// eight words matches nothing. It also orders by `updated_at`, so it would
/// return relevant cards in recency order rather than relevance order. Changing
/// either would change the app's search bar, which is not what this needs.
///
/// The approved-guidance set is tens of cards, not thousands, so scoring them in
/// Dart costs less than a millisecond and needs no index, no migration and no
/// embedding model.
library;

/// Words that appear in almost every question and so separate nothing.
///
/// Short rather than exhaustive: each entry only earns its place by being
/// common enough to swamp the score, and an over-long list starts discarding
/// terms that carry meaning in a clinical sentence.
const Set<String> _stopWords = {
  'the', 'and', 'for', 'with', 'what', 'which', 'when', 'where', 'who', 'how',
  'can', 'could', 'should', 'would', 'have', 'has', 'had', 'are', 'was', 'were',
  'this', 'that', 'these', 'those', 'about', 'from', 'into', 'any', 'all',
  'some', 'not', 'you', 'your', 'my', 'me', 'i', 'do', 'does', 'did', 'is',
  'it', 'its', 'they', 'them', 'there', 'tell', 'show', 'give', 'say',
};

/// The words in a question worth matching on.
///
/// Two characters and under are dropped along with the stop words: they are
/// almost all articles and initials, and a single letter matches half the
/// cache once prefix matching is applied.
List<String> knowledgeTerms(String question) {
  final words = question
      .toLowerCase()
      .replaceAll(RegExp(r'[^a-z0-9\s]'), ' ')
      .split(RegExp(r'\s+'))
      .where((w) => w.length > 2 && !_stopWords.contains(w));
  // Distinct, so a repeated word cannot score a card twice.
  return words.toSet().toList();
}

/// The searchable text of a card, split into the part that names it and the
/// part that says things about it.
({String title, String body}) _cardText(Map<String, dynamic> card) {
  String joinList(Object? value) => value is List ? value.join(' ') : '';
  return (
    title: (card['title'] ?? '').toString().toLowerCase(),
    body: [
      joinList(card['approvedMessages']),
      // Prohibited claims are indexed too. A rep asking "can I say it prevents
      // stroke?" must reach the card that forbids exactly that — indexing only
      // the approved half would make the compliance guidance unreachable by the
      // question most likely to need it.
      joinList(card['prohibitedClaims']),
      (card['summary'] ?? '').toString(),
    ].join(' ').toLowerCase(),
  );
}

/// How well one card answers one question.
///
/// A title hit counts for more than a body hit: a card named "CardioMax" is
/// about CardioMax, whereas a card that merely mentions it in a comparison is
/// not. Matching is `contains` rather than whole-word, mirroring the `*` suffix
/// the app's FTS queries already use — so "cardio" finds "CardioMax", which is
/// how a rep types a brand name they are half-remembering.
int knowledgeScore(Map<String, dynamic> card, List<String> terms) {
  if (terms.isEmpty) return 0;
  final text = _cardText(card);
  var score = 0;
  for (final term in terms) {
    if (text.title.contains(term)) score += 3;
    if (text.body.contains(term)) score += 1;
  }
  return score;
}

DateTime _updatedAt(Map<String, dynamic> card) =>
    DateTime.tryParse(card['updatedAt']?.toString() ?? '') ?? DateTime.fromMillisecondsSinceEpoch(0);

/// The cards most likely to answer [question], best first.
///
/// When nothing scores, the most recent cards are returned rather than none.
/// The model should still see the guidance that exists — a question this ranker
/// cannot place is exactly the one where a general card may still help, and
/// returning nothing would be a silent downgrade from today's behaviour.
///
/// When something does score, unrelated cards are dropped entirely rather than
/// padded up to [limit]. Fewer, relevant cards is the point: every card left out
/// is prompt tokens not spent, which on this device is time not spent.
List<Map<String, dynamic>> rankKnowledge(
  List<Map<String, dynamic>> cards,
  String question, {
  int limit = 8,
}) {
  if (cards.isEmpty) return const [];
  final terms = knowledgeTerms(question);

  final scored = cards.map((card) => (card: card, score: knowledgeScore(card, terms))).toList();
  final matched = scored.where((entry) => entry.score > 0).toList();
  final pool = matched.isEmpty ? scored : matched;

  pool.sort((a, b) {
    final byScore = b.score.compareTo(a.score);
    // Recency breaks a tie, so a reissued card outranks the superseded one it
    // was written to replace.
    return byScore != 0 ? byScore : _updatedAt(b.card).compareTo(_updatedAt(a.card));
  });

  return pool.take(limit).map((entry) => entry.card).toList();
}
