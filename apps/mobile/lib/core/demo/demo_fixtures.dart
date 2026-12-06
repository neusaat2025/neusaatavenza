/// Static demo fixtures used when [DemoMode.isEnabled] returns true.
/// These mirror the JSON shapes returned by the real API.
library;

class DemoFixtures {
  static Map<String, dynamic> dashboardSummary() => {
        'visitsToday': 7,
        'monthVisits': 124,
        'activeReps': 12,
        'pendingDcrs': 3,
        'weeklySparkline': [4, 6, 5, 8, 7, 9, 7],
        'recentActivity': [
          {'id': '1', 'title': 'Dr. Mehra visit', 'subtitle': 'Cardiology · Apollo', 'at': DateTime.now().subtract(const Duration(minutes: 12)).toIso8601String()},
          {'id': '2', 'title': 'DCR submitted', 'subtitle': 'Diabetic clinic', 'at': DateTime.now().subtract(const Duration(hours: 1)).toIso8601String()},
          {'id': '3', 'title': 'Expense approved', 'subtitle': 'INR 540 fuel', 'at': DateTime.now().subtract(const Duration(hours: 3)).toIso8601String()},
        ],
        'alerts': [],
      };

  static List<Map<String, dynamic>> leaderboard() => [
        {'userId': 'u1', 'name': 'Anita Sharma', 'points': 1240, 'rank': 1, 'previousRank': 2, 'personalBest': true},
        {'userId': 'u2', 'name': 'Rahul Kapoor', 'points': 1180, 'rank': 2, 'previousRank': 1},
        {'userId': 'u3', 'name': 'You', 'points': 960, 'rank': 3, 'previousRank': 5, 'isCurrentUser': true},
        {'userId': 'u4', 'name': 'Vinay Gupta', 'points': 880, 'rank': 4, 'previousRank': 3},
        {'userId': 'u5', 'name': 'Sneha Iyer', 'points': 720, 'rank': 5, 'previousRank': 4},
      ];

  static Map<String, dynamic> executiveSummary() => {
        'bullets': [
          'Visit volume up 14% week-on-week, led by Category A coverage in Mumbai.',
          'DCR approval lag stretched to 36h in North zone \u2014 watch for backlog.',
          'NeuroEase samples drove 22% follow-up requests; consider re-stocking.',
          'Field expenses 8% under budget; fuel claims trending lower.',
          'Action: align manager 1:1s on coverage gaps in Category B (12 doctors).',
        ],
        'generatedAt': DateTime.now().toIso8601String(),
      };

  static List<Map<String, dynamic>> repRoi() => [
        {'userId': 'u1', 'name': 'Anita Sharma', 'tierAVisits': 28, 'tierBVisits': 22, 'tierCVisits': 14, 'costIndex': 95},
        {'userId': 'u2', 'name': 'Rahul Kapoor', 'tierAVisits': 21, 'tierBVisits': 28, 'tierCVisits': 17, 'costIndex': 110},
        {'userId': 'u3', 'name': 'Sneha Iyer', 'tierAVisits': 12, 'tierBVisits': 16, 'tierCVisits': 24, 'costIndex': 120},
      ];

  static List<Map<String, dynamic>> competitorSummary() => [
        {
          'specialty': 'Cardiology',
          'metrics': [
            {'competitor': 'Cipla', 'shareOfVoice': 0.42},
            {'competitor': 'Sun', 'shareOfVoice': 0.31},
            {'competitor': 'Lupin', 'shareOfVoice': 0.18},
            {'competitor': 'Other', 'shareOfVoice': 0.09},
          ],
        },
        {
          'specialty': 'Diabetes',
          'metrics': [
            {'competitor': 'Novo', 'shareOfVoice': 0.55},
            {'competitor': 'Sanofi', 'shareOfVoice': 0.21},
            {'competitor': 'Sun', 'shareOfVoice': 0.14},
            {'competitor': 'Other', 'shareOfVoice': 0.10},
          ],
        },
      ];

  static List<Map<String, dynamic>> notifications() => [
        {
          'id': 'n1',
          'title': '\ud83d\udd25 7-day streak!',
          'body': 'You hit a week-long activity streak. Keep it up!',
          'createdAt': DateTime.now().toIso8601String(),
          'category': 'streak',
          'read': false,
        },
        {
          'id': 'n2',
          'title': 'DCR pending approval',
          'body': '3 DCRs awaiting your manager\u2019s review.',
          'createdAt': DateTime.now().subtract(const Duration(hours: 4)).toIso8601String(),
          'category': 'dcr',
          'read': false,
        },
        {
          'id': 'n3',
          'title': 'Weekly digest ready',
          'body': 'Your executive summary for last week is available.',
          'createdAt': DateTime.now().subtract(const Duration(days: 1)).toIso8601String(),
          'category': 'manager',
          'read': true,
        },
      ];
}
