import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../api/dcr_api.dart';
import '../navigation/app_module.dart';
import '../rbac/permissions.dart';
import '../../features/auth/auth_notifier.dart';
import '../../features/auth/login_screen.dart';
import '../../features/onboarding/onboarding_controller.dart';
import '../../features/onboarding/onboarding_screen.dart';
import '../../features/dashboard/dashboard_screen.dart';
import '../../features/warehouse/warehouse_screen.dart';
import '../../features/orders/order_fulfilment_screen.dart';
import '../../features/visits/visits_list_screen.dart';
import '../../features/visits/visit_detail_screen.dart';
import '../../features/visits/visit_logging_screen.dart';
import '../../features/doctors/doctors_screen.dart';
import '../../features/tour_plan/tour_plan_screen.dart';
import '../../features/coverage/coverage_screen.dart';
import '../../features/detailing/detailing_screen.dart';
import '../../features/elearning/elearning_screen.dart';
import '../../features/events/events_screen.dart';
import '../../features/dcr/dcr_screen.dart';
import '../../features/expenses/expenses_workspace.dart';
import '../../features/expenses/travel_claims_screen.dart';
import '../../features/field_day/travel_attendance_screen.dart';
import '../../features/field_day/payroll_integration_screen.dart';
import '../../features/field_day/payroll_status_screen.dart';
import '../../features/field_day/field_days_screen.dart';
import '../../features/expenses/add_expense_screen.dart';
import '../../features/samples/samples_screen.dart';
import '../../features/rcpa/rcpa_screen.dart';
import '../../features/chemists/chemists_screen.dart';
import '../../features/clients/client_approvals_screen.dart';
import '../../features/stock_requests/stock_requests_screen.dart';
import '../../features/targets/sales_targets_screen.dart';
import '../../features/pob/pob_screen.dart';
import '../../features/prescription_intent/prescription_screen.dart';
import '../../features/live/live_screen.dart';
import '../../features/notifications/notifications_screen.dart';
import '../../features/planner/day_planner_screen.dart';
import '../../features/gamification/leaderboard_screen.dart';
import '../../features/manager/manager_dashboard_screen.dart';
import '../../features/dashboard/role_dashboard_screen.dart';
import '../../features/notices/notices_screen.dart';
import '../../features/tracking/live_tracking_screen.dart';
import '../../features/manager/location_review_screen.dart';
import '../../features/owner/owner_dashboard_screen.dart';
import '../../features/owner/rep_roi_screen.dart';
import '../../features/owner/competitor_radar_screen.dart';
import '../../features/ai/ai_hub_screen.dart';
import '../../features/ai/onboarding/ai_onboarding_screen.dart';
import '../../features/agent/insights/insights_screen.dart';
import '../../features/ai/daily_brief/daily_brief_screen.dart';
import '../../features/ai/model_manager/model_setup_screen.dart';
import '../../features/ai/voice_notes/voice_note_screen.dart';
import '../../features/ai/meeting_recorder/meeting_recorder_screen.dart';
import '../../features/ai/meeting_recorder/meeting_list_screen.dart';
import '../../features/ai/meeting_recorder/meeting_detail_screen.dart';
import '../../features/doctors/doctor_detail_screen.dart';
import '../../features/profile/profile_screen.dart';
import '../api/account_integrity_api.dart';
import '../../features/profile/appeal_screen.dart';
import '../../features/manager/unlock_review_screen.dart';
import '../../features/dr_score/dr_score_screen.dart';
import '../../features/targets/targets_screen.dart';
import '../../features/settings/settings_screen.dart';
import '../../features/batches/batches_screen.dart';
import '../../features/compliance/compliance_screen.dart';
import '../../features/inventory/inventory_screen.dart';
import '../../features/modules/operational_module_screen.dart';
import '../../features/orders/orders_screen.dart';
import '../../features/org/org_chart_screen.dart';
import '../../features/schemes/schemes_screen.dart';
import '../../features/splash/splash_screen.dart';
import '../../features/team/team_screen.dart';
import '../../features/territories/territories_screen.dart';
import '../../features/users/users_screen.dart';
import '../../features/sync/sync_issues_screen.dart';
import '../../features/agent/local_agent_screen.dart';
import '../../shared/widgets/app_shell.dart';

import '../../features/reports/reports_screen.dart';
import '../../features/access/account_hold_screen.dart';
import '../../features/hr_self/my_attendance_screen.dart';
import '../../features/hr_self/my_incentives_screen.dart';
import '../../features/hr_self/my_leave_screen.dart';
import '../../features/hr_self/my_overtime_screen.dart';
import '../../features/hr_self/my_payslips_screen.dart';

