import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

enum AppDensity { comfortable, compact }

class AppPreferences {
  const AppPreferences({
    this.themeMode = ThemeMode.system,
    this.density = AppDensity.comfortable,
    this.biometricLock = false,
    this.railExpanded = true,
  });
  final ThemeMode themeMode;
  final AppDensity density;
  final bool biometricLock;

  /// Tablet nav-rail expanded state. Only consulted on wide layouts, where the
  /// rail is otherwise sized purely by breakpoint with no user control.
  final bool railExpanded;

  AppPreferences copyWith({ThemeMode? themeMode, AppDensity? density, bool? biometricLock, bool? railExpanded}) => AppPreferences(
        themeMode: themeMode ?? this.themeMode,
        density: density ?? this.density,
        biometricLock: biometricLock ?? this.biometricLock,
        railExpanded: railExpanded ?? this.railExpanded,
      );
}

class AppPreferencesNotifier extends StateNotifier<AppPreferences> {
  AppPreferencesNotifier() : super(const AppPreferences()) {
    _load();
  }

  Future<void> _load() async {
    final prefs = await SharedPreferences.getInstance();
    state = AppPreferences(
      themeMode: switch (prefs.getString('theme_mode')) {
        'light' => ThemeMode.light,
        'dark' => ThemeMode.dark,
        _ => ThemeMode.system,
      },
      density: prefs.getString('density') == 'compact' ? AppDensity.compact : AppDensity.comfortable,
      biometricLock: prefs.getBool('biometric_lock') ?? false,
      railExpanded: prefs.getBool('rail_expanded') ?? true,
    );
  }

  Future<void> setThemeMode(ThemeMode value) async {
    state = state.copyWith(themeMode: value);
    await (await SharedPreferences.getInstance()).setString('theme_mode', value.name);
  }

  Future<void> setDensity(AppDensity value) async {
    state = state.copyWith(density: value);
    await (await SharedPreferences.getInstance()).setString('density', value.name);
  }

  Future<void> setBiometricLock(bool value) async {
    state = state.copyWith(biometricLock: value);
    await (await SharedPreferences.getInstance()).setBool('biometric_lock', value);
  }

  Future<void> setRailExpanded(bool value) async {
    state = state.copyWith(railExpanded: value);
    await (await SharedPreferences.getInstance()).setBool('rail_expanded', value);
  }
}

final appPreferencesProvider = StateNotifierProvider<AppPreferencesNotifier, AppPreferences>((_) => AppPreferencesNotifier());
