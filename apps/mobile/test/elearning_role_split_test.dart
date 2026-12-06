// E-Learning: learner surface vs admin surface — tester finding TC18.
//
// The tester saw "quick status is not available (all, published, draft)" on web
// and "adding New Course is not available" on mobile. Only half of that was a
// defect.
//
// **Web was already right.** It picks filters by role —
// `isAdmin ? ["all","published","draft"] : ["all","todo","passed","retry"]` —
// and shows "New course" only to admins. The tester was signed in as a
// non-admin and correctly saw the learner filters. No web change was made.
//
// **Mobile was not role-aware at all.** It offered only the learner filters to
// everyone and never exposed course creation, even though
// `ElearningApi.createCourse` had been written and sat unreachable. This pins
// the split so the two platforms cannot drift apart again.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/elearning/elearning_screen.dart';

void main() {
  group('filters follow the role, as they do on web', () {
    test('a rep gets progress filters', () {
      // A rep has no business filtering by publish state: they cannot see
      // drafts at all, so a "Drafts" chip would always come back empty.
      expect(
        CourseFilterX.forRole(canManage: false),
        [CourseFilter.all, CourseFilter.todo, CourseFilter.passed, CourseFilter.retry],
      );
    });

    test('an admin gets publish-state filters', () {
      // An admin browsing the catalogue has no personal progress to filter by —
      // "Passed" would describe their own attempts, not the team's.
      expect(
        CourseFilterX.forRole(canManage: true),
        [CourseFilter.all, CourseFilter.published, CourseFilter.draft],
      );
    });

    test('both roles keep "All" first', () {
      for (final canManage in [true, false]) {
        expect(CourseFilterX.forRole(canManage: canManage).first, CourseFilter.all);
      }
    });

    test('the two sets share nothing but "All"', () {
      final learner = CourseFilterX.forRole(canManage: false).toSet();
      final admin = CourseFilterX.forRole(canManage: true).toSet();
      expect(learner.intersection(admin), {CourseFilter.all});
    });
  });

  group('filter labels', () {
    test('every filter has one, so no chip renders blank', () {
      for (final filter in CourseFilter.values) {
        expect(filter.label, isNotEmpty, reason: '$filter');
      }
    });

    test('the admin filters are named for publish state, not progress', () {
      expect(CourseFilter.published.label, 'Published');
      expect(CourseFilter.draft.label, 'Drafts');
    });
  });
}
