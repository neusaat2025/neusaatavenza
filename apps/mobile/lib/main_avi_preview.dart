import 'package:flutter/material.dart';

import 'core/theme/app_theme.dart';
import 'features/companion/avi_preview_screen.dart';

/// Explicit preview entry point. main.dart and production routes never import
/// this file or its sample data. No Firebase, login, API or tracking is started.
void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const AviPreviewApp());
}

class AviPreviewApp extends StatefulWidget {
  const AviPreviewApp({super.key});
  @override
  State<AviPreviewApp> createState() => _AviPreviewAppState();
}

class _AviPreviewAppState extends State<AviPreviewApp> {
  bool _dark = false;
  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Avi · design preview',
        debugShowCheckedModeBanner: false,
        theme: AppTheme.light(),
        darkTheme: AppTheme.dark(),
        themeMode: _dark ? ThemeMode.dark : ThemeMode.light,
        home: const bool.fromEnvironment('AVI_PREVIEW')
            ? AviPreviewScreen(
                dark: _dark, onThemeChanged: (v) => setState(() => _dark = v))
            : const Scaffold(
                body: Center(
                    child: Text(
                        'Avi preview is disabled. Build with AVI_PREVIEW=true.'))),
      );
}
