import 'package:intl/intl.dart';

/// A time that says which day it was: `3:45 PM` today, `Yesterday, 3:45 PM`,
/// `1 Oct, 3:45 PM` earlier this year, `1 Oct 2025, 3:45 PM` before that.
///
/// A bare time on a list that spans several days reads as "today" — the
/// mistake this exists to stop.
String dayTimeLabel(DateTime at, {DateTime? now}) {
  final local = at.toLocal();
  final current = (now ?? DateTime.now()).toLocal();
  final day = DateTime(local.year, local.month, local.day);
  final today = DateTime(current.year, current.month, current.day);
  final time = DateFormat.jm().format(local);
  final daysAgo = today.difference(day).inDays;
  if (daysAgo == 0) return time;
  if (daysAgo == 1) return 'Yesterday, $time';
  if (local.year == current.year) return '${DateFormat('d MMM').format(local)}, $time';
  return '${DateFormat('d MMM y').format(local)}, $time';
}
