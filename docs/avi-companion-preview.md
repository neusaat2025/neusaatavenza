# Avi: live mobile companion and visual reference

The rep and manager dashboards now use the live companion when the server pilot
flag is enabled. The first release uses original bundled Flutter vector artwork
and native animation, not a Rive file. The standalone preview remains available
for design review, with clearly labelled sample numbers.

## Enable the live integration

Deploy the API and build/distribute the **normal `lib/main.dart` mobile app**.
No database migration, separate companion worker, AI service or animation
download is needed. In the API environment set:

```dotenv
AVI_COMPANION_ENABLED=true
AVI_COMPANION_TENANTS=your-pilot-tenant-id
```

Restart the API after changing its environment. Tenant IDs are exact matches,
not display names; an empty allowlist enables all tenants. Keep a narrow pilot
until real-device checks below pass. Turning the flag off restores the existing
header on the next dashboard refresh. Older APIs (404), unauthorized accounts,
and unsupported response versions keep the existing header. Mobile builds can
also omit Avi with `--dart-define=AVI_COMPANION=false`.

`GET /api/v1/dashboard/companion` is authenticated, verifies an active account
and current dashboard/module permissions, and returns private, uncached facts:

- Personal activity only; manager reviews are their **assigned** queue, not a
  total of their entire reporting subtree or an admin-wide approval total.
- Submitted requests stay separate from editable drafts/returned work and from
  reviews. DCR, expense, tour-plan, client-change and stock-request queues use
  recorded ownership, tenant predicates and effective module access. Existing
  approval APIs remain the authority for every decision.
- Approved tour-plan day IDs form the plan denominator; completed server visits
  match by client type and ID. Walk-ins and repeat attempts cannot inflate it.
  No approved plan, zero planned visits, absent report or failed sections cannot
  produce a complete-day message. Missing/disabled sections remain unknown.
- The effective date is Asia/Kolkata, matching this app's Indian field scope.
  Plan/report date-only keys remain UTC midnight; visit timestamps are bounded
  by Indian midnight. Other regional day boundaries need explicit support.
- Returned/draft work precedes assigned reviews; failed sync and active field
  activity take priority. Lists sort by their oldest item; client/stock requests
  deep-link to that exact request, while other workflows open existing screens.

The header refreshes after sync, pull-to-refresh, navigation back, resume and
every minute while visible. It treats reads older than five minutes or a
different effective day as stale. API errors preserve only an in-memory,
identity-scoped snapshot with an offline state; no business facts are persisted
by Avi. Tenant/user changes dispose the old header, cancel its request and stop
speech. Suggested destinations are allowlisted and permissions checked again
before navigation. Existing field check-in and review shortcuts remain intact.

Appearance, visibility, motion and voice preferences are device-local per tenant
and user. Up to 100 seen confirmation IDs persist in that same scope; initial
loading establishes a baseline rather than celebrating historical work. Pending
offline writes never trigger confirmed celebrations. Greeting plays once per
app session/identity; animation pauses off-screen, under another route and in
the background. Hide restores a compact greeting with a restore/settings button.