class AppRoutes {
  static const String splash = '/splash';
  static const String onboarding = '/onboarding';
  static const String login = '/login';
  static const String dashboard = '/dashboard';
  static const String visits = '/visits';
  static const String visitDetail = '/visits/:id';
  static const String logVisit = '/visits/new';
  static const String doctors = '/doctors';
  static const String dcr = '/dcr';
  static const String expenses = '/expenses';
  static const String addExpense = '/expenses/new';
  static const String samples = '/samples';
  static const String live = '/live';
  static const String fieldDays = '/field-days';
  static const String myDay = '/my-day';
  static const String planner = '/planner';
  static const String leaderboard = '/leaderboard';
  static const String manager = '/manager';
  static const String managerDcrApproval = '/manager/dcr-approval';
  static const String managerLocationReview = '/manager/location-review';
  static const String owner = '/owner';
  static const String ownerRepRoi = '/owner/rep-roi';
  static const String ownerCompetitorRadar = '/owner/competitor-radar';
  static const String notifications = '/notifications';
  static const String aiHub = '/ai-hub';
  static const String aiOnboarding = '/ai/onboarding';
  static const String aiSetup = '/ai/setup';
  static const String aiDailyBrief = '/ai/daily-brief';
  static const String aiVoiceNote = '/ai/voice-note';
  static const String aiMeetings = '/ai/meetings';
  static const String profile = '/profile';
  static const String appeal = '/appeal';
  static const String managerUnlockReview = '/manager/unlock-review';
  static const String drScore = '/dr-score';
  static const String targets = '/targets';
  static const String salesTargets = '/sales-targets';
  static const String settings = '/settings';
  static const String doctorDetail = '/doctors/:id';
  static const String rcpa = '/rcpa';
  static const String chemists = '/chemists';
  static const String chemistDetail = '/chemists/:id';
  static const String pob = '/pob';
  static const String pobNew = '/pob/new';
  static const String prescription = '/prescription';
  static const String tourPlan = '/tour-plan';
  static const String coverage = '/coverage';
  static const String detailing = '/detailing';
  static const String events = '/events';
  static const String accessDenied = '/access-denied';
  static const String notices = '/notices';
  static const String dailyPlan = '/daily-plan';
  static const String stockists = '/stockists';
  static const String farms = '/farms';
  static const String orders = '/orders';
  static const String secondaryOrders = '/secondary-orders';
  static const String schemes = '/schemes';
  static const String elearning = '/elearning';
  static const String inventory = '/inventory';
  static const String batches = '/batches';
  static const String org = '/org';
  static const String territories = '/territories';
  static const String team = '/team';
  static const String users = '/users';
  static const String compliance = '/compliance';
  static const String accessReviews = '/access-reviews';
  static const String insights = '/insights';
  static const String predictions = '/predictions';
  static const String reports = '/reports';
  static const String travelAttendance = '/travel-attendance';
  static const String syncIssues = '/sync-issues';
  static const String agent = '/agent';
  static const String companyPaused = '/company-paused';
  static const String officeStaff = '/office-staff';
}

/// Bridges Riverpod state changes to `GoRouter.refreshListenable`.
///
/// `routerProvider` used to `ref.watch` auth/onboarding/permissions directly,
/// which meant every change — including the routine, data-unchanged
/// `permissions.refresh()` fired on *every* app-resume lifecycle event in
/// `main.dart` — reran the whole `Provider<GoRouter>` builder and constructed
/// a brand-new `GoRouter`. Handing a new `GoRouter` instance to
/// `MaterialApp.router` tears down the navigator and resets to
/// `initialLocation`, so mid-session the app would silently snap back to the
/// dashboard from wherever the user was. `refreshListenable` instead just
/// reruns `redirect` and rebuilds the current route in place, preserving the
/// navigation stack; `redirect` and the route builders below read state with
/// `ref.read` at call time rather than closing over a stale watched value.
class _RouterRefreshNotifier extends ChangeNotifier {
  _RouterRefreshNotifier(Ref ref) {
    ref.listen(authNotifierProvider, (_, __) => notifyListeners());
    ref.listen(onboardingControllerProvider, (_, __) => notifyListeners());
    ref.listen(permissionsProvider, (_, __) => notifyListeners());
  }
}

