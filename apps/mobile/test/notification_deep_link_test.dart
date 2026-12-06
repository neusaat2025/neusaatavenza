// Tapping a notification takes you to what it is about.
//
// `AppNotification.deepLink` was parsed from the API and never used: the tile
// had no `onTap`, so an approval request could be read but not acted on — the
// manager had to find the tour plan screen themselves. That is the last hop of
// "notify the right person": routing the alert correctly is wasted if the tap
// goes nowhere.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/notifications/notification_routes.dart';
import 'package:pharmarep_mobile/features/notifications/notification_models.dart';

void main() {
  final source = File('lib/features/notifications/notifications_screen.dart')
      .readAsStringSync();
  final foregroundService =
      File('lib/core/notifications/notifications_service.dart')
          .readAsStringSync();
  final dcrScreen = File('lib/features/dcr/dcr_screen.dart').readAsStringSync();

  group('DCR report links', () {
    test('allow an exact report and reject unsafe parameters', () {
      expect(sanitizeNotificationRoute('/dcr?report=dcr-123'),
          '/dcr?report=dcr-123');
      expect(
          sanitizeNotificationRoute('/dcr?report=../other'), '/notifications');
      expect(sanitizeNotificationRoute('/dcr?report=d1&admin=true'),
          '/notifications');
    });

    test(
        'refreshes the report before opening it from foreground or inbox notifications',
        () {
      for (final implementation in [source, foregroundService]) {
        expect(implementation, contains("uri?.path == '/dcr'"));
        expect(implementation,
            contains('invalidate(dcrDetailProvider(reportId))'));
        expect(implementation, contains('invalidate(dcrPageProvider)'));
      }
    });

    test(
        'a mounted DCR page reacts when a notification changes the report query',
        () {
      expect(dcrScreen,
          contains('void didUpdateWidget(covariant DcrScreen oldWidget)'));
      expect(dcrScreen, contains('reportId != oldWidget.initialReportId'));
      expect(dcrScreen, contains('ref.invalidate(dcrDetailProvider(id))'));
      expect(dcrScreen, contains("..remove('report')"));
      expect(dcrScreen, contains('context.replace('));
    });
  });

  group('the tile navigates', () {
    test('an onTap exists at all', () {
      expect(source, contains('onTap:'));
      expect(source, contains('sanitizeNotificationRoute(link)'));
      expect(source, contains('context.push(destination)'));
    });

    test('a notification with no link stays inert', () {
      // Navigating somewhere arbitrary because a link was missing is worse
      // than doing nothing.
      expect(source, contains('_ => null,'));
    });

    test('a blank link counts as no link', () {
      // The API sends `deepLink` as an optional string; an empty one would
      // otherwise push an empty route.
      expect(source, contains('link.trim().isNotEmpty'));
    });

    test('non-field attendance reminders open the actionable Daily Plan', () {
      expect(sanitizeNotificationRoute('/daily-plan'), '/daily-plan');
      for (final implementation in [source, foregroundService]) {
        expect(implementation, contains('uri?.path == AppRoutes.dailyPlan'));
        expect(implementation, contains('invalidate(dailyPlanProvider)'));
      }
    });
  });

  group('the model carries the link', () {
    test('deepLink survives parsing', () {
      final n = AppNotification.fromJson(const {
        'id': 'n1',
        'title': 'Tour plan awaiting approval',
        'body': 'Anita submitted a tour plan for 2026-08. Territory: North.',
        'createdAt': '2026-08-13T10:00:00.000Z',
        'deepLink': '/tour-plan',
        'category': 'manager',
      });
      expect(n.deepLink, '/tour-plan');
      expect(n.category, 'manager');
    });

    test('a notification without one parses to null, not an empty string', () {
      final n = AppNotification.fromJson(const {
        'id': 'n2',
        'title': 'Something',
        'body': 'No link on this one',
        'createdAt': '2026-08-13T10:00:00.000Z',
      });
      expect(n.deepLink, isNull);
    });

    test('copyWith keeps the link when marking read', () {
      // Marking read rebuilds the object; dropping the link there would make
      // the tile inert the moment it was opened.
      final n = AppNotification.fromJson(const {
        'id': 'n3',
        'title': 'T',
        'body': 'B',
        'createdAt': '2026-08-13T10:00:00.000Z',
        'deepLink': '/tour-plan',
      });
      expect(n.copyWith(read: true).deepLink, '/tour-plan');
    });
  });

  group('Tour Plan links name an exact safe record', () {
    test('accepts a validated plan and month', () {
      expect(
        sanitizeNotificationRoute('/tour-plan?plan=plan-123&month=2026-09'),
        '/tour-plan?plan=plan-123&month=2026-09',
      );
    });

    test('rejects malformed or externally hosted Tour Plan links', () {
      expect(
          sanitizeNotificationRoute('/tour-plan?plan=../other&month=2026-09'),
          '/notifications');
      expect(
          sanitizeNotificationRoute(
              'https://evil.example/tour-plan?plan=p1&month=2026-09'),
          '/notifications');
      expect(sanitizeNotificationRoute('/tour-plan?plan=p1&month=2026-13'),
          '/notifications');
    });
  });

  group('workflow notifications open an exact safe record', () {
    test('legacy device alerts open Field Days instead of a missing page', () {
      expect(sanitizeNotificationRoute('/alerts'), '/field-days');
      expect(sanitizeNotificationRoute('/alerts?admin=true'), '/notifications');
    });

    test('accepts an exact Field Day alert and rejects unsafe variants', () {
      expect(
        sanitizeNotificationRoute(
            '/field-days?session=session-123&alert=alert-456'),
        '/field-days?session=session-123&alert=alert-456',
      );
      expect(sanitizeNotificationRoute('/field-days?alert=alert-456'),
          '/notifications');
      expect(
        sanitizeNotificationRoute(
            '/field-days?session=../other&alert=alert-456'),
        '/notifications',
      );
      expect(
        sanitizeNotificationRoute('https://evil.example/field-days?session=s1'),
        '/notifications',
      );
    });

    test('accepts Expense and Primary Order identifiers', () {
      expect(sanitizeNotificationRoute('/expenses?expense=expense-123'),
          '/expenses?expense=expense-123');
      expect(sanitizeNotificationRoute('/orders?order=order-123'),
          '/orders?order=order-123');
      expect(sanitizeNotificationRoute('/order-fulfilment?order=order-123'),
          '/order-fulfilment?order=order-123');
      expect(
          sanitizeNotificationRoute(
              '/stock-requests?view=assigned&purpose=sample&request=request-123'),
          '/stock-requests?view=assigned&purpose=sample&request=request-123');
      expect(
          sanitizeNotificationRoute(
              '/travel-attendance?workday=workday-123&review=review-456'),
          '/travel-attendance?workday=workday-123&review=review-456');
    });

    test('rejects malformed, additional, and externally hosted parameters', () {
      expect(sanitizeNotificationRoute('/expenses?expense=../secret'),
          '/notifications');
      expect(sanitizeNotificationRoute('/orders?order=o1&admin=true'),
          '/notifications');
      expect(sanitizeNotificationRoute('https://evil.example/orders?order=o1'),
          '/notifications');
      expect(
          sanitizeNotificationRoute(
              '/stock-requests?view=other-team&request=request-123'),
          '/notifications');
      expect(
          sanitizeNotificationRoute(
              '/travel-attendance?workday=../other&review=review-456'),
          '/notifications');
      expect(
          sanitizeNotificationRoute('/travel-attendance?workday=workday-123'),
          '/notifications');
    });
  });
}
