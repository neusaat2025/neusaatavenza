import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/expenses/expense_category_label.dart';

void main() {
  test('shows each claim category in words, never the stored code', () {
    expect(expenseCategoryLabel('travel_fares'), 'Travel tickets & fares');
    expect(expenseCategoryLabel('meals'), 'Meals');
    expect(expenseCategoryLabel('lodging'), 'Lodging');
    expect(expenseCategoryLabel('samples'), 'Samples');
    expect(expenseCategoryLabel('entertainment'), 'Entertainment');
    expect(expenseCategoryLabel('misc'), 'Other');
  });

  test('turns an unknown code into readable words', () {
    expect(expenseCategoryLabel('toll_parking'), 'Toll parking');
  });
}