final routerProvider = Provider<GoRouter>((ref) {
  final refreshNotifier = _RouterRefreshNotifier(ref);
  ref.onDispose(refreshNotifier.dispose);

  return GoRouter(
    navigatorKey: _rootKey,
    // Always start on the splash: the destination isn't knowable until the
    // session has been restored, and starting anywhere else means showing a
    // screen the user may not belong on.
    initialLocation: AppRoutes.splash,
    debugLogDiagnostics: false,
    refreshListenable: refreshNotifier,
    redirect: (context, state) {
      final onboarding = ref.read(onboardingControllerProvider);
      final auth = ref.read(authNotifierProvider);
      final permissionsAsync = ref.read(permissionsProvider);
      final permissions = permissionsAsync.valueOrNull;

      // Hold on the splash until bootstrap has genuinely finished.
      //
      // This is what fixed the "opens on Login, then jumps to Dashboard a few
      // seconds later" flicker. `initialLocation` used to be /dashboard while
      // `auth` was still an unresolved AsyncValue, so `auth.value?.
      // isAuthenticated ?? false` read as *false* and the redirect below sent
      // an already-signed-in user to /login — then bounced them to /dashboard
      // once `/auth/me` came back. The user saw two navigations they should
      // never have seen.
      //
      // `hasValue` (not `isLoading`) is the right signal: it flips once on the
      // first resolution and stays true through later refreshes, so a
      // background token refresh mid-session never throws the user back to the
      // splash.
      // `valueOrNull`: `.value` rethrows on an `AsyncError`, and an exception
      // thrown inside `redirect` breaks navigation for the whole app rather
      // than for one screen.
      final isAuthed = auth.valueOrNull?.isAuthenticated ?? false;

      // A signed-in user also waits for the permission matrix. It decides
      // which modules exist and can redirect the landing route, and the shell
      // renders a bare spinner until it lands — so releasing the splash first
      // would just swap one loading screen for another.
      //
      // `hasError` is excluded deliberately: the shell's permission gate has
      // its own retry UI, and hanging on a splash with no affordance would be
      // worse than reaching it.
      final permissionsPending =
          isAuthed && !permissionsAsync.hasValue && !permissionsAsync.hasError;

      // `hasError` escapes here for the same reason it does for permissions
      // above, and the omission was worse: an `authNotifierProvider` in an
      // error state left `hasValue` false, so `bootstrapping` stayed true for
      // the life of the process and the splash — which starts no work of its
      // own — never released. Treating a failed session restore as "not signed
      // in" sends the rep to the login screen, where they can act.
      final authPending = !auth.hasValue && !auth.hasError;

      final bootstrapping = onboarding == OnboardingStatus.unknown ||
          authPending ||
          permissionsPending;
      final onSplash = state.matchedLocation == AppRoutes.splash;
      if (bootstrapping) return onSplash ? null : AppRoutes.splash;

      // Bootstrap finished: the splash has served its purpose, so send the
      // user wherever they actually belong. Without this branch an
      // authenticated user would sit on the splash forever — none of the
      // rules below move you *off* a route that has no permission
      // requirement, and /splash has none.
      if (onSplash) {
        if (onboarding == OnboardingStatus.pending) return AppRoutes.onboarding;
        // No `?next=` here: bouncing back to the splash after signing in
        // would just re-run this decision.
        return isAuthed ? AppRoutes.dashboard : AppRoutes.login;
      }

      final goingToOnboarding = state.matchedLocation == AppRoutes.onboarding;
      // First-run: show the guided welcome before anything else.
      if (onboarding == OnboardingStatus.pending && !goingToOnboarding) {
        return AppRoutes.onboarding;
      }
      // Already onboarded: never let them back into it.
      if (onboarding == OnboardingStatus.completed && goingToOnboarding) {
        return AppRoutes.login;
      }
      if (goingToOnboarding) return null;

      final goingToLogin = state.matchedLocation == AppRoutes.login;
      if (!isAuthed && !goingToLogin) {
        return '${AppRoutes.login}?next=${Uri.encodeComponent(state.matchedLocation)}';
      }
      if (isAuthed && goingToLogin) return AppRoutes.dashboard;

      if (isAuthed && state.matchedLocation == AppRoutes.fieldDays) {
        final role = auth.valueOrNull?.user?.role;
        if (!const {'manager', 'admin', 'super_admin'}.contains(role)) {
          return '${AppRoutes.accessDenied}?module=Field%20Days';
        }
      }

      // An account under review can reach the appeal and nothing else.
      //
      // The lock was advisory: a banner sat above a fully working app, so a rep
      // whose submissions the server was already rejecting could still walk a
      // route, log visits and file expenses — and only discover the refusal one
      // request at a time. Making the appeal the only reachable screen states
      // the situation once.
      //
      // Reads the existing `accountIntegrityStatusProvider`; the decision about
      // *whether* an account is locked is untouched. Settings and logout stay
      // reachable so a rep is not trapped in the app.
      final locked =
          ref.read(accountIntegrityStatusProvider).valueOrNull?.isRestricted ??
              false;
      if (isAuthed && locked) {
        const allowed = {
          AppRoutes.appeal,
          AppRoutes.settings,
          AppRoutes.profile
        };
        if (!allowed.contains(state.matchedLocation)) return AppRoutes.appeal;
        return null;
      }

      // The company's subscription is paused, or this is an office-staff
      // account: the server refuses the field screens either way, so say why
      // once. Settings and profile stay reachable, as for a locked account.
      if (isAuthed && permissions?.loaded == true &&
          (permissions!.companyInactive || permissions.officeStaff)) {
        final hold = permissions.companyInactive
            ? AppRoutes.companyPaused
            : AppRoutes.officeStaff;
        final allowed = {
          AppRoutes.settings,
          AppRoutes.profile,
          // Office staff may use their own self-service on the phone, each
          // screen only if the plan and their role include it.
          if (!permissions.companyInactive)
            for (final path in AppModules.selfServicePaths)
              if (permissions.can(AppModules.byPath(path)!.id)) path,
        };
        final here = state.matchedLocation;
        if (here != hold && !allowed.contains(here)) return hold;
        return null;
      }
      if ((!(permissions?.companyInactive ?? false) && state.matchedLocation == AppRoutes.companyPaused) ||
          (!(permissions?.officeStaff ?? false) && state.matchedLocation == AppRoutes.officeStaff)) {
        return AppRoutes.dashboard;
      }

      if (isAuthed && permissions?.loaded == true) {
        if (permissions!.isWarehouse) {
          final path = state.matchedLocation;
          const allowed = [
            '/notices',
            '/warehouse',
            '/order-fulfilment',
            '/warehouse-reports',
            '/inventory',
            '/samples',
            '/batches',
            '/stock-requests',
            '/expenses',
            '/payroll-status',
            '/profile',
            '/settings',
            '/notifications'
          ];
          if (!allowed.any((p) => path == p || path.startsWith('$p/'))) {
            return '/warehouse';
          }
        }
        final requirement = _permissionForPath(state.matchedLocation);
        final assignedReviewScreen = const ['manager','admin','super_admin'].contains(auth.valueOrNull?.user?.role) && const ['/expenses','/expenses/travel'].contains(state.matchedLocation);
        final permitted = assignedReviewScreen || requirement == null ||
            permissions.canModule(requirement.module, requirement.level);
        if (state.matchedLocation != AppRoutes.notices &&
            requirement != null &&
            !permitted) {
          if (state.matchedLocation == AppRoutes.dashboard) {
            for (final candidate in AppModules.all) {
              if (permissions.canModule(candidate.id)) {
                return candidate.path;
              }
            }
          }
          return '${AppRoutes.accessDenied}?module=${Uri.encodeComponent(requirement.label)}';
        }
      }
      return null;
    },
    routes: [
      GoRoute(
        path: AppRoutes.splash,
        // A fade rather than the platform's default slide/zoom: the splash is
        // a hand-off, not a place the user navigated to, so it should dissolve
        // into the destination instead of sliding away like a popped page.
        pageBuilder: (_, state) => CustomTransitionPage<void>(
          key: state.pageKey,
          child: const SplashScreen(),
          transitionDuration: const Duration(milliseconds: 350),
          reverseTransitionDuration: const Duration(milliseconds: 250),
          transitionsBuilder: (_, animation, __, child) =>
              FadeTransition(opacity: animation, child: child),
        ),
      ),
      GoRoute(
        path: AppRoutes.onboarding,
        builder: (_, __) => const OnboardingScreen(),
      ),
      GoRoute(
        path: AppRoutes.login,
        builder: (_, __) => const LoginScreen(),
      ),
      GoRoute(
        path: AppRoutes.companyPaused,
        builder: (_, __) => const CompanyPausedScreen(),
      ),
      GoRoute(
        path: AppRoutes.officeStaff,
        builder: (_, __) => const OfficeStaffScreen(),
      ),
      GoRoute(
        path: AppRoutes.accessDenied,
        builder: (_, state) =>
            _AccessDeniedScreen(module: state.uri.queryParameters['module']),
      ),
      ShellRoute(
        builder: (context, state, child) {
          return Consumer(
            builder: (context, ref, _) {
              final permissionsAsync = ref.watch(permissionsProvider);
              // `valueOrNull`, or the `error:` argument below is unreachable:
              // `.value` would rethrow on an `AsyncError` before the gate ever
              // got the chance to render its retry affordance.
              if (permissionsAsync.valueOrNull?.loaded != true) {
                return _PermissionGate(
                  error: permissionsAsync.hasError,
                  onRetry: () =>
                      ref.read(permissionsProvider.notifier).refresh(),
                );
              }
              // `location` is passed explicitly rather than left to
              // `GoRouterState.of(context)`: this subtree rebuilds from the
              // Consumer above, which can run out of step with go_router's own
              // page registry and throw "no GoRouterState above this context".
              return AppShell(location: state.uri.path, child: child);
            },
          );
        },
        routes: [
          GoRoute(
              path: '/warehouse', builder: (_, __) => const WarehouseScreen()),
          GoRoute(
              path: '/order-fulfilment',
              builder: (_, state) => OrderFulfilmentScreen(
                  orderId: state.uri.queryParameters['order'],
                  view: state.uri.queryParameters['view'],
                  stateFilter: state.uri.queryParameters['status'] ??
                      state.uri.queryParameters['state'])),
          GoRoute(
              path: '/warehouse-reports',
              builder: (_, __) => const ReportsScreen(workspace: 'warehouse')),
          GoRoute(
            path: AppRoutes.dashboard,
            builder: (_, __) => RoleDashboardScreen(
                fallback: switch (
                    ref.read(authNotifierProvider).valueOrNull?.user?.role) {
              'manager' => const ManagerDashboardScreen(),
              'admin' || 'super_admin' => const OwnerDashboardScreen(),
              _ => const DashboardScreen(),
            }),
          ),
          GoRoute(
            path: AppRoutes.visits,
            builder: (_, __) => const VisitsListScreen(),
            routes: [
              GoRoute(
                path: 'new',
                parentNavigatorKey: _rootKey,
                // `?doctorId=` was already being sent by the Day Planner and
                // the doctor detail screen, but this builder discarded both
                // context and state — so every deep link dropped the doctor and
                // made the rep search for them again. `?mode=plan` schedules a
                // future visit instead of logging one that happened.
                builder: (_, state) => VisitLoggingScreen(
                  doctorId: state.uri.queryParameters['doctorId'],
                  // Any client type, so a chemist or stockist stop opens with
                  // the right client already chosen rather than a search box.
                  targetType: state.uri.queryParameters['targetType'],
                  targetId: state.uri.queryParameters['targetId'],
                  targetName: state.uri.queryParameters['targetName'],
                  plan: state.uri.queryParameters['mode'] == 'plan',
                ),
              ),
              GoRoute(
                path: ':id',
                parentNavigatorKey: _rootKey,
                builder: (context, state) => VisitDetailScreen(
                  visitId: state.pathParameters['id'] ?? '',
                ),
              ),
            ],
          ),
          GoRoute(
            path: AppRoutes.doctors,
            builder: (_, __) => const DoctorsScreen(),
            routes: [
              GoRoute(
                path: ':id',
                parentNavigatorKey: _rootKey,
                builder: (context, state) => DoctorDetailScreen(
                  doctorId: state.pathParameters['id'] ?? '',
                ),
              ),
            ],
          ),
          GoRoute(
            path: AppRoutes.dcr,
            builder: (_, state) => DcrScreen(
              initialReportId: state.uri.queryParameters['report'],
              initialScope: state.uri.queryParameters['scope'],
              initialStatus: switch (state.uri.queryParameters['status']) {
                'draft' => DcrStatus.draft,
                'approved' => DcrStatus.approved,
                'rejected' => DcrStatus.rejected,
                'submitted' || 'pending' => DcrStatus.pending,
                _ => null,
              },
            ),
          ),
          GoRoute(
            path: AppRoutes.expenses,
            builder: (_, state) => ExpensesWorkspace(
                expenseId: state.uri.queryParameters['expense'],
                initialScope: state.uri.queryParameters['scope'],
                initialTab: state.uri.queryParameters['tab']),
            routes: [
              GoRoute(
                path: 'travel',
                parentNavigatorKey: _rootKey,
                builder: (_, state) => TravelClaimsScreen(
                    claimId: state.uri.queryParameters['claim']),
              ),
              GoRoute(
                path: 'new',
                parentNavigatorKey: _rootKey,
                builder: (_, __) => const AddExpenseScreen(),
              ),
            ],
          ),
          GoRoute(
            path: AppRoutes.samples,
            builder: (_, __) => const SamplesScreen(),
          ),
          // The manager's team map. This used to switch on role and hand
          // non-managers `LiveScreen` instead — but `mr` holds `live: none`, so
          // that branch was unreachable and the rep's own route panel shipped
          // with no way in. `LiveScreen` now has its own route and module below.
          GoRoute(
            path: AppRoutes.live,
            builder: (_, __) => const LiveTrackingScreen(),
          ),
          GoRoute(
            path: AppRoutes.fieldDays,
            builder: (_, state) => FieldDaysScreen(
              initialSessionId: state.uri.queryParameters['session'],
              initialAlertId: state.uri.queryParameters['alert'],
            ),
          ),
          // The rep's own route and stops — gated on `my_day`, not `live`.
          GoRoute(
            path: AppRoutes.myDay,
            builder: (_, __) => const LiveScreen(),
          ),
          GoRoute(
            path: AppRoutes.planner,
            builder: (_, __) => const DayPlannerScreen(),
          ),
          GoRoute(
            path: AppRoutes.tourPlan,
            builder: (_, state) => TourPlanScreen(
              initialMonth: state.uri.queryParameters['month'],
              planToOpen: state.uri.queryParameters['plan'],
            ),
          ),
          GoRoute(
            path: AppRoutes.coverage,
            builder: (_, __) => const CoverageScreen(),
          ),
          GoRoute(
            path: AppRoutes.detailing,
            builder: (_, __) => const DetailingScreen(),
          ),
          GoRoute(
            path: AppRoutes.events,
            builder: (_, __) => const EventsScreen(),
          ),
          // E-Learning fell through to the generic module screen, whose
          // presentation spec read `category`, `duration` and `progress` —
          // none of which `/elearning/courses` returns. It rendered a list of
          // titles with blank subtitles and no way to open material or sit
          // the assessment, so the module was unusable on mobile.
          GoRoute(
            path: AppRoutes.elearning,
            builder: (_, __) => const ELearningScreen(),
          ),
          GoRoute(
            path: AppRoutes.leaderboard,
            builder: (_, __) => const LeaderboardScreen(),
          ),
          GoRoute(
            path: AppRoutes.manager,
            builder: (_, __) =>
                const RoleDashboardScreen(fallback: ManagerDashboardScreen()),
          ),
          GoRoute(
            path: AppRoutes.managerDcrApproval,
            // Compatibility for existing AI suggestions, bookmarks and push
            // payloads. The old swipe-card screen received only list-summary
            // fields; the canonical DCR screen opens the full day review.
            builder: (_, __) =>
                const DcrScreen(initialStatus: DcrStatus.pending),
          ),
          GoRoute(
            path: AppRoutes.managerLocationReview,
            builder: (_, __) => const LocationReviewScreen(),
          ),
          GoRoute(
            path: AppRoutes.owner,
            builder: (_, __) =>
                const RoleDashboardScreen(fallback: OwnerDashboardScreen()),
          ),
          GoRoute(
            path: AppRoutes.ownerRepRoi,
            builder: (_, __) => const RepRoiScreen(),
          ),
          GoRoute(
            path: AppRoutes.ownerCompetitorRadar,
            builder: (_, __) => const CompetitorRadarScreen(),
          ),
          GoRoute(
            path: AppRoutes.profile,
            builder: (_, __) => const ProfileScreen(),
          ),
          GoRoute(
            path: AppRoutes.appeal,
            builder: (_, __) => const AppealScreen(),
          ),
          GoRoute(
            path: AppRoutes.managerUnlockReview,
            builder: (_, __) => const UnlockReviewListScreen(),
          ),
          GoRoute(
            path: AppRoutes.drScore,
            builder: (_, __) => const DrScoreScreen(),
          ),
          GoRoute(
            path: AppRoutes.targets,
            builder: (_, __) => const TargetsScreen(),
          ),
          GoRoute(
            path: AppRoutes.salesTargets,
            builder: (_, __) => const SalesTargetsScreen(),
          ),
          GoRoute(
            path: AppRoutes.settings,
            builder: (_, __) => const SettingsScreen(),
          ),
          GoRoute(
            path: AppRoutes.notifications,
            builder: (_, __) => const NotificationsScreen(),
          ),
          GoRoute(
            path: AppRoutes.aiHub,
            builder: (_, __) => const AiHubScreen(),
          ),
          GoRoute(
            path: AppRoutes.rcpa,
            builder: (_, __) => const RcpaScreen(),
          ),
          GoRoute(
            path: AppRoutes.chemists,
            builder: (_, __) => const ChemistsScreen(),
            routes: [
              GoRoute(
                path: ':id',
                parentNavigatorKey: _rootKey,
                builder: (_, state) => Scaffold(
                  appBar: AppBar(title: const Text('Chemist')),
                  body: Center(child: Text(state.pathParameters['id'] ?? '')),
                ),
              ),
            ],
          ),
          GoRoute(
              path: '/client-approvals',
              builder: (_, state) => ClientApprovalsScreen(
                  requestId: state.uri.queryParameters['request'],
                  initialView: state.uri.queryParameters['view'],
                  initialStatus: state.uri.queryParameters['status'])),
          GoRoute(
              path: '/travel-attendance',
              builder: (_, state) => TravelAttendanceScreen(
                  workdayId: state.uri.queryParameters['workday'],
                  reviewId: state.uri.queryParameters['review'])),
          GoRoute(
              path: '/settings/integrations/payroll',
              builder: (_, __) => const PayrollIntegrationScreen()),
          GoRoute(
              path: '/payroll-status',
              builder: (_, state) => PayrollStatusScreen(
                  requestId: state.uri.queryParameters['request'])),
          GoRoute(
              path: '/stock-requests',
              builder: (_, state) => StockRequestsScreen(
                  requestId: state.uri.queryParameters['request'],
                  purpose: state.uri.queryParameters['purpose'],
                  view: state.uri.queryParameters['view'],
                  status: state.uri.queryParameters['status'])),
          GoRoute(
            path: AppRoutes.pob,
            builder: (_, __) => const PobScreen(),
            routes: [
              GoRoute(
                path: 'new',
                parentNavigatorKey: _rootKey,
                builder: (_, state) => Scaffold(
                  body: CreatePobSheet(
                      customerType: state.uri.queryParameters['customerType'],
                      customerId: state.uri.queryParameters['customerId'],
                      customerName: state.uri.queryParameters['customerName']),
                ),
              ),
            ],
          ),
          GoRoute(
            path: AppRoutes.prescription,
            builder: (_, __) => const PrescriptionScreen(),
          ),
          GoRoute(
              path: AppRoutes.syncIssues,
              builder: (_, __) => const SyncIssuesScreen()),
          GoRoute(
              path: AppRoutes.agent,
              builder: (_, __) => const LocalAgentScreen()),
          GoRoute(
              path: AppRoutes.dailyPlan,
              builder: (_, __) => const DayPlannerScreen()),
          GoRoute(
              path: AppRoutes.secondaryOrders,
              builder: (_, __) => const PobScreen()),
          GoRoute(
              path: AppRoutes.accessReviews,
              builder: (_, __) => const UnlockReviewListScreen()),
          // Was the AI hub — four tiles that launched other screens, with
          // nothing on it that was an insight and no difference between a rep
          // and an owner.
          GoRoute(
              path: AppRoutes.insights,
              builder: (_, __) => const InsightsScreen()),
          // Schemes has its own screen: the generic module form cannot express
          // conditions/benefits, whose shape depends on the scheme type.
          GoRoute(
              path: AppRoutes.schemes,
              builder: (_, __) => const SchemesScreen()),
          // Primary orders needs line items, a stockist picker, a credit-limit
          // check and a status/payment workflow — the same reasons secondary
          // orders (POB) already has its own screen above.
          GoRoute(
              path: AppRoutes.orders,
              builder: (_, state) =>
                  OrdersScreen(orderId: state.uri.queryParameters['order'])),
          // Inventory Hub is five tabs (company/stockist/chemist/expiry/gap)
          // with GRN, stock-adjust, and product CRUD — nothing a generic
          // module form can express. Batch Tracker is its own screen for the
          // same reason, including the recall confirmation workflow.
          GoRoute(
              path: AppRoutes.inventory,
              builder: (_, state) => InventoryScreen(
                  lowStockOnly:
                      state.uri.queryParameters['lowStock'] == 'true')),
          GoRoute(
              path: AppRoutes.batches,
              builder: (_, state) => BatchesScreen(
                  expiringWithinDays: int.tryParse(
                      state.uri.queryParameters['expiringWithinDays'] ?? ''))),
          GoRoute(
              path: AppRoutes.org, builder: (_, __) => const OrgChartScreen()),
          GoRoute(
              path: AppRoutes.territories,
              builder: (_, __) => const TerritoriesScreen()),
          GoRoute(path: AppRoutes.team, builder: (_, __) => const TeamScreen()),
          // Users needs role assignment and rep→territory mapping, neither of
          // which the generic module form can express.
          GoRoute(
              path: AppRoutes.users, builder: (_, __) => const UsersScreen()),
          // Location compliance needs a summary, a status filter, a review
          // action and a GPS-trail map — the generic screen could only dump
          // the raw flagged-visit list.
          GoRoute(
              path: AppRoutes.compliance,
              builder: (_, __) => const ComplianceScreen()),
          // Notices fell through to the generic module screen, whose fallback
          // presentation spec matched only `createdAt` for the subtitle — so
          // the board listed titles above raw ISO timestamps and never showed
          // the message body, the author, the audience or the draft state.
          GoRoute(
            path: AppRoutes.notices,
            builder: (_, state) =>
                NoticesScreen(postId: state.uri.queryParameters['post']),
          ),
          // Reports has its own screen: the generic module screen renders a
          // list from one endpoint, and reports needs a searchable catalogue
          // plus a downloads tab. It used to point at `/reports/audit`, so the
          // module showed a log of past downloads rather than the reports.
          GoRoute(
            path: AppRoutes.reports,
            builder: (_, __) => const ReportsScreen(),
          ),
          // Employee self-service (HRMS mobile spec 6.7–6.16).
          GoRoute(path: '/my-leave', builder: (_, __) => const MyLeaveScreen()),
          GoRoute(path: '/my-attendance', builder: (_, __) => const MyAttendanceScreen()),
          GoRoute(path: '/my-overtime', builder: (_, __) => const MyOvertimeScreen()),
          GoRoute(path: '/my-payslips', builder: (_, __) => const MyPayslipsScreen()),
          GoRoute(path: '/my-incentives', builder: (_, __) => const MyIncentivesScreen()),
          for (final path in const [
            AppRoutes.stockists,
            AppRoutes.farms,
            AppRoutes.predictions,
          ])
            GoRoute(
              path: path,
              builder: (_, __) => OperationalModuleScreen(
                key: ValueKey(path),
                module: AppModules.byPath(path)!,
              ),
            ),
        ],
      ),
      // Full-screen AI routes (outside the bottom-nav shell)
      GoRoute(
          path: AppRoutes.aiOnboarding,
          builder: (_, __) => const AiOnboardingScreen()),
      GoRoute(
          path: AppRoutes.aiSetup,
          builder: (_, __) => const ModelSetupScreen()),
      GoRoute(
          path: AppRoutes.aiDailyBrief,
          builder: (_, __) => const DailyBriefScreen()),
      GoRoute(
          path: AppRoutes.aiVoiceNote,
          builder: (_, __) => const VoiceNoteScreen()),
      GoRoute(
        path: AppRoutes.aiMeetings,
        builder: (_, __) => const MeetingListScreen(),
        routes: [
          GoRoute(
              path: 'new', builder: (_, __) => const MeetingRecorderScreen()),
          GoRoute(
            path: ':id',
            builder: (context, state) =>
                MeetingDetailScreen(id: state.pathParameters['id'] ?? ''),
          ),
        ],
      ),
    ],
    errorBuilder: (context, state) => Scaffold(
      body: Center(child: Text('Route not found: ${state.matchedLocation}')),
    ),
  );
});

