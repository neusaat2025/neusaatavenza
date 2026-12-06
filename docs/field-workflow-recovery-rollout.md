# Field workflow and recovery rollout

Deploy the API before the mobile release. No PostgreSQL migration is required.
SQLite upgrades preserve pending rows and add queue ownership, dependencies,
and expiring delivery leases. Android spool upgrades preserve points and keep
sequence allocation in the same transaction as capture persistence.
Foreground and background engines share a refresh lease so rotating tokens
cannot race each other; its expiration recovers an interrupted refresh.

## Tenant switches

Both switches are boolean keys in `Tenant.settings`, disabled unless explicitly
set to true. Preserve all other tenant settings when enabling them.

| Setting | Behaviour |
| --- | --- |
| `simplifiedFieldWorkflow` | Arrival records check-in without a client photo; completed visits complete their matching checked-in stop transactionally. Visit-specific selfie gating is disabled. Attendance start/resume/end selfie gates remain in force. |
| `adaptiveFieldTracking` | Android stationary capture uses a 120-second cadence after a reliable low-speed fix. Moving capture remains approximately 30 seconds. |

Enable the simplified workflow for a pilot tenant first. Enable adaptive capture
separately after comparing the same journey on the same physical tablet.
The app caches accepted configuration for offline use. It refreshes on a new
session; use an online app restart for a deliberate configuration change.

## Recovery behaviour

Business mutations are scoped to employee and tenant. Logout clears screen
caches but retains owned pending mutations. The foreground recovery sweep and
network-constrained background worker replay eligible work automatically.
Transient failures do not exhaust a retry counter. Terminal server decisions
remain visible under Sync Issues. Dependencies remain blocked until their
prerequisite is acknowledged. Delivery leases expire after process interruption.

Visits and stop actions persist their identity before online delivery. A delayed
delivery window avoids a foreground attempt racing a background replay. Replays
use the same identity after a lost response. The existing DCR and sample
validation remains authoritative.

Android keeps newly captured evidence in its native spool; Flutter does not
copy/delete it into a competing outbox. Previously imported Flutter evidence
continues through the legacy Dart drain. Native uploads use session credentials,
acknowledge exact sequences and continue across batches and checkout. Rejected
points remain stored and appear in Sync Issues. A changed session credential
automatically re-enables credential-related rejections.

## Local verification

- API typecheck/production build passed.
- Focused API regression suites passed (96 cases across attendance, evidence,
  visit/sample validation and offline mutation replay).
- Focused Flutter tests passed (122 cases, including cache isolation and delayed
  token responses); targeted Flutter static analysis passed.
- Android `:app:compileDebugKotlin` passed after dependency resolution. Existing
  dependency deprecation warnings remain. No release bundle was generated.

## Required physical-device checks

- Test six hours without internet, restoration without changing Wi-Fi type,
  checkout with backlog, duplicate responses, app restart and account switching.
- Check workday selfies still apply, client arrival has no camera, and saving a
  visit completes the correct stop once with no duplicate sample movement.
- Compare tablet battery use and recorded route quality before enabling adaptive
  capture. Verify stationary fixes, walking/driving, Samsung restrictions and
  unavailable GPS hardware separately.
- Test iOS background execution on a physical device. Background scheduling is
  controlled by the OS; force-stop and missing permissions cannot be repaired
  while execution is prohibited.
- Confirm delayed evidence resolves gap warnings and critical integrity events
  continue to reach the existing manager scope.

Rollback: disable pilot switches before reverting mobile/API images. Retain the
additive local schema and all unacknowledged rows. A rollback build must support
SQLite version 15 and Android spool version 3; an older binary that attempts a
database downgrade is not a safe rollback target.
