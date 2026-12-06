# Mobile reliability update

This update keeps deployed capture and upload defaults. It does not establish that Avenza caused the whole-device battery losses in the October 30 reports. Compare app-attributed battery measurements and normal working days before changing fleet policy.

## Changes

- Native evidence delivery persists acknowledgements, then yields to WorkManager backoff when a receipt contains `segment_not_synced`. A partially accepted batch no longer immediately replays its blocked remainder within the same worker invocation. Terminal rejections remain retained for review and do not cause an unnecessary retry solely because there were no acknowledgements.
- Normal explicit tracking starts use `serviceStarts`; Android sticky recreation uses `serviceRestarts`. Old builds counted both under restarts, so compare versions carefully.
- Bounded diagnostics add `evidenceDependencyWait`, `evidenceTerminalRejected`, `evidenceOutsideCheckin` and `evidenceSequenceConflict` counts. These count receipt outcomes, not unique lost points. Pending native upload errors are exposed to Flutter; a routine scheduled wait is displayed separately from an actual retry/offline failure.
- Existing shared token refresh, delayed old-token reuse, one-replay limit and session-switch cancellation are verified by auth tests. No new authentication behavior is introduced.
- The cached field configuration now retains its tracking policy. Android receives and persists capture and native upload intervals through its platform channel, including recovery after process recreation.

## Configuration

Optional API environment variables (seconds):

| Variable | Default | Controls |
| --- | --- | --- |
| FIELD_TRACKING_MOVING_SECONDS | 30 | Moving capture request cadence |
| FIELD_TRACKING_STATIONARY_SECONDS | 120 | Stationary cadence when existing tenant adaptive tracking is enabled |
| FIELD_TRACKING_UPLOAD_SECONDS | 60 | Flutter periodic upload opportunity |
| FIELD_TRACKING_NATIVE_UPLOAD_SECONDS | 120 | Native capture-triggered upload opportunity |

Accepted values are whole numbers from 30 through 240. Invalid values retain defaults. Stationary capture cannot be faster than moving capture. This conservative limit leaves the existing five-minute trusted-evidence window unchanged; 15/30/60-minute batching requires a separate evidence-age, health-alert and travel-validation review.

These are global API defaults, not per-device switches. Test interval overrides against a separate test API before changing production; scoped tenant/user activation remains future work. Leave variables unset for this release. If piloting uploads later, coordinate BOTH upload values: either scheduler can initiate delivery while Flutter is alive. Start, resume, explicit sync, checkout, connectivity recovery and WorkManager recovery can upload sooner; these values are not strict delivery schedules. GPS request cadence is also subject to Android scheduling. No new polling or second GPS subscription is added.

Policy changes require an API restart and a subsequent successful `/field-days/config` fetch by an updated app. The provider is kept alive during the app session, so restarting the API does not instantly change an already-running client. Offline clients use cached policy; old apps retain hard-coded native intervals. No tenant override or remote push activation is included.

## Release and pilot

1. Deploy the API first with these variables unset. Its diagnostic schema must accept the new counters before updated apps send them. No database migration is needed.
2. Distribute the updated app to test devices first. Verify active field-day capture with the screen off, offline capture/recovery, token expiry, process recreation and checkout with pending points. Do not clear app storage or its SQLite spool.
3. Pilot with a small employee group for 2-3 working days. Compare device/app battery readings, request/retry counts, rejection categories, route continuity and evidence delivery against the same device's baseline. Battery improvement is not yet measured.
4. Expand only after confirming route and checkout correctness. Rollback the APK if needed while preserving local data; leave API's additive diagnostic schema deployed. Remove any pilot interval variables and restart API to restore server defaults on the next config fetch.

No production deployment or field-day manipulation is performed by this code change.

## Validation

- 26 API tests passed across policy validation, diagnostic ingestion and field-evidence receipts; API typecheck passed.
- 73 Flutter tests passed across auth interception, policy/health state, field-day sessions and live-tracking parity. Updated two stale team-count assertions to the existing `team members` wording.
- Two native receipt-policy tests passed with `:app:testDebugUnitTest`; Android Kotlin compilation passed.
- Focused Flutter analysis passed with no issues; debug APK build passed. Existing Gradle/Kotlin deprecation warnings remain.
- Physical screen-off/offline pilot scenarios and battery improvement have not been measured for this update. Deploy API support first, then install pilot builds.