/// The app's root navigator.
///
/// Public so that dialogs raised from short-lived widgets can be shown from a
/// context that outlives them. `showDialog` captures the inherited widgets of
/// whatever context it is given and re-applies them inside the overlay; if that
/// context's element is deactivated while the dialog is still up — a list row
/// rebuilt away, say — those inherited elements are torn down with the dialog
/// still depending on them, which trips `_dependents.isEmpty` in
/// `InheritedElement.debugDeactivated()`.
final rootNavigatorKey = GlobalKey<NavigatorState>(debugLabel: 'root');

/// Kept as the original name for the many `parentNavigatorKey:` references.
final _rootKey = rootNavigatorKey;

typedef _RoutePermission = ({String module, AccessLevel level, String label});

_RoutePermission? _permissionForPath(String location) {
  if (location == '/settings/integrations/payroll') {
    return (
      module: 'integrations',
      level: AccessLevel.full,
      label: 'HRMS sync status'
    );
  }
  final module = AppModules.forPath(location);
  if (module != null) {
    final level =
        location.endsWith('/new') ? AccessLevel.write : AccessLevel.read;
    return (module: module.id, level: level, label: module.label);
  }
  if (location.startsWith(AppRoutes.pob)) {
    return (
      module: 'secondary_orders',
      level: location.endsWith('/new') ? AccessLevel.write : AccessLevel.read,
      label: 'Secondary Orders'
    );
  }
  if (location == AppRoutes.prescription) {
    return (module: 'rcpa', level: AccessLevel.write, label: 'RCPA');
  }
  if (location == AppRoutes.managerDcrApproval) {
    return (module: 'dcr', level: AccessLevel.full, label: 'DCR approvals');
  }
  if (location == AppRoutes.managerLocationReview ||
      location == AppRoutes.managerUnlockReview) {
    return (module: 'compliance', level: AccessLevel.full, label: 'Compliance');
  }
  if (location == AppRoutes.drScore) {
    return (
      module: 'doctors',
      level: AccessLevel.read,
      label: 'Doctor relationships'
    );
  }
  if (location == AppRoutes.targets) {
    return (module: 'coverage', level: AccessLevel.read, label: 'Targets');
  }
  if (location == AppRoutes.salesTargets) {
    return (module: 'targets', level: AccessLevel.read, label: 'Sales Targets');
  }
  if (location == AppRoutes.aiHub || location.startsWith('/ai/')) {
    return (module: 'ai_agent', level: AccessLevel.read, label: 'My Agent');
  }
  if (location == AppRoutes.owner || location.startsWith('/owner/')) {
    return (module: 'analytics', level: AccessLevel.read, label: 'Analytics');
  }
  if (location == AppRoutes.manager) {
    return (module: 'dashboard', level: AccessLevel.read, label: 'Dashboard');
  }
  return null;
}

