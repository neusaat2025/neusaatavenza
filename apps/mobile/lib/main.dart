import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:sentry_flutter/sentry_flutter.dart';
import 'dart:async';

import 'core/config/app_config.dart';
import 'core/api/dio_client.dart';
import 'shared/widgets/app_snack.dart';
import 'core/db/sync_notifier.dart';
import 'core/demo/demo_mode.dart';
import 'core/notifications/notifications_service.dart';
import 'core/preferences/app_preferences.dart';
import 'core/rbac/permissions.dart';
import 'core/router/app_router.dart';
import 'core/theme/app_theme.dart';
import 'core/update/update_service.dart';
import 'features/ai/daily_brief/daily_brief_workmanager.dart';
import 'features/ai/model_manager/model_manager.dart';
import 'features/auth/auth_notifier.dart';
import 'features/auth/auth_state.dart';
import 'features/field_day/field_day_controller.dart';
import 'shared/haptics.dart';
import 'shared/widgets/biometric_gate.dart';
import 'shared/widgets/update_gate.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  try {
    await dotenv.load(fileName: '.env');
  } catch (_) {
    // .env optional; defaults applied via AppConfig
  }
  assert(() {
    debugPrint('[Config] API base URL: ${AppConfig.apiBaseUrl}');
    return true;
  }());
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(statusBarColor: Colors.transparent),
  );
  AppHaptics.init();
  await DemoMode.instance.load();
  // Best-effort schedule of the daily on-device AI brief.
  unawaited(scheduleDailyBriefJob());

  // Phase 6 — Sentry. No-op when SENTRY_DSN is unset (dev). In production
  // the DSN is injected through the .env file or build-time --dart-define.
  final sentryDsn = dotenv.maybeGet('SENTRY_DSN') ?? const String.fromEnvironment('SENTRY_DSN');
  if (sentryDsn.isNotEmpty) {
    await SentryFlutter.init(
      (options) {
        options.dsn = sentryDsn;
        options.environment = const String.fromEnvironment('APP_ENV', defaultValue: 'development');
        options.tracesSampleRate = 0.1;
      },
      appRunner: () => runApp(const ProviderScope(child: PharmaRepApp())),
    );
    return;
  }
  runApp(const ProviderScope(child: PharmaRepApp()));
}

class PharmaRepApp extends ConsumerStatefulWidget {
  const PharmaRepApp({super.key});

  @override
  ConsumerState<PharmaRepApp> createState() => _PharmaRepAppState();
}

class _PharmaRepAppState extends ConsumerState<PharmaRepApp> with WidgetsBindingObserver {
  bool _notificationsStarted = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    ref.listenManual(authNotifierProvider, (previous, next) {
      if (next.valueOrNull?.user != null && !_notificationsStarted) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) unawaited(_initializeNotifications());
        });
      }
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_initializeNotifications());
      // After the first frame, never before it: a launch must not wait on a
      // network round trip to Play or to the release-config endpoint.
      ref.read(updateControllerProvider.notifier).check();
    });
  }

  Future<void> _initializeNotifications() async {
    if (_notificationsStarted) return;
    final AuthState auth;
    try {
      auth = await ref.read(authNotifierProvider.future);
    } catch (_) {
      // A failed restore leaves nobody signed in to register for; the router
      // already sends that state to login. Unawaited, so rethrowing would only
      // surface as an uncaught error.
      return;
    }
    if (!mounted || _notificationsStarted || auth.user == null) return;
    _notificationsStarted = true;
    final notifications = ref.read(notificationsServiceProvider);
    // getInitialMessage is asynchronous. Attach only after it has completed so
    // a cold-start route cannot be parked after the one drain opportunity.
    await notifications.init();
    if (!mounted) return;
    notifications.attachRouter((route) async {
      try { await ref.read(permissionsProvider.notifier).refresh(); } catch (_) { /* Router still fails closed. */ }
      if (mounted) ref.read(routerProvider).go(route);
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  /// Android is asking for memory back. A loaded LLM is by far the largest
  /// thing this process holds — one to three gigabytes — so it goes first, and
  /// is reloaded lazily the next time an AI surface needs it.
  @override
  void didHaveMemoryPressure() {
    super.didHaveMemoryPressure();
    unawaited(ref.read(modelManagerProvider.notifier).releaseModel());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Deliberately NOT on `paused`. Reloading a multi-gigabyte model takes tens
    // of seconds, and `paused` fires every time a rep glances at WhatsApp — so
    // releasing there made the next question look broken. `detached` is the
    // real teardown, and `didHaveMemoryPressure` covers the case that actually
    // matters: Android wanting the memory back.
    if (state == AppLifecycleState.detached) {
      unawaited(ref.read(modelManagerProvider.notifier).releaseModel());
    }
    if (state != AppLifecycleState.resumed) return;
    unawaited(ref
        .read(tokenStorageProvider)
        .snapshot(force: true)
        .then<void>((_) {}, onError: (Object _, StackTrace __) {}));
    // Runs whether or not anyone is signed in: a build below the minimum
    // supported version has to be stopped at the door, and the rep may well be
    // sitting on the login screen. The controller throttles itself, so a rep
    // task-switching does not trigger a check per foreground.
    ref.read(updateControllerProvider.notifier).check();

    final isAuthenticated = ref.read(authNotifierProvider).valueOrNull?.isAuthenticated ?? false;
    if (isAuthenticated) {
      ref.read(permissionsProvider.notifier).refresh();
      ref.read(fieldDayControllerProvider.notifier).refresh();
      ref.read(syncNotifierProvider.notifier).syncIfStale();
    }
  }

  @override
  Widget build(BuildContext context) {
    // Keep a background downloader from outliving a tenant AI shutdown even
    // when no AI screen has been opened in this process.
    ref.listen(permissionsProvider, (_, next) {
      if (next.valueOrNull?.canAi() != true) {
        unawaited(ref.read(modelManagerProvider.notifier).disableForPolicy());
      }
    });
    final router = ref.watch(routerProvider);
    final preferences = ref.watch(appPreferencesProvider);

    // Verify again the moment someone signs in. A device can sit on the login
    // screen for days, and signing in is the point at which the build starts
    // talking to endpoints that may have moved on without it.
    ref.listen(authNotifierProvider, (previous, next) {
      final was = previous?.valueOrNull?.isAuthenticated ?? false;
      final now = next.valueOrNull?.isAuthenticated ?? false;
      if (!was && now) ref.read(updateControllerProvider.notifier).retry();
      if (was != now || previous?.valueOrNull?.user?.id != next.valueOrNull?.user?.id ||
          previous?.valueOrNull?.user?.tenantId != next.valueOrNull?.user?.tenantId) {
        ref.read(syncNotifierProvider.notifier).authenticationChanged();
      }
    });
    // Eagerly initialize the sync notifier so it begins listening to connectivity.
    ref.watch(syncNotifierProvider);
    return MaterialApp.router(
      // One messenger for the whole app, so a snack raised after an await does
      // not depend on the widget that started the action still being mounted.
      scaffoldMessengerKey: rootScaffoldMessengerKey,
      title: AppConfig.appName,
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light(density: preferences.density),
      darkTheme: AppTheme.dark(density: preferences.density),
      themeMode: preferences.themeMode,
      // Outside the biometric gate: an unsupported build must be stopped before
      // it asks for a fingerprint, not after.
      builder: (context, child) => UpdateGate(
        child: BiometricGate(child: child ?? const SizedBox.shrink()),
      ),
      routerConfig: router,
    );
  }
}