Speech is tap-only with a visible transcript. Android uses a small native audio
focus bridge because the installed TTS plugin's focus listener does not handle
interruptions. Loss of focus stops the briefing without auto-resume, following
[Android's audio-focus guidance](https://developer.android.com/media/optimize/audio-focus).
No microphone or new background service permission is introduced.

## Run the interactive Flutter preview

From `apps/mobile` on an Android development device:

```powershell
flutter run --target lib/main_avi_preview.dart --dart-define=AVI_PREVIEW=true
```

The explicit entry point and compile-time flag are both required. The normal
`main.dart` never runs the preview or reads its example data. The
preview starts no authentication, tracking, API calls, notification workers, or
business mutations. It is built with the app's Android package identifier, so
use a development device/profile when running it; it is not a production APK.

Use **Try a moment** to review eight scenarios. Use the replay control for a new
preview gesture. Scroll to **Make Avi yours** for three appearances, reduced
motion, hide/show, and available English voices. The top-right theme control
switches light/dark. **Preview larger text** exercises the accessible layout.
The ellipsis in the header scrolls to these settings. Buttons open a preview
explanation; they do not submit work.

Voice is tap-only, with a visible transcript. Missing or failing English voices
leave the text available. A second tap, scenario change, opening a preview
action, app backgrounding, or disposal stops speech. The Android main manifest
includes TTS-service discovery. Voice availability and offline playback still
require testing on the intended devices with installed voice packs.

Preferences are stored under the isolated `design-preview/reviewer` identity.
The live storage adapter uses the signed-in tenant and user. The
prototype's seen-event set lasts for its preview session; persisted server event
deduplication is implemented in the live header.

## Artwork and motion contract

`AviCharacterPainter` is original, editable Flutter vector artwork. It is the
live animation and static/reduced-motion fallback, **not a `.riv` file**.
No placeholder Rive file or unrelated stock mascot is included.

The three looks (Classic, Swept, Curls) share body proportions, tablet, field bag,
route ribbon, colors, and motion logic. Skin and hair are selected explicitly.
The gesture is finite (1.9 seconds), while breathing and blinking have a subtle
six-second idle cycle. Gestures use stable event IDs to avoid replay on rebuild.
Timers pause off-screen, when covered by a modal route, when backgrounded, or
when motion is disabled. Speech adds a simple mouth movement to the same rig.

Storyboard / future Rive handoff:

| Presentation | Pose / movement | Meaning |
| --- | --- | --- |
| ready | Brief wave, then relaxed tablet pose | Ready to start |
| active | Outward guiding hand, steady expression | Work underway |
| attention | Checklist and attentive brows | An action belongs to the user |
| waiting | Resting arm and clock indicator | Someone else holds the request |
| celebration | Brief lifted hand and three small sparkles | A newly confirmed event |
| complete | Finite celebration; final route checkpoint becomes a check | Recorded plan complete |
| review | Violet folder and review badge | Assigned manager decisions |
| offline | Neutral pose and connection indicator | Facts may be outdated |
| speaking overlay | Small mouth movement, idle breathing | Only while TTS is playing |

If Rive is adopted later, its deliverable must be an authored and validated `.riv`, with
the three appearances, these states, a nullable/unknown progress treatment, a
finite greeting/celebration trigger, and a speaking boolean. Store it locally;
retain the Flutter fallback if loading fails. Rive export and real-device
runtime validation are not part of this native-vector release. Runtime reference:
https://rive.app/docs/runtimes/flutter/flutter

## Review artefacts and checks

Generate snapshots from actual Flutter widgets, using the bundled app fonts:

```powershell
flutter test --no-pub --dart-define=AVI_RENDER=true test/avi_companion_test.dart
```

The output in `apps/mobile/test_artifacts/avi/` includes a phone at 360 and 390
logical pixels, dark mode, enlarged text, tablet placement, and a three-look
character/pose sheet. These images use a static pose for reproducibility; run
the preview for movement and voice.

Tests cover responsive header behavior across every scene, unknown progress,
action callbacks, hide/show access, reduced motion, lifecycle pausing,
tenant/user preference isolation, tap-only speech, and absent English voices.
They do not establish device voice quality or lower-end GPU/frame performance.

## Validation and release gates

```powershell
# From apps/api
npm run typecheck
npm run test -- src/services/companion.service.test.ts
# From apps/mobile
flutter test --no-pub test/avi_live_test.dart test/avi_companion_test.dart
flutter build apk --debug --no-pub --target lib/main.dart
```

Automated checks cover tenant predicates, reviewer/no-self filters, module
permissions, date boundaries, verified denominator, partial failure, waiting vs
actionable tasks, offline/pending states, persisted event deduplication, live
rollout fallback and navigation, theme/layout, and speech lifecycle.

Before broad rollout: deploy to a pilot tenant, verify with real MR/manager
accounts, test installed voices offline, interrupt speech with a call/other
audio, switch accounts, and measure scrolling/animation on a lower-powered
device. Check iOS on Apple hardware before publishing its build. Those physical
device and production checks are not replaced by widget tests or an Android
debug build. Use normal release signing/distribution, not the standalone preview.

Sales coaching, regional/conversational speech, detailed lip sync, Rive export
and automatic pilot usage/hide-rate analytics are not implemented in this release.
