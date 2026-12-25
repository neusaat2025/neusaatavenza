import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';
import 'avi_character.dart';
import 'avi_header.dart';
import 'avi_model.dart';
import 'avi_preferences.dart';
import 'avi_speech.dart';

/// An isolated review surface. All numbers are examples and action buttons only
/// open explanations, never visits, requests, or changes to business records.
class AviPreviewScreen extends StatefulWidget {
  const AviPreviewScreen(
      {super.key, required this.dark, required this.onThemeChanged});
  final bool dark;
  final ValueChanged<bool> onThemeChanged;

  @override
  State<AviPreviewScreen> createState() => _AviPreviewScreenState();
}

class _AviPreviewScreenState extends State<AviPreviewScreen>
    with WidgetsBindingObserver {
  final _speech = AviSpeech();
  final _prefsStore =
      AviPreferencesStore(tenantId: 'design-preview', userId: 'reviewer');
  final _scroll = ScrollController();
  var _prefs = const AviPreferences();
  var _scene = 2;
  var _replay = 0;
  var _largeText = false;
  var _loadingPrefs = true;
  var _voiceLoading = false;
  List<Map<String, String>>? _voices;
  final Set<String> _celebrated = {};
  String? _gestureId;
  final _settingsKey = GlobalKey();
  Future<void> _saving = Future.value();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _speech.addListener(_speechChanged);
    _loadPreferences();
    _scroll.addListener(_stopSpeechWhenHidden);
  }

  Future<void> _loadPreferences() async {
    final prefs = await _prefsStore.load();
    if (mounted) {
      setState(() {
        _prefs = prefs;
        _loadingPrefs = false;
      });
    }
  }

  void _speechChanged() {
    if (mounted) setState(() {});
  }

  void _stopSpeechWhenHidden() {
    if (_scroll.offset > 380 && (_speech.speaking || _speech.busy)) {
      unawaited(_speech.stop());
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) unawaited(_speech.stop());
  }

  void _setPreferences(AviPreferences prefs) {
    setState(() => _prefs = prefs);
    if (prefs.hidden) unawaited(_speech.stop());
    _saving =
        _saving.then((_) => _prefsStore.save(prefs)).catchError((Object _) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
            content: Text(
                'This choice is active, but could not be saved on this device.')));
      }
    });
  }

  Future<void> _loadVoices() async {
    setState(() => _voiceLoading = true);
    final voices = await _speech.englishVoices();
    if (mounted) {
      setState(() {
        _voices = voices;
        _voiceLoading = false;
      });
    }
  }

  void _selectScene(int index) {
    unawaited(_speech.stop());
    setState(() {
      _scene = index;
      final id = aviPreviewScenes[index].eventId ??
          (aviPreviewScenes[index].mood == AviMood.ready
              ? 'preview-greeting'
              : null);
      _gestureId = id != null && _celebrated.add(id) ? id : null;
    });
  }

  Future<void> _action(String label) async {
    await _speech.stop();
    if (!mounted) return;
    await showModalBottomSheet<void>(
        context: context,
        useRootNavigator: true,
        showDragHandle: true,
        builder: (context) => SafeArea(
                child: Padding(
              padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
              child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(label, style: AppTextStyles.headingLg),
                    const SizedBox(height: 12),
                    const Text(
                        'Design preview only. In the live dashboard, this button will open the permitted task or request. No work was submitted or changed.'),
                    const SizedBox(height: 16),
                    FilledButton(
                        onPressed: () => Navigator.pop(context),
                        child: const Text('Back to preview')),
                  ]),
            )));
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _scroll.dispose();
    _speech.removeListener(_speechChanged);
    _speech.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scene = aviPreviewScenes[_scene];
    final colors = Theme.of(context).colorScheme;
    return MediaQuery(
      data: MediaQuery.of(context).copyWith(
          textScaler: _largeText
              ? const TextScaler.linear(1.7)
              : MediaQuery.textScalerOf(context)),
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Avenza / Avi', style: AppTextStyles.headingMd),
          actions: [
            IconButton(
                tooltip: widget.dark ? 'Use light theme' : 'Use dark theme',
                onPressed: () => widget.onThemeChanged(!widget.dark),
                icon: Icon(widget.dark
                    ? Icons.light_mode_outlined
                    : Icons.dark_mode_outlined))
          ],
        ),
        body: SafeArea(
            top: false,
            child: SingleChildScrollView(
              controller: _scroll,
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
              child: Center(
                  child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 760),
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (_loadingPrefs)
                        const SizedBox(
                            height: 220,
                            child: Center(child: CircularProgressIndicator()))
                      else
                        AviHeader(
                          presentation: scene,
                          appearance: _prefs.appearance,
                          hidden: _prefs.hidden,
                          reducedMotion: _prefs.reducedMotion,
                          speaking: _speech.speaking,
                          speechBusy: _speech.busy,
                          gestureId: _gestureId,
                          preview: true,
                          onAction: () => _action(scene.actionLabel),
                          onSettings: () {
                            unawaited(_speech.stop());
                            final target = _settingsKey.currentContext;
                            if (target != null) {
                              Scrollable.ensureVisible(target,
                                  duration: _prefs.reducedMotion ||
                                          MediaQuery.disableAnimationsOf(
                                              context)
                                      ? Duration.zero
                                      : const Duration(milliseconds: 280));
                            }
                          },
                          onSpeak: () =>
                              _speech.toggle(scene.brief, voice: _prefs.voice),
                        ),
                      if (_speech.error != null)
                        Padding(
                            padding: const EdgeInsets.only(top: 8),
                            child: Semantics(
                                liveRegion: true,
                                child: Text(_speech.error!,
                                    style: TextStyle(color: colors.error)))),
                      const SizedBox(height: 12),
                      // The existing field check-in position remains below the header.
                      _Panel(
                          child: Row(children: [
                        const Icon(Icons.badge_outlined,
                            color: AppColors.brand500),
                        const SizedBox(width: 10),
                        Expanded(
                            child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                              Text(
                                  scene.mood == AviMood.review
                                      ? 'Manager workspace'
                                      : 'Your field day',
                                  style: AppTextStyles.headingSm),
                              Text(
                                  scene.mood == AviMood.review
                                      ? 'Reviews and team activity'
                                      : 'Check-in stays within easy reach',
                                  style: AppTextStyles.bodySm),
                            ])),
                        IconButton(
                            tooltip: 'Preview field-day action',
                            onPressed: () => _action('Field day'),
                            icon: const Icon(Icons.arrow_forward_rounded)),
                      ])),
                      const SizedBox(height: 16),
                      _Panel(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                            const Text('Today, at a glance',
                                style: AppTextStyles.headingMd),
                            const SizedBox(height: 12),
                            Wrap(spacing: 24, runSpacing: 12, children: [
                              _Metric(
                                  value: scene.mood == AviMood.review
                                      ? '3'
                                      : _scene == 0
                                          ? '0'
                                          : _scene == 5
                                              ? '7'
                                              : _scene == 4
                                                  ? '6'
                                                  : '5',
                                  label: scene.mood == AviMood.review
                                      ? 'Assigned reviews'
                                      : 'Completed visits'),
                              _Metric(
                                  value: _scene == 2 ? '2' : '—',
                                  label: 'Draft reports'),
                              const _Metric(
                                  value: 'Demo', label: 'Example data'),
                            ]),
                          ])),
                      const SizedBox(height: 24),
                      Row(children: [
                        const Expanded(
                            child: Text('Try a moment',
                                style: AppTextStyles.headingLg)),
                        IconButton(
                            tooltip: 'Replay preview gesture',
                            onPressed: () => setState(
                                () => _gestureId = 'replay-${++_replay}'),
                            icon: const Icon(Icons.replay_rounded)),
                      ]),
                      const Text(
                          'Example situations, not live account activity.',
                          style: AppTextStyles.bodySm),
                      const SizedBox(height: 12),
                      Wrap(spacing: 8, runSpacing: 8, children: [
                        for (var i = 0; i < aviPreviewScenes.length; i++)
                          ChoiceChip(
                            labelStyle: AppTextStyles.labelMd.copyWith(
                                color: widget.dark
                                    ? colors.onSurface
                                    : _scene == i
                                        ? AppColors.brand700
                                        : colors.onSurface),
                            checkmarkColor: widget.dark
                                ? AppColors.brand200
                                : AppColors.brand600,
                            label: Text(const [
                              'Ready',
                              'On your round',
                              'Reports to finish',
                              'Awaiting approval',
                              'New completion',
                              'Day complete',
                              'Manager reviews',
                              'Offline'
                            ][i]),
                            selected: _scene == i,
                            onSelected: (_) => _selectScene(i),
                          ),
                      ]),
                      const SizedBox(height: 20),
                      _Panel(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                            const Text('Your spoken brief',
                                style: AppTextStyles.headingMd),
                            const SizedBox(height: 8),
                            Text(scene.brief, style: AppTextStyles.bodyMd),
                            const SizedBox(height: 8),
                            TextButton.icon(
                                onPressed: () => _speech.toggle(scene.brief,
                                    voice: _prefs.voice),
                                icon: Icon(_speech.speaking || _speech.busy
                                    ? Icons.stop_circle_outlined
                                    : Icons.volume_up_outlined),
                                label: Text(_speech.speaking || _speech.busy
                                    ? 'Stop briefing'
                                    : 'Hear this brief')),
                          ])),
                      const SizedBox(height: 24),
                      Text('Make Avi yours',
                          key: _settingsKey, style: AppTextStyles.headingLg),
                      const SizedBox(height: 6),
                      const Text('Same companion. Your choice of look.',
                          style: AppTextStyles.bodySm),
                      const SizedBox(height: 12),
                      Wrap(spacing: 8, runSpacing: 8, children: [
                        for (final look in AviAppearance.values)
                          Semantics(
                            button: true,
                            selected: _prefs.appearance == look,
                            label: '${look.name} appearance',
                            child: InkWell(
                              onTap: () => _setPreferences(
                                  _prefs.copyWith(appearance: look)),
                              borderRadius: BorderRadius.circular(12),
                              child: Container(
                                width: 94,
                                padding: const EdgeInsets.all(8),
                                decoration: BoxDecoration(
                                    borderRadius: BorderRadius.circular(12),
                                    color: _prefs.appearance == look
                                        ? colors.primaryContainer
                                        : colors.surface,
                                    border: Border.all(
                                        color: _prefs.appearance == look
                                            ? colors.primary
                                            : colors.outlineVariant,
                                        width:
                                            _prefs.appearance == look ? 2 : 1)),
                                child: Column(children: [
                                  AviCharacter(
                                      appearance: look,
                                      reducedMotion: true,
                                      size: const Size(70, 88)),
                                  Text(
                                      look.name[0].toUpperCase() +
                                          look.name.substring(1),
                                      style: AppTextStyles.labelMd),
                                  Icon(
                                      _prefs.appearance == look
                                          ? Icons.check_circle
                                          : Icons.circle_outlined,
                                      size: 18,
                                      color: colors.primary),
                                ]),
                              ),
                            ),
                          ),
                      ]),
                      const SizedBox(height: 12),
                      SwitchListTile(
                          contentPadding: EdgeInsets.zero,
                          title: const Text('Reduced motion'),
                          subtitle: const Text(
                              'Keep Avi still. Device accessibility settings also apply.'),
                          value: _prefs.reducedMotion,
                          onChanged: (v) => _setPreferences(
                              _prefs.copyWith(reducedMotion: v))),
                      SwitchListTile(
                          contentPadding: EdgeInsets.zero,
                          title: const Text('Hide companion'),
                          subtitle:
                              const Text('Use a simple greeting instead.'),
                          value: _prefs.hidden,
                          onChanged: (v) =>
                              _setPreferences(_prefs.copyWith(hidden: v))),
                      SwitchListTile(
                          contentPadding: EdgeInsets.zero,
                          title: const Text('Preview larger text'),
                          value: _largeText,
                          onChanged: (v) => setState(() => _largeText = v)),
                      const SizedBox(height: 12),
                      _Panel(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                            const Text('Voice', style: AppTextStyles.headingMd),
                            const SizedBox(height: 6),
                            const Text(
                                'Only speaks when you tap. Available voices depend on this device.',
                                style: AppTextStyles.bodySm),
                            if (_voices == null)
                              TextButton(
                                  onPressed: _voiceLoading ? null : _loadVoices,
                                  child: Text(_voiceLoading
                                      ? 'Finding voices…'
                                      : 'Choose an English voice'))
                            else if (_voices!.isEmpty)
                              const Padding(
                                  padding: EdgeInsets.only(top: 8),
                                  child: Text(
                                      'No English voices available here. The text briefing is always available.'))
                            else ...[
                              const SizedBox(height: 12),
                              DropdownButtonFormField<String>(
                                isExpanded: true,
                                initialValue: _voices!.any((v) =>
                                        v['name'] == _prefs.voice?['name'] &&
                                        v['locale'] == _prefs.voice?['locale'])
                                    ? '${_prefs.voice!['name']}|${_prefs.voice!['locale']}'
                                    : '',
                                decoration: const InputDecoration(
                                    labelText: 'English voice'),
                                items: [
                                  const DropdownMenuItem(
                                      value: '',
                                      child: Text('Device default (English)')),
                                  for (final v in _voices!)
                                    DropdownMenuItem(
                                        value: '${v['name']}|${v['locale']}',
                                        child: Text(
                                            '${v['name']} · ${v['locale']}',
                                            overflow: TextOverflow.ellipsis)),
                                ],
                                onChanged: (value) {
                                  final voice = _voices!
                                      .where((v) =>
                                          '${v['name']}|${v['locale']}' ==
                                          value)
                                      .firstOrNull;
                                  unawaited(_speech.stop());
                                  _setPreferences(_prefs.copyWith(
                                      voice: voice, resetVoice: voice == null));
                                },
                              ),
                            ],
                          ])),
                      const SizedBox(height: 20),
                      Text(
                          'Visual prototype · ${widget.dark ? 'Dark' : 'Light'} theme · No live account connection',
                          style: AppTextStyles.labelMd
                              .copyWith(color: colors.onSurfaceVariant)),
                    ]),
              )),
            )),
      ),
    );
  }
}

class _Panel extends StatelessWidget {
  const _Panel({required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) => Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surface,
          borderRadius: BorderRadius.circular(AppRadius.lg),
          border:
              Border.all(color: Theme.of(context).colorScheme.outlineVariant)),
      child: child);
}

class _Metric extends StatelessWidget {
  const _Metric({required this.value, required this.label});
  final String value;
  final String label;
  @override
  Widget build(BuildContext context) =>
      Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(value, style: AppTextStyles.displayMd),
        const SizedBox(height: 2),
        Text(label, style: AppTextStyles.labelMd),
      ]);
}