class _PermissionGate extends StatelessWidget {
  const _PermissionGate({required this.error, required this.onRetry});
  final bool error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: error
              ? Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(Icons.shield_outlined, size: 48),
                      const SizedBox(height: 16),
                      Text('Access could not be verified',
                          style: Theme.of(context).textTheme.titleLarge),
                      const SizedBox(height: 8),
                      const Text('Connect to the internet and try again.',
                          textAlign: TextAlign.center),
                      const SizedBox(height: 20),
                      FilledButton.icon(
                          onPressed: onRetry,
                          icon: const Icon(Icons.refresh),
                          label: const Text('Retry')),
                    ],
                  ),
                )
              : const CircularProgressIndicator(),
        ),
      ),
    );
  }
}

class _AccessDeniedScreen extends StatelessWidget {
  const _AccessDeniedScreen({this.module});
  final String? module;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.lock_outline, size: 52),
                const SizedBox(height: 16),
                Text('Access unavailable',
                    style: Theme.of(context).textTheme.headlineSmall),
                const SizedBox(height: 8),
                Text(
                  module == null
                      ? 'Your role does not have access to this area.'
                      : 'Your role does not have access to $module.',
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 20),
                FilledButton.icon(
                    onPressed: () => context.go(AppRoutes.dashboard),
                    icon: const Icon(Icons.home_outlined),
                    label: const Text('Go to dashboard')),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
