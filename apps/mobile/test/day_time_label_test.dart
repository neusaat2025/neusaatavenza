import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/shared/format/day_time.dart';

/// `intl` puts a narrow no-break space before AM/PM; compare the words.
String plain(String s) => s.replaceAll(' ', ' ');

void main() {
  final now = DateTime(2026, 10, 3, 10, 0);
  test('today shows only the time', () {
    expect(plain(dayTimeLabel(DateTime(2026, 10, 3, 9, 15), now: now)), '9:15 AM');
  });
  test('yesterday says so', () {
    expect(plain(dayTimeLabel(DateTime(2026, 10, 2, 15, 45), now: now)), 'Yesterday, 3:45 PM');
  });
  test('earlier this year shows the day and month', () {
    expect(plain(dayTimeLabel(DateTime(2026, 9, 30, 8, 5), now: now)), '30 Sep, 8:05 AM');
  });
  test('an earlier year shows the year', () {
    expect(plain(dayTimeLabel(DateTime(2025, 12, 31, 18, 0), now: now)), '31 Dec 2025, 6:00 PM');
  });
}
