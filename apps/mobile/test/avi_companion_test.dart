import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:image/image.dart' as img;

import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/companion/avi_character.dart';
import 'package:pharmarep_mobile/features/companion/avi_header.dart';
import 'package:pharmarep_mobile/features/companion/avi_model.dart';
import 'package:pharmarep_mobile/features/companion/avi_preferences.dart';
import 'package:pharmarep_mobile/features/companion/avi_preview_screen.dart';
import 'package:pharmarep_mobile/features/companion/avi_speech.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
            const MethodChannel('com.neusaat.avenza/avi_audio'),
            (call) async => call.method == 'request' ? true : null);
  });
  setUpAll(() async {
    // Widget tests use Ahem unless fonts are loaded explicitly. Use the actual
    // app fonts so wrapping, header height and review PNGs match the device.
    for (final entry in {
      'Inter': ['assets/fonts/Inter-Variable.ttf'],
      'Poppins': [
        'assets/fonts/Poppins-Regular.ttf',
        'assets/fonts/Poppins-SemiBold.ttf'
      ],
      'MaterialIcons': ['fonts/MaterialIcons-Regular.otf'],
    }.entries) {
      final loader = FontLoader(entry.key);
      for (final path in entry.value) {
        loader.addFont(rootBundle.load(path));
      }
      await loader.load();
    }
  });
  const channel = MethodChannel('flutter_tts');
  final calls = <String>[];
  setUp(() {
    calls.clear();
    SharedPreferences.setMockInitialValues({});
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'getVoices') {
        return [
          {'name': 'English India', 'locale': 'en-IN'},
          {'name': 'French', 'locale': 'fr-FR'},
        ];
      }
      return 1;
    });
  });
  tearDown(() => TestDefaultBinaryMessengerBinding
      .instance.defaultBinaryMessenger
      .setMockMethodCallHandler(channel, null));

  test('preferences are isolated by tenant and user', () async {
    final a = AviPreferencesStore(tenantId: 'a', userId: 'rep');
    final b = AviPreferencesStore(tenantId: 'b', userId: 'rep');
    final c = AviPreferencesStore(tenantId: 'a', userId: 'manager');
    await a.save(const AviPreferences(
        appearance: AviAppearance.curls, hidden: true, reducedMotion: true));
    expect((await a.load()).appearance, AviAppearance.curls);
    expect((await a.load()).hidden, isTrue);
    expect((await b.load()).hidden, isFalse);
    expect((await c.load()).appearance, AviAppearance.classic);
  });

  test('speech is tap-only, filters English voices, and stops', () async {
    final speech = AviSpeech();
    expect(calls, isEmpty);
    final voices = await speech.englishVoices();
    expect(voices.length, 1);
    expect(calls, isNot(contains('speak')));
    await speech.toggle('A short example brief.');
    expect(speech.speaking, isTrue);
    expect(calls.where((c) => c == 'speak').length, 1);
    await speech.toggle('A short example brief.');
    expect(speech.speaking, isFalse);
    expect(calls, contains('stop'));
    speech.dispose();
  });

  test('missing voices keep the briefing readable and never call speak',
      () async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'getVoices') return [];
      return 1;
    });
    final speech = AviSpeech();
    await speech.toggle('The text remains available.');
    expect(speech.error, contains('No English voice'));
    expect(speech.speaking, isFalse);
    expect(calls, isNot(contains('speak')));
    speech.dispose();
  });

  test('inactive speech controllers cannot stop another dashboard briefing',
      () async {
    final active = AviSpeech(), inactive = AviSpeech();
    await active.toggle('A briefing on the active dashboard.');
    await inactive.englishVoices();
    await inactive.stop();
    inactive.dispose();
    expect(active.speaking, isTrue);
    expect(calls, isNot(contains('stop')));
    // ignore: deprecated_member_use
    await TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .handlePlatformMessage(
            'flutter_tts',
            const StandardMethodCodec()
                .encodeMethodCall(const MethodCall('speak.onComplete')),
            (_) {});
    expect(active.speaking, isFalse);
    active.dispose();
  });

  test('audio focus denial keeps speech silent', () async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
            const MethodChannel('com.neusaat.avenza/avi_audio'),
            (call) async => false);
    final speech = AviSpeech();
    await speech.toggle('A brief that should remain text.');
    expect(speech.speaking, isFalse);
    expect(calls, isNot(contains('speak')));
    expect(speech.error, isNotNull);
    speech.dispose();
  });

  test('audio interruption stops speech without automatic restart', () async {
    final speech = AviSpeech();
    await speech.toggle('A short brief.');
    expect(speech.speaking, isTrue);
    // Simulate the Android audio-focus callback over the real platform channel.
    // ignore: deprecated_member_use
    await TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .handlePlatformMessage(
            'com.neusaat.avenza/avi_audio',
            const StandardMethodCodec()
                .encodeMethodCall(const MethodCall('interrupted')),
            (_) {});
    expect(speech.speaking, isFalse);
    expect(calls.where((c) => c == 'speak').length, 1);
    speech.dispose();
  });

  for (final width in [360.0, 390.0, 840.0]) {
    for (final scale in [1.0, 1.8]) {
      testWidgets('header is usable at width $width and text scale $scale',
          (tester) async {
        tester.view.physicalSize = Size(width, 1200);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        var actions = 0;
        for (final scene in aviPreviewScenes) {
          await tester.pumpWidget(MaterialApp(
              theme: AppTheme.light(),
              home: Scaffold(
                body: MediaQuery(
                    data: MediaQueryData(
                        size: Size(width, 1200),
                        textScaler: TextScaler.linear(scale)),
                    child: SingleChildScrollView(
                        child: Padding(
                            padding: const EdgeInsets.all(16),
                            child: AviHeader(
                              presentation: scene,
                              reducedMotion: true,
                              onAction: () => actions++,
                              onSettings: () {},
                              onSpeak: () {},
                            )))),
              )));
          expect(tester.takeException(), isNull,
              reason: '${scene.mood} overflowed');
          expect(find.text(scene.message), findsOneWidget);
          await tester.tap(find.text(scene.actionLabel));
          if (scene.progress == null) {
            expect(find.byType(LinearProgressIndicator), findsNothing);
          }
          if (width == 390 && scale == 1) {
            expect(tester.getSize(find.byType(AviHeader)).height,
                lessThanOrEqualTo(245));
          }
        }
        expect(actions, aviPreviewScenes.length);
      });
    }
  }

  testWidgets('hidden companion keeps settings available and has no character',
      (tester) async {
    var settings = 0;
    await tester.pumpWidget(MaterialApp(
        home: Scaffold(
            body: AviHeader(
      presentation: aviPreviewScenes.first,
      hidden: true,
      onAction: () {},
      onSettings: () => settings++,
      onSpeak: () {},
    ))));
    expect(find.byType(AviCharacter), findsNothing);
    await tester.tap(find.byTooltip('Show or customize Avi'));
    expect(settings, 1);
  });

  testWidgets('reduced motion is static; motion pauses after backgrounding',
      (tester) async {
    await tester.pumpWidget(const MaterialApp(
        home: Scaffold(
            body: AviCharacter(
      key: ValueKey('avi'),
      mood: AviMood.ready,
      gestureId: 'hello',
    ))));
    await tester.pump(const Duration(milliseconds: 100));
    final paintFinder = find.descendant(
        of: find.byType(AviCharacter), matching: find.byType(CustomPaint));
    AviCharacterPainter painter() =>
        tester.widget<CustomPaint>(paintFinder).painter! as AviCharacterPainter;
    await tester.pump(const Duration(milliseconds: 120));
    final before = painter().time;
    await tester.pump(const Duration(milliseconds: 120));
    expect(painter().time, isNot(before));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await tester.pump();
    final paused = painter().time;
    await tester.pump(const Duration(seconds: 1));
    expect(painter().time, paused);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpWidget(const MaterialApp(
        home: Scaffold(
            body: AviCharacter(
      key: ValueKey('avi'),
      reducedMotion: true,
      gestureId: 'hello',
    ))));
    await tester.pump();
    expect(painter().time, 0);
    expect(painter().gesture, 1);
  });

  testWidgets(
      'scrolling out pauses motion and a refreshed event does not replay',
      (tester) async {
    final controller = ScrollController();
    addTearDown(controller.dispose);
    Widget scene() => MaterialApp(
            home: Scaffold(
                body: SingleChildScrollView(
          controller: controller,
          child: const Column(children: [
            AviCharacter(
                mood: AviMood.celebration, gestureId: 'confirmed-visit-1'),
            SizedBox(height: 1600),
          ]),
        )));
    await tester.pumpWidget(scene());
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(seconds: 3));
    final painterFinder = find.descendant(
        of: find.byType(AviCharacter), matching: find.byType(CustomPaint));
    AviCharacterPainter painter() =>
        tester.widget<CustomPaint>(painterFinder).painter!
            as AviCharacterPainter;
    expect(painter().gesture, 1);
    await tester.pumpWidget(scene());
    await tester.pump(const Duration(milliseconds: 200));
    expect(painter().gesture, 1,
        reason: 'the same confirmed event must not replay');
    controller.jumpTo(650);
    await tester.pump();
    expect(painter().time, 0);
    await tester.pump(const Duration(seconds: 1));
    expect(painter().time, 0);
    controller.jumpTo(0);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    expect(painter().gesture, 1);
    expect(painter().time, isNot(0));
  });

  // Opt-in artefacts are rendered from real Flutter widgets, not mock images.
  // flutter test --dart-define=AVI_RENDER=true test/avi_companion_test.dart
  if (const bool.fromEnvironment('AVI_RENDER')) {
    testWidgets('render review screens and character sheet', (tester) async {
      final output = Directory('test_artifacts/avi');
      await tester.runAsync(() => output.create(recursive: true));
      for (final config in [
        (name: 'phone-light', width: 390.0, dark: false, scale: 1.0),
        (name: 'phone-dark', width: 390.0, dark: true, scale: 1.0),
        (name: 'phone-small', width: 360.0, dark: false, scale: 1.0),
        (name: 'large-text', width: 390.0, dark: false, scale: 1.8),
        (name: 'tablet', width: 840.0, dark: false, scale: 1.0),
      ]) {
        tester.view.physicalSize = Size(config.width, 940);
        tester.view.devicePixelRatio = 1;
        final boundary = GlobalKey();
        await tester.pumpWidget(MaterialApp(
          theme: config.dark ? AppTheme.dark() : AppTheme.light(),
          home: MediaQuery(
              data: MediaQueryData(
                  size: Size(config.width, 940),
                  disableAnimations: true,
                  textScaler: TextScaler.linear(config.scale)),
              child: RepaintBoundary(
                  key: boundary,
                  child: AviPreviewScreen(
                      dark: config.dark, onThemeChanged: (_) {}))),
        ));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        await tester.runAsync(() async {
          final image = await (boundary.currentContext!.findRenderObject()!
                  as RenderRepaintBoundary)
              .toImage(pixelRatio: 2);
          final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
          await File('${output.path}/${config.name}.png')
              .writeAsBytes(bytes!.buffer.asUint8List());
          image.dispose();
        });
      }
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
      await tester.runAsync(() async {
        final recorder = ui.PictureRecorder();
        final canvas = Canvas(recorder);
        canvas.drawColor(const Color(0xFFF2F7F6), BlendMode.src);
        for (var row = 0; row < 3; row++) {
          for (var column = 0; column < aviPreviewScenes.length; column++) {
            canvas.save();
            canvas.translate(column * 190.0, row * 270.0);
            AviCharacterPainter(
                    appearance: AviAppearance.values[row],
                    mood: aviPreviewScenes[column].mood,
                    progress: aviPreviewScenes[column].progress,
                    gesture:
                        column == 0 || column == 4 || column == 5 ? 0.5 : 1)
                .paint(canvas, const Size(180, 230));
            final label = TextPainter(
                text: TextSpan(
                    text:
                        '${AviAppearance.values[row].name}\n${aviPreviewScenes[column].mood.name}',
                    style: const TextStyle(
                        color: Color(0xFF24414B),
                        fontFamily: 'Inter',
                        fontSize: 13)),
                textDirection: TextDirection.ltr)
              ..layout();
            label.paint(canvas, const Offset(30, 232));
            label.dispose();
            canvas.restore();
          }
        }
        final picture = recorder.endRecording();
        final image = await picture.toImage(1520, 810);
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        await File('${output.path}/character-sheet.png')
            .writeAsBytes(bytes!.buffer.asUint8List());
        image.dispose();
        picture.dispose();

        // A portable motion review generated from the same native vector rig.
        // GIF loops for reviewing; the app plays each event gesture only once.
        final gif = img.GifEncoder(delay: 10, repeat: 0);
        for (var frame = 0; frame < 60; frame++) {
          final recording = ui.PictureRecorder();
          final drawing = Canvas(recording);
          drawing.drawColor(const Color(0xFFF2F7F6), BlendMode.src);
          for (var look = 0; look < 3; look++) {
            drawing.save();
            drawing.translate(look * 190.0, 0);
            AviCharacterPainter(
              appearance: AviAppearance.values[look],
              mood: look == 0
                  ? AviMood.ready
                  : look == 1
                      ? AviMood.active
                      : AviMood.complete,
              progress: look == 0
                  ? 0
                  : look == 1
                      ? 0.7
                      : 1,
              time: frame / 60,
              gesture: (frame / 19).clamp(0, 1),
              speaking: look == 1,
            ).paint(drawing, const Size(180, 230));
            final text = TextPainter(
                text: TextSpan(
                    text: const [
                      'A little hello',
                      'Tap to hear',
                      'A day well wrapped'
                    ][look],
                    style: const TextStyle(
                        fontFamily: 'Inter',
                        color: Color(0xFF24414B),
                        fontSize: 12)),
                textDirection: TextDirection.ltr)
              ..layout();
            text.paint(drawing, Offset((180 - text.width) / 2, 237));
            text.dispose();
            drawing.restore();
          }
          final picture = recording.endRecording();
          final image = await picture.toImage(570, 268);
          final png = await image.toByteData(format: ui.ImageByteFormat.png);
          gif.addFrame(img.decodePng(png!.buffer.asUint8List())!, duration: 10);
          image.dispose();
          picture.dispose();
        }
        await File('${output.path}/avi-motion.gif').writeAsBytes(gif.finish()!);
      });
    });
  }
}
