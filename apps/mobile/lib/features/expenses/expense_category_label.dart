/// The words shown for an expense category code.
String expenseCategoryLabel(String code) => switch (code) {
      'travel_fares' => 'Travel tickets & fares',
      'meals' => 'Meals',
      'lodging' => 'Lodging',
      'samples' => 'Samples',
      'entertainment' => 'Entertainment',
      'misc' => 'Other',
      _ when code.isEmpty => 'Other',
      _ => () {
          final words = code.replaceAll('_', ' ').trim();
          return '${words[0].toUpperCase()}${words.substring(1)}';
        }(),
    };
