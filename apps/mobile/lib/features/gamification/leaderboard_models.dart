class LeaderboardEntry {
  const LeaderboardEntry({
    required this.userId,
    required this.name,
    required this.points,
    required this.rank,
    this.previousRank,
    this.avatarUrl,
    this.isCurrentUser = false,
    this.personalBest = false,
  });

  final String userId;
  final String name;
  final int points;
  final int rank;
  final int? previousRank;
  final String? avatarUrl;
  final bool isCurrentUser;
  final bool personalBest;

  int? get delta => previousRank == null ? null : previousRank! - rank;

  LeaderboardEntry copyWith({bool? isCurrentUser, bool? personalBest}) => LeaderboardEntry(
        userId: userId,
        name: name,
        points: points,
        rank: rank,
        previousRank: previousRank,
        avatarUrl: avatarUrl,
        isCurrentUser: isCurrentUser ?? this.isCurrentUser,
        personalBest: personalBest ?? this.personalBest,
      );

  factory LeaderboardEntry.fromJson(Map<String, dynamic> j) => LeaderboardEntry(
        userId: j['userId'] as String,
        name: j['name'] as String? ?? '',
        points: (j['points'] as num?)?.toInt() ?? 0,
        rank: (j['rank'] as num?)?.toInt() ?? 0,
        previousRank: (j['previousRank'] as num?)?.toInt(),
        avatarUrl: j['avatarUrl'] as String?,
        isCurrentUser: j['isCurrentUser'] as bool? ?? false,
        personalBest: j['personalBest'] as bool? ?? false,
      );
}
