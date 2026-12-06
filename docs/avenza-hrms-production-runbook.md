# Avenza-HRMS travel, attendance and payroll integration runbook

Status: **configuration, controlled testing and production activation guide**  
Audience: Avenza administrators, HRMS administrators, payroll administrators, deployment engineers and support teams  
Last reviewed against the code: **16 September 2026**

This is the operational source of truth for configuring and validating the Avenza-HRMS integration. It explains the required setup order, why every setting exists, which values are mandatory, why a dropdown may be empty, how to test safely in shadow mode and how to enable a controlled production pilot.

> Important: do not start in Live mode. Complete the shadow-mode checks and the go-live checklist first. HRMS **Mark Paid** is only a settlement signal; this integration does not execute a bank transfer.

## 1. What the integration does

### Approved-work attendance pilot (November 2026)

Existing connections retain their attendance behavior until explicitly adopted.
Deploy the HRMS backend with capability `approved-work-attendance-v1` first.
Then deploy the Avenza API and worker, apply Prisma migration
`20261104010000_approved_work_attendance` with the normal production migration
procedure, regenerate Prisma, and deploy web/mobile. No API-key replacement is
needed when the existing connection and scopes are valid. No HRMS schema change
is required for this additive JSON contract.

In **Avenza → Settings → Integrations → HRMS workspace → Settings**, use **Sync
now**, then **Automatic attendance from approved work**. Choose the pilot work-date
boundary and enter an audit reason. A fresh capability import and successful
configuration acknowledgment (within ten minutes) are required. The boundary is
saved once; deployment alone does not adopt a connection. Existing worker sync
flags must remain enabled for the selected shadow/live mode.

- Field days need an approved plan, an approved daily DCR, at least one completed
  call in that DCR's approved visit set, and at least 1,000 verified metres.
- Office, meeting, training and travel days use the approved work type, a recorded
  session and the employee's existing activity-completion confirmation.
- Leave and holidays remain HRMS calendar decisions.
- GPS-quality, connectivity and unfinished-checkout diagnostics do not create an
  attendance approval. Missing business requirements remain pending. Missing
  received data produces one operational inbox alert after 24 hours from the end
  of the work date in the session timezone. Server approval-snapshot problems go
  to integration administrators; device-data reminders go to the employee.
- DCR approval triggers recalculation; the startup/five-minute worker sweep repairs
  missed triggers and retires obsolete open attendance reviews and notifications.
  Previous decisions remain in the history. Already received legacy days retain
  their original processing; adoption does not replay them or rewrite paid data.
- HRMS evaluates the assessment for both shadow attendance and live posting.
  Legacy mileage still uses its original qualification rules; attendance alone
  never authorizes mileage, travel claims or general-expense payments.

Pilot acceptance: approve a field DCR with one completed call and at least 1 km
verified travel while checkout/GPS warnings remain. Within the next worker run,
confirm **Shadow preview** (or **Delivered to HRMS** for an already live attendance
connection), zero new attendance-review tasks, and unchanged payment controls.
Repeat the evidence upload and verify no new approval request. Also check a pending
DCR, insufficient distance, a confirmed non-field activity and an explicit blocking
compliance case. Shadow/live attendance protections, leave conflicts and closed
payroll corrections remain enforced by HRMS. A missing receiver capability holds
delivery for an administrator update rather than requesting manager approval.

Avenza and HRMS have separate responsibilities:

| System | Responsibility |
|---|---|
| Avenza | Captures approved tour plans, check-in/out evidence, verified travel, completed visits and approved additional expenses. It owns outbound delivery and retries. |
| HRMS | Owns employee enrollment, attendance-credit policy, grade kilometre rates, payslip-component mapping, payroll allocation, statutory treatment and settlement status. |

```text
HRMS API key and policy configuration
                  |
                  v
Avenza employee-directory sync and payroll configuration import
                  |
                  v
Approved plan + field evidence + approved expenses in Avenza
                  |
                  v
Avenza worker/outbox -- retryable batches --> HRMS contribution receipts
                  |                              |
                  |                              v
                  |                    Attendance reconciliation
                  |                    Payroll allocation/corrections
                  |                    Mark Included / Mark Paid
                  |                              |
                  +<-- settlement events -------+
                  |
                  v
Avenza history, web/mobile notifications and FCM
```

| Contribution | Avenza eligibility | HRMS result |
|---|---|---|
| Attendance | Approved work plan plus required activity evidence | Source-aware attendance reconciliation and policy-credited hours |
| Verified mileage | Approved workday and verified GPS distance; exceptions may require review | Distance multiplied by the employee's effective grade rate and allocated to the mileage component |
| Additional expense | Approved, eligible and unpaid expense revision | Approved amount allocated to the mapped expense-category component |

Additional expenses do **not** require Present attendance, one kilometre of travel or an approved tour plan.

## 2. Current readiness and expense catalogue synchronization

The attendance, mileage, contribution receipt, payroll allocation, correction, settlement and notification foundations are implemented. Production activation still requires tenant-specific configuration and a controlled pilot.

### Expense-category catalogue

HRMS provides `PUT /api/integrations/avenza/catalogues/expense-categories`. Avenza now publishes missing category definitions during configuration import and enabled automatic synchronization when HRMS advertises `expense-catalogue-v1`. Deploy the Avenza API and worker update, use **Settings > Integrations > Payroll > Sync now**, then refresh HRMS Settings.

- The existing API key requires `avenza:catalogue`; a permission failure appears in synchronization diagnostics. Key rotation is not required solely for this change.
- Only missing codes are sent. Existing labels, disabled categories, component mappings and approved treatments are preserved.
- Avenza fetches the updated configuration before importing it and acknowledging its version/hash. A failed synchronization retains the previous local configuration for retry.
- Older receivers without the capability keep their existing behavior. No financial mode is activated by catalogue publication.
- Map and confirm each intended category in HRMS, and complete shadow/pilot validation before live expense posting. Publication does not approve tax treatment or assign components.

If only **Verified kilometres** appears in Contribution, check catalogue synchronization rather than creating another salary component. The general-expense options come from Avenza category definitions, not the CTC component list.

## 3. Prerequisites

### Deployment

- [ ] Compatible releases are deployed in both applications.
- [ ] Avenza migrations are applied: `20260915110000_payroll_integration_foundation`, `20260915150000_approved_tour_plan_revisions`, `20260915170000_payroll_preparation_incidents`, `20260916110000_payroll_configuration_mirror`, `20260916120000_payroll_notification_events` and `20260916150000_payroll_settlement`.
- [ ] HRMS migrations `051_avenza_contributions.sql` through `054_avenza_payments.sql` are applied.
- [ ] Avenza API and worker services are running. The worker is required for scheduled delivery, retries and inbound settlement events.
- [ ] Both public endpoints use valid HTTPS certificates and can reach each other from their server networks.
- [ ] Database backups and a rollback window exist before Live activation.

### HRMS master data

- [ ] A payroll cycle is configured in HRMS Payroll Settings.
- [ ] At least one active shift has minimum credit hours greater than zero.
- [ ] Intended employees are active and salaried.
- [ ] Required grades are active.
- [ ] Eligible variable earning/reimbursement CTC components exist.
- [ ] Payroll administrators have approved income-tax, PF, ESI and professional-tax treatment for each mapping.

### Avenza data

- [ ] Employees have stable HRMS employee IDs and correct reporting managers.
- [ ] Departments/divisions intended for onboarding are known.
- [ ] Administrators have integration and payroll-reconciliation access.
- [ ] Tour plan, visit, expense and field tracking workflows are operational.

## 4. Mandatory configuration matrix

**Conditional** means mandatory when the related contribution is enabled.

| Configuration | Attendance | Mileage | Expenses | Why it is needed |
|---|---:|---:|---:|---|
| Four-scope HRMS API key | Mandatory | Mandatory | Mandatory | Authenticates configuration, catalogue, contribution and reconciliation calls. |
| Connection name, timezone and mode | Mandatory | Mandatory | Mandatory | Identifies the connection, defines day boundaries and prevents accidental posting. |
| Attendance credit shift | Mandatory for Live | Conditional | Not required | Supplies HRMS full-day credit hours without inventing check-out times. |
| Employee enrollment | Mandatory | Mandatory | Mandatory | Explicitly limits covered employees and dates. |
| Employee grade history | Not required | Mandatory | Not required | Selects the effective grade on each travel date. |
| Grade kilometre rate | Not required | Mandatory | Not required | Converts verified distance into an amount. |
| Mileage component/treatment | Not required | Mandatory | Not required | Selects the payslip component and statutory treatment. |
| Expense catalogue | Not required | Not required | Mandatory | Gives HRMS stable Avenza category codes. |
| Expense component/treatment | Not required | Not required | Mandatory per category | Selects the payslip destination and statutory treatment. |
| Avenza directory sync | Mandatory | Mandatory | Mandatory | Links Avenza users to HRMS employee, manager and grade identities. |
| Payroll configuration import | Mandatory | Mandatory | Mandatory | Mirrors approved HRMS settings into Avenza. |

## 5. HRMS configuration - use this order

Open **HRMS -> Administration -> Attendance Integration**.

### 5.1 Create an Avenza-purpose API key

Open **API Keys** before the Avenza tab.

1. Create a key.
2. Select purpose **Avenza travel, attendance and expense integration**.
3. Set an expiry aligned with the secret-rotation policy.
4. Copy the raw key immediately into the approved secret manager. It is shown only once.

The key must contain all four scopes:

```text
avenza:configuration
avenza:catalogue
avenza:contributions
avenza:reconciliation
```

| Field | Requirement | Why |
|---|---|---|
| Key name | Mandatory | Identifies it during rotation and incidents. |
| Purpose | Mandatory: Avenza | Adds the exact required scopes. |
| Expiry | Strongly recommended | Limits leaked-credential lifetime. |
| Raw key | Mandatory in Avenza | It is the bearer token. The database key ID is not the token. |

Biometric keys with only `attendance:push` are intentionally excluded. If the API Keys screen has no Purpose selector, the deployed HRMS frontend is stale; deploy the matching frontend first.

### 5.2 Create the HRMS Avenza connection

Open **Avenza**, click **Refresh**, and select **Create a connection**.

| Field | Required | First safe value | Purpose/validation |
|---|---:|---|---|
| Connection name | Yes | `Avenza - <company>` | Human-readable identity in audit/reconciliation. |
| API key | Yes | Avenza-purpose key | Only active, unexpired, four-scope keys appear. |
| Organisation timezone | Yes | `Asia/Kolkata` where applicable | Controls work dates and the daily run. It cannot change after enrollment. |
| Attendance credit shift | Required before Live attendance | Active approved shift | Defines policy-credit hours; actual tracked time remains separate. |
| Mode | Yes | `Shadow / pilot` | Accepts evidence without posting canonical attendance/payment. |
| Reason for configuration change | Yes, minimum 5 characters | `Initial controlled pilot setup` | Mandatory audit explanation. |

Save and copy the displayed **Connection identity** UUID. Avenza later needs this UUID. Do not select Live yet.

### 5.3 Employee enrollment

Choose **Employee enrollment**.

| Field | Required | Why |
|---|---:|---|
| Employee | Yes | Only active salaried employees can be enrolled. |
| Effective from/to | Yes in the current UI | Defines the covered date range. |
| Audit reason | Yes, minimum 5 characters | Explains the enrollment. |

Search returns the first 50 active full-time matches. Select one or more visible employees and enroll them together; periods cannot overlap another Avenza enrollment for the same employee. HRMS seeds each selected employee's current grade for the enrollment period when a grade is available. Start with a small pilot.

### 5.4 Grade kilometre rates

Choose **Grade kilometre rate**.

| Field | Required | Why |
|---|---:|---|
| Active grade | Yes | Identifies the rate group. |
| Effective from/to | Yes | Preserves historical rate policy. |
| INR per kilometre | Yes; greater than zero | Converts verified kilometres to money. |
| Audit reason | Yes | Records the approved policy reference. |

Rate periods for one grade cannot overlap.

### 5.5 Employee grade history

Choose **Employee grade history**.

| Field | Required | Why |
|---|---:|---|
| Enrolled employee | Yes | The person must be enrolled first. |
| Active grade | Yes | Chooses the rate on each source date. |
| Effective from/to | Yes | Preserves grade changes across payroll periods. |
| Audit reason | Yes | Creates auditable payroll evidence. |

The grade captured when enrollment is created becomes the initial effective-dated history. Later HRMS employee-grade changes automatically close the current period and open the next one for actively enrolled employees. Use the manual grade-history correction screen only for approved backdated/future corrections; periods cannot overlap.

### 5.6 Verified-kilometre component mapping

Choose **Payslip component mapping -> Verified kilometres**.

| Field | Required for Live mileage | Why |
|---|---:|---|
| Variable earning/reimbursement component | Yes | Receives the calculated amount. |
| Include in income-tax/PF/ESI/professional-tax base | Four explicit decisions | No exemption is assumed. |
| Approved treatment notes | Yes when confirmed; minimum 10 characters | Records the statutory rationale. |
| Payroll administrator confirmation | Yes | Prevents unreviewed use. |
| Audit reason | Yes | Explains the mapping/change. |

Only active earning/reimbursement components that have never been assigned as recurring employee CTC are selectable. Basic and HRA are also excluded. A fixed monthly Travel Allowance must not receive verified mileage; create a separate variable component such as `Verified Mileage Reimbursement`.

### 5.7 Expense-category mappings

After catalogue synchronization, use **General expense mappings** in HRMS Settings or select an expense category in the mapping editor's **Contribution** dropdown. Map each intended category, make all four statutory decisions, enter treatment notes, confirm them and add an audit reason. Several categories may share one component, but no category is mapped automatically. Unmapped categories stay held without blocking unrelated valid records. **Other expenses** is the general-purpose category; **Verified kilometres** remains mileage only.

## 6. Avenza configuration

### 6.1 HRMS directory connection

Open **Avenza -> Settings -> Integrations -> HRMS / HR System**.

| Field | Required | Correct value/purpose |
|---|---:|---|
| Provider name | Yes | Label such as `Neusaat HRMS`; not a credential. |
| API base URL | Yes | Origin only, e.g. `https://hrmsuat.neusaat.com`. Do not append `/api` or an endpoint. |
| API key / Bearer token | Yes | Raw one-time value copied from HRMS. Do not use an email, password or key ID. |
| Federated login | Optional | Enable only after directory and authentication testing. |
| Onboard departments/divisions | Required for intended users | Limits which employees are created/updated. Empty filters can result in no users. |
| Field mappings | Conditional | Needed only when response field names differ. |
| Role exceptions | Optional | Minimal audited overrides to normal role mapping. |
| Sync interval | Operational | Controls directory refresh; separate from payroll delivery. |

Order: save -> Test connection -> select departments/divisions -> review mappings -> Sync employees. Confirm each pilot user has HRMS employee ID, reporting manager and grade identity. Directory sync populates local `User.managerId`, which also drives reporting-manager approvals.

### 6.2 Import payroll configuration

Open **Avenza -> Settings -> Integrations -> Payroll delivery & reconciliation**, route `/settings/integrations/payroll`.

| Field | Required | Purpose |
|---|---:|---|
| HRMS connection identity | Yes | UUID shown under the HRMS Avenza connection; not the API key ID. |
| Import reason | Yes | Audit explanation, e.g. `Initial shadow pilot import`. |

Import after directory synchronization. It is intentionally atomic: if an enrolled HRMS employee cannot match a synced Avenza user, correct the identity and import again rather than accepting partial data. Re-import after HRMS configuration changes.

## 7. Shadow mode environment

HRMS backend:

```env
AVENZA_PAYROLL_POSTING_ENABLED=false
```

Avenza API and worker:

```env
HRMS_PAYROLL_SHADOW_SYNC_ENABLED=true
HRMS_PAYROLL_SYNC_ENABLED=false
```

Restart the affected backend services after changing environment values. The Avenza worker checks every five minutes, performs the previous-day run at/after 03:00 in the organization timezone and retries unresolved older records. Recovery is not limited to yesterday.

Do not put bearer tokens in public web/mobile environment variables. URL, token and connection UUID are stored through authenticated server-side configuration.

Expected Shadow behavior:

- HRMS receives contribution/reconciliation records but does not post canonical attendance or payable allocations.
- Missing mappings, grades or evidence appear as explicit holds.
- The same identity/revision/content returns its existing receipt and is not duplicated.
- Avenza retains pending/failed work for later retry.

## 8. Evidence rules to test

### Field attendance

Requires an approved Field plan revision, valid work check-in, at least one valid completed planned/unplanned client visit, at least **1,000 verified metres before rounding**, and no unresolved attendance-blocking integrity issue.

### Office, Meeting, Training and Travel

Require an approved matching plan, work check-in and explicit activity-completion confirmation. No visit or distance threshold applies.

### Travel verification defaults

| Rule | Default |
|---|---:|
| Maximum GPS accuracy | 50 metres |
| Maximum connected gap | 180 seconds |
| Maximum automatic speed | 200 km/h |
| Delayed-evidence automatic reconciliation | 72 hours |

Mocked, duplicate, poor-accuracy, invalid-time and implausible movement is excluded or held. Distance is not joined across checkout breaks or excessive gaps.

### Expenses

The current revision must be approved, payroll-eligible and unpaid. Expense eligibility is independent of attendance. A failed sync changes integration status, not approval status.

## 9. Controlled test plan

Use a test tenant, one manager, two representatives and an open non-production payroll period.

### Connection/directory

- [ ] Four-scope key appears; biometric-only key does not.
- [ ] Test connection succeeds with base origin and raw token.
- [ ] Sync includes only selected departments/divisions.
- [ ] Pilot users have HRMS identity, manager and grade identity.
- [ ] Revoked key causes 401 without deleting queued records.

### Attendance/mileage

- [ ] Field evidence at 999 metres is not automatically Present; 1,000 verified metres is eligible.
- [ ] Draft/submitted/rejected plan produces no new contribution.
- [ ] Completed approved Office/Meeting/Training/Travel needs no visit/distance.
- [ ] Leave, holidays, biometrics and audited corrections remain protected and conflicts enter review.
- [ ] Grade history/rate for the source date calculates the expected amount.
- [ ] Missing grade/rate/mapping produces a hold, never zero reimbursement.
- [ ] Repeated delivery produces one source identity.

### Expenses/payroll

- [ ] Pending/rejected expenses are not exported.
- [ ] Approved expense can be delivered without Present attendance.
- [ ] Same-day expenses remain separate records.
- [ ] Unmapped category is held without blocking a mapped category.
- [ ] External/payroll settlement prevents duplicate payment.
- [ ] Payroll regeneration does not append the same contribution.
- [ ] Fixed CTC is unchanged; reimbursement is not annualized or prorated twice.
- [ ] Closed-payroll correction creates an adjustment in an open cycle.

Verify that the catalogue has been published and the relevant mappings are confirmed before marking Live expense posting passed.

### Recovery/notifications

- [ ] Stop HRMS; confirm Avenza keeps delivery pending.
- [ ] Restore HRMS; confirm a later worker run recovers the older failure.
- [ ] Failure alerts deduplicate and a recovery notification appears.
- [ ] Settlement event is durably stored in Avenza before acknowledgement.
- [ ] Included/Paid/correction/external-settlement messages reach only the affected employee.
- [ ] FCM deep link rechecks authorization; notification failure does not reverse business state.

## 10. Production go-live checklist

- [ ] Catalogue publisher is implemented/verified, or expenses are explicitly excluded from pilot scope.
- [ ] Compatible releases/migrations are deployed.
- [ ] Shadow period reconciles completely.
- [ ] No unexplained in-scope employee/date, grade, rate, mapping or source hold remains.
- [ ] HR/payroll signed off shift, rates, mappings and all statutory decisions.
- [ ] Enrollment/grade dates cover the pilot cycle without gaps/overlaps.
- [ ] Cycle/cutoff and timezone are verified.
- [ ] Backups, rollback access and service monitoring are confirmed.
- [ ] Key expiry/rotation ownership is documented.
- [ ] Notifications/FCM are tested.
- [ ] Pilot is limited to named employees and one open cycle.

## 11. Enable Live production

Use a controlled maintenance window and record operator, time, releases, connection UUID and change ticket.

1. Back up both databases; verify migrations, service health and unresolved hold/outbox counts.
2. Set HRMS backend `AVENZA_PAYROLL_POSTING_ENABLED=true`; restart and verify health/logs.
3. Set Avenza API/worker `HRMS_PAYROLL_SHADOW_SYNC_ENABLED=false` and `HRMS_PAYROLL_SYNC_ENABLED=true`; restart **both** services.
4. In HRMS select the approved shift, change the saved connection to **Live** and provide an audit reason.
5. Re-import configuration in Avenza. Live import fails intentionally when either application's flag is inconsistent.
6. Release one pilot employee/day; verify receipt, attendance, mileage calculation and mapping.
7. Release one mapped expense only after catalogue publication is verified.
8. Generate pilot payroll and exactly compare HRMS ledger/payslip sources with Avenza reconciliation.
9. Complete the real payment process, then use **Mark Paid** and verify Avenza settlement/notification.
10. Expand enrollment gradually using effective-dated records.

| Service | Variable | Shadow | Live | Live requirement |
|---|---|---:|---:|---:|
| HRMS backend | `AVENZA_PAYROLL_POSTING_ENABLED` | `false` | `true` | Mandatory |
| Avenza API/worker | `HRMS_PAYROLL_SHADOW_SYNC_ENABLED` | `true` | `false` | Explicitly recommended |
| Avenza API/worker | `HRMS_PAYROLL_SYNC_ENABLED` | `false` | `true` | Mandatory |

Existing SMTP/FCM settings are required for their channels, but notification failure must never roll back business state.

## 12. Emergency stop/rollback

1. Set Avenza `HRMS_PAYROLL_SYNC_ENABLED=false`; restart Avenza API and worker.
2. Set HRMS `AVENZA_PAYROLL_POSTING_ENABLED=false`; restart HRMS backend.
3. Change the HRMS connection to Disabled or Shadow with a reason.
4. Do not delete outbox events, receipts, allocations, settlements or audit history.
5. Reconcile existing Included/Paid records before restoring service.
6. Restore Shadow first, replay/reconcile, then approve another Live change.

Flags stop new posting; they do not rewrite approved/paid payroll. Closed-period corrections require explicit signed adjustments.

## 13. Empty/missing value troubleshooting

| Symptom | Population rule / cause | Action |
|---|---|---|
| API key dropdown empty | Only active, unexpired keys with all four scopes appear. | Create Avenza-purpose key and Refresh. |
| No Avenza purpose in API Keys | Stale HRMS frontend. | Deploy matching frontend and hard refresh. |
| Only Create a connection appears | No saved company connection. | Save initial Shadow connection. |
| Shift dropdown empty | Only active shifts with minimum hours > 0 appear. | Configure/activate shift hours. |
| Employee search empty | Only active salaried employees; first 50 matches. | Check status/category; narrow search. |
| Employee absent from grade history | Only enrolled employees appear. | Save enrollment first. |
| Grade dropdown empty | Only active company grades appear. | Create/activate HRMS grade. |
| Component dropdown empty | Only active eligible earnings that are not Basic/HRA and are not used in recurring employee CTC appear. | Create a separate variable reimbursement component; do not reuse fixed Travel Allowance. |
| Expense categories empty | Catalogue values must be published; Avenza publisher is currently missing. | Implement/deploy publisher; do not add a fake default. |
| Avenza gets 401 | Wrong/revoked/expired key, or key ID used instead of raw value. | Rotate key and paste one-time raw token. |
| Avenza says invalid URL | Email/endpoint path used instead of origin. | Use `https://<hrms-host>` only. |
| Directory sync returns no users | Onboarding filters exclude population or HRMS user is inactive. | Review filters/status and sync again. |
| Import reports missing employees | Enrollment exists but Avenza lacks matching `hrmsEmployeeId`. | Sync/fix identity and re-import. |
| HRMS rejects Live | Posting flag false or shift missing. | Complete prerequisites and approved flag change. |
| Avenza rejects Live import | Avenza flag, HRMS flag or mode mismatch. | Align flags/mode, restart, re-import. |
| Mileage held | Enrollment, grade history, rate, mapping or treatment is missing for date. | Resolve the exact dated gap and retry. |
| Expense held | Catalogue/mapping/approval/identity/settlement issue. | Correct cause; do not duplicate the expense. |
| Attendance under review | Evidence incomplete or HRMS source conflict. | Review plan, check-in, visit/distance/completion and conflict. |
| Old failure still shown | Transient failures retry; permanent configuration failures stay held. | Correct cause, retry/reconcile and check worker. |

## 14. Daily operations

Avenza administrators should review Payroll delivery & reconciliation, held/failed records, delivery incidents, worker/daily-run health, travel evidence exceptions and API-key expiry.

HRMS administrators should review attendance conflicts, held contributions, source-to-payslip totals, external settlements and corrections. Use **Mark Paid** only after the real payment process.

## 15. Acceptance record

| Item | Recorded value |
|---|---|
| HRMS release/commit | |
| Avenza release/commit | |
| Connection identity | |
| Timezone and payroll cycle | |
| Attendance shift | |
| Pilot employees/enrollment | |
| Grade/rate periods | |
| Mileage mapping approved by | |
| Expense catalogue version/time | |
| Expense mappings approved by | |
| Shadow test date range | |
| In-scope unresolved holds | Must be `0` |
| Production flags changed by/at | |
| First live receipt/allocation | |
| First settlement returned | |
| Rollback owner | |

Production acceptance requires end-to-end traceability from approved Avenza source through HRMS receipt, reconciliation, allocation and settlement, with retries producing no duplicate attendance or payment.

## 16. Related technical reference

- [Implementation status and engineering history](./hrms-payroll-integration.md)
- Avenza worker: `apps/api/src/workers/hrms-payroll.worker.ts`
- Avenza configuration import: `apps/api/src/services/payroll/configuration.ts`
- Avenza payroll UI: `apps/web/app/(app)/settings/integrations/payroll/page.tsx`
- HRMS configuration service: `backend/src/modules/avenza/avenza-configuration.service.ts`
- HRMS module notes: `backend/src/modules/avenza/README.md`

## 17. Period travel claims (default disabled)

The claim workflow is implemented in Avenza web and Flutter, with HRMS period publication, quotation, shadow receipts and live payroll allocation. Deployment and production activation are separate operations; this implementation has not changed production databases, flags or connection settings.

### Deployment and pilot order

1. Back up and rehearse both upgrades on a production clone. Apply Avenza migration `20261101090000_travel_claims` and generate its Prisma client. Apply HRMS migrations `061_avenza_claim_periods.sql`, `062_avenza_travel_claim_shadow.sql` and `063_avenza_travel_claim_finance.sql` after existing migrations. Migration 063 changes payment uniqueness to support multiple components; it uses short lock/statement timeouts and may need a quieter maintenance window. Do not drop legacy payment records or bypass a failed migration.
2. Deploy both backends and web applications with new flags unset. Build/distribute the updated Flutter client separately. Existing daily attendance and standalone expenses retain their current behavior.
3. Enable `AVENZA_TRAVEL_CLAIMS_ENABLED=true` in HRMS and `TRAVEL_CLAIMS_ENABLED=true` in the Avenza API **and worker** for the pilot. Leave `AVENZA_TRAVEL_CLAIMS_POSTING_ENABLED` unset. In HRMS Attendance Integration > Avenza > Period travel claims, enable claim submissions, publish periods and keep claim finance in **shadow**. Existing attendance connection mode is independent.
4. Publish each required historical/current/future period explicitly. Recorded historical payroll dates take precedence over current cutoff settings. An administrator may specify custom dates where no payroll exists; existing payroll dates cannot be overridden. Overlapping or ambiguous periods are rejected. Publication is immutable, including its submission window. Opening is configurable relative to period end; leaving the deadline empty allows late submissions indefinitely. Employees may save drafts before opening.
5. Refresh the HRMS configuration in Avenza. Grant `travel_claim_approvals` permission explicitly to reviewers; it is not automatically granted to every manager. Open **Travel claim approval settings** from Settings > Integrations > Payroll reconciliation (also available under Expenses > Travel claims once enabled), select the final approver and an independent alternate for that person's own claim, then enable the tenant. Ensure employee mapping, reporting managers, dated enrollments, grade history/rates and expense component mappings are complete.
6. Pilot a custom period, missing versus zero daily travel, justified km additions, extra expenses, manager/final review, same-person stage deduplication, withdrawal, return/resubmission, late submission and repeated delivery. HRMS previews must match the quote and create no payroll allocation. Attendance preview/reconciliation remains in the existing workday section.
7. For live claim finance, set `AVENZA_TRAVEL_CLAIMS_POSTING_ENABLED=true`, restart the HRMS backend through the normal deployment process, then explicitly select **live** and a **published future period** as mileage cutover. The service rejects retrospective first cutovers or conflicting legacy mileage payment sources. Configure the payroll inclusion offset, record the setup reason, and refresh Avenza configuration again before final approvals. Existing live attendance transport still requires its existing `HRMS_PAYROLL_SYNC_ENABLED` / `AVENZA_PAYROLL_POSTING_ENABLED` gates.

### Payment and correction behavior

- Travel period and payment cycle are different. A claim approved months later retains its original travel dates and rates and is scheduled into the current or a later eligible payroll cycle. Reviewed, processed and paid cycles are skipped; the configured inclusion cutoff also applies. This schedules a variable earning; normal payroll generation/regeneration, review and Mark Paid still apply. It does not generate payroll or transfer money automatically.
- From the established cutover date, workdays still supply daily attendance evidence but do not generate mileage money. Avenza marks these workdays and HRMS independently checks the date, so stale sender configuration cannot double-pay mileage. Earlier periods retain the legacy mileage path and cannot also be paid as live claims.
- A manager/final approver who is the same person completes both stages in one decision. Higher managers with approval permission may cover the manager stage; only the assigned final reviewer completes the final stage. Claimants cannot approve themselves. Pending stages can be reassigned by an independent integration administrator with an audited reason.
- Final approval freezes the revision and queues delivery atomically. Duplicate requests/deliveries do not duplicate approval history or money. Shadow receipts remain shadow after switching to live; there is no automatic backlog conversion. A deliberately resubmitted correction needs both approvals and a fresh quotation.
- Employees can withdraw before final approval. After final approval, Start correction retains approved history and starts a new review. Paid/reviewed payroll allocations remain intact; a correction generates a signed difference in a later open cycle. Unclosed previous allocations are voided and replaceable. HRMS's legacy manual correction controls cannot bypass the Avenza claim approvals.
- Rates/evidence/configuration changing after submission require a return and fresh revision. A held claim does not mean payment failed permanently; resolve the reported cause and re-evaluate/retry. When no eligible cycle exists, delivery remains retryable. Payment status returns through existing durable settlement events to the claim screen.

### Operations and rollback

Use Avenza's Team and approvals filters and CSV export for employee, period, review and settlement reporting. HRMS's period claim preview shows dated km, components, rates, blockers and target payroll allocations; its payment ledger retains finance history.

To pause, disable claim submissions or set claim finance to shadow / disable its posting flag. **Retain the established mileage cutover.** The service deliberately prevents moving/removing it: re-enabling daily mileage could pay the same travel twice. Do not roll back to binaries that ignore cutover or remove the new schema once a live cutover is established. Resolve queued/live claims before changing the payment policy.

Known boundaries: claim attachment uploads are not included; the service rejects unverified attachment IDs. Mobile claim editing/submission requires connectivity and does not enter the existing generic offline queue; unsaved edits stay on the current screen. Connections that have not adopted automatic operations still use explicit period publication. Physical-device acceptance and a full production-clone payroll pilot remain release checks.

## 18. Coordinated workspace and automatic operations

This section supersedes the manual monthly publication, import and live-toggle instructions above **after a connection opts into automatic operations**. Deployment alone does not opt existing connections in.

### Deployment

1. Rehearse on a production clone and retain a backup. Apply HRMS migration `064_avenza_automation.sql` after 063. Apply Avenza migration `20261102160000_hrms_automation` using the normal Prisma migration deployment command and regenerate the Prisma client. The migrations are additive; automation defaults off. Do not alter existing enrollment, attendance or payment records during deployment.
2. Deploy both APIs, both web applications and the Avenza worker. The HRMS coordinator runs at startup and every five minutes inside the backend; the Avenza coordinator runs in the worker. Database-backed locks prevent overlapping coordinator runs. API restarts alone do not replace an absent Avenza worker.
3. Prepare the existing capability flags once: HRMS `AVENZA_TRAVEL_CLAIMS_ENABLED=true`, `AVENZA_TRAVEL_CLAIMS_POSTING_ENABLED=true`; Avenza API/worker `TRAVEL_CLAIMS_ENABLED=true` and the existing shadow/live delivery flags. Keep existing live attendance flags unchanged. New attendance activation also requires `AVENZA_PAYROLL_POSTING_ENABLED=true` and `HRMS_PAYROLL_SYNC_ENABLED=true`. Flags are capability/emergency gates, not the administrator's normal Go live control.
4. Existing API keys do **not** require rotation. Readiness checks active/expiry state and required scopes. Correct missing scopes on the existing key through the normal key-management process. Avenza verifies connection identity before applying configuration or displaying reports.
5. Distribute the mobile update separately. Existing app and integration endpoints remain available. New mobile clients show specific setup/synchronization messages and actual submission dates; old clients retain the existing `periods` response field.

### One-time pilot setup

1. Open HRMS **Attendance Integration > Avenza > Settings**. Review the saved connection, attendance credit, rates and component treatment. Use **Until changed** only for newly approved rates; expired rates require an explicit policy decision.
2. In **Configure automatic operations**, select departments/divisions or explicitly include all active full-time employees. Preview the population, approve the historical start date and submission rules, then enable automation. Existing manual enrollments remain. Use explicit include/exclude exceptions for individuals.
3. Enable claim submissions in travel settings before publication. The coordinator prepares historical coverage plus current/next periods using recorded payroll dates or the configured cycle. Custom irregular dates remain an exception. Disabled historical periods can be repaired with an audited availability correction, which requires fresh quotations but preserves dates and period hashes.
4. In Avenza **Settings > Integrations > Payroll**, verify onboarding rules, reporting managers, final approver and an independent alternate. The worker synchronizes configuration and acknowledges its exact version/hash. Normal changes should appear within ten minutes. **Sync now** is a recovery action, not a routine import step. History shows the last successful run and specific failures while retaining the last valid configuration.
5. Review HRMS/Avenza attendance, travel and payment reports. Forecasts and approved claim previews are separate measures; missing/unpriceable evidence is not zero. CSV/Excel and print retain report filters and timestamps. Employee drafts remain private to their claim workflow.
6. In HRMS Overview, review readiness and choose **Go live from [next-period date]**. Optionally include attendance if it is currently shadow and its capabilities are ready. Avenza needs no separate activation. Confirm the scheduled policy has been acknowledged in both applications before calling the pilot ready.
7. Demonstrate one newly eligible employee enrolling automatically, the next period appearing automatically, shadow reports producing no live writes, one eligible approved live claim reaching a single allocation, and payment status returning to Avenza. Run this with the real pilot connection before organization-wide adoption. Normal payroll generation/review/payment remain manual.

### Pause, cancellation and recovery

Cancel a schedule only before its effective date. After activation, **Pause travel processing** holds affected work and prevents pending travel allocations from entering payroll; it does not change existing live attendance. The reserved mileage boundary remains in force during pauses, outages and delayed delivery. Resume retries eligible operational holds. Historical shadow receipts never become payable automatically, and closed payroll is never reopened for late claims or corrections.

Do not roll back to binaries that ignore the cutover after activation. Keep additive schema and resolve the specific readiness/hold issue. Do not delete leases, receipts or financial history as a recovery shortcut.

### Local validation versus release acceptance

The implementation is tested with synthetic browser fixtures, Flutter expense widget tests, payroll regression suites and a disposable PostgreSQL database. The database acceptance scenario exercises opt-in setup, automatic new-hire enrollment and periods, shadow isolation, concurrent activation, acknowledgment, effective activation, pause/recovery and duplicate-payment protection. These checks do not constitute a production deployment, real-device installation or production-clone payroll acceptance.


## 19. Optional named additional travel reviewer (2026-11-03)

Flow when configured: employee submission -> reporting manager -> named additional reviewer -> final approver -> HRMS. An active manager can review claims explicitly assigned to them without Full module permission; administrator access is not required. Other eligible users still need Full Travel Claim Approvals permission. Organization integration administrators select the reviewer in Avenza Settings > Integrations > Payroll > Settings > Travel claim approvals, with an optional independent alternate for that person's own claims. Leave Additional reviewer as No additional review to retain the existing two-stage flow.

Deployment order:
1. Deploy the HRMS backend, which advertises `travel-claim-additional-approval-v1` and validates the optional third approval. Existing two-stage payloads remain supported. No HRMS migration or key rotation is needed for this extension.
2. Apply Avenza migration `20261103070000_travel_additional_approval`, generate Prisma, and deploy the API, worker and web together. The new nullable claim field leaves existing routes unchanged. Restart old API/worker instances before enabling the setting.
3. Sync configuration, then select the additional reviewer and save a reason. Check readiness and use a shadow claim to verify each assigned person receives the pending stage and HRMS receives a receipt only after final approval.
4. Release the updated mobile app for additional-stage review and withdrawal controls. Older apps retain the two-stage flow for existing claims; users of newly routed claims should use updated mobile or web because old mobile builds do not recognize the additional-review action state.

The route is captured on each submission. Already submitted claims retain their assigned route; resubmission/correction uses the current settings. Consecutive responsibilities assigned to one person complete in one decision. When another reviewer intervenes, final approval is still required afterward. An administrator can reassign a pending stage with a reason; the claim owner cannot reassign their own approval. All required stage decisions are retained in the HRMS payload and claim audit history. Additional-stage claims are blocked from submission/final delivery until the bound HRMS configuration advertises support.

## 20. Shared expense approvals and independent general-expense finance

Deploy HRMS first: apply additive migration `065_avenza_general_expenses.sql` after 064, then deploy its backend and web. Prepare `AVENZA_GENERAL_EXPENSES_POSTING_ENABLED=true` as the independent general-expense capability. This flag alone does not adopt or activate an existing connection. Keep attendance/travel capability settings unchanged.

Apply Avenza migration `20261103110000_general_expense_approvals` after the additional-travel-reviewer migration, generate Prisma, and deploy API, worker, web and updated mobile. Existing pending expenses retain the legacy route. Shared decisions require the displayed revision and approval version; old clients receive an update-required response and cannot bypass stages. Existing integration keys remain valid with their current required scopes.

One-time setup:
1. In Avenza **Integration workspace > Settings > Expense approval settings**, confirm the reporting managers, optional named additional reviewer, final approver and independent alternates. Active managers receive review authority only for their recorded claim assignments. Other reviewers require Full Expenses or Full Travel Claim Approvals permission for the enabled workflow. Enable **Apply this sequence to general expenses** explicitly after HRMS capability synchronization. New submissions and revisions use this policy; pending routes are preserved.
2. In HRMS **Settings > Expense category mappings**, map Meals and Travel tickets & fares to eligible variable reimbursement components. Review the component's income-tax suggestion, explicitly choose all statutory treatments, document them and confirm. No PF, ESI or professional-tax decision is inferred. A relevant component change flags review; captured payment treatment is retained.
3. Under **General expense processing**, explicitly adopt independent controls and select enabled categories. Review general expenses in **Travel & Expenses > General expenses**; shadow amounts are separate from live amounts. Source links open authenticated Avenza claims and protected receipts.
4. With readiness clear and Avenza's acknowledgment current, choose **Go live from [date]**. The proposed boundary is the next HRMS payroll period. A new configuration must be acknowledged before activation. Attendance and travel retain their own modes.
5. Use Pause/Resume for general expenses independently. Cancel only before the scheduled boundary. Recovery preserves the original expense-date classification, historical shadow receipts, payment identities and closed payroll. Normal payroll review and payment remain human actions.

Travel tickets & fares uses approved receipt amounts and a business purpose, never kilometre rates. Possible overlap with verified mileage is held for explicit journey review. Existing `travel` records retain their existing overlap holds. New interfaces direct kilometre claims to Travel by payroll period.

The local test suite uses synthetic data and an isolated PostgreSQL database. Release acceptance still requires the organization's authorized pilot, production backup/migration procedure and mobile distribution. No production migration, deployment, payment or device installation is performed by these source changes.


## 21. Mapping readiness and requests for information

A saved component is not necessarily a confirmed mapping. Set all four statutory decisions, enter the approved treatment and confirm it; otherwise the mapping remains a draft. HRMS refreshes setup readiness after configuration saves and displays the remaining rate/mapping issue beneath the setup step. General expense categories have direct mapping buttons in Settings, separately from verified kilometres.

Select an active manager directly in Avenza approval settings. Saving authorizes assigned-claim review without editing Roles & Permissions. Module permissions are not changed: unrelated claims, settings and reporting scopes stay restricted. Non-manager candidates still require Full permission for each enabled workflow.

The assigned general-expense reviewer can request information with a mandatory explanation and revision/version checks. The employee revises and resubmits through the current approval policy from its first stage. Decision history remains available and no HRMS snapshot is created by a return. The legacy expense status stays `rejected` for compatibility, with `information_requested` recorded in history; updated web/mobile display More information needed. Period travel claims retain their existing returned state and expose the same Request more information label. Deploy the API/web and distribute the updated mobile app for the new general-expense action. No additional database migration is required beyond section 20.


## 22. Assigned manager review access

Deploy the Avenza API and worker together, then web and updated mobile. This change needs no new database migration, HRMS deployment or API-key replacement. Keep existing capability flags and processing modes unchanged.

In Expense approval settings, choose the additional manager and any needed alternate, enter the audit reason, and save. If both claim types should use this route, enable Apply this sequence to general expenses. The manager uses Needs my review for general expenses and Team and approvals for travel. Opening an assigned claim from a notification also works. The route, current stage, self-approval prohibition and concurrency tokens remain authoritative; administrator reassignment remains audited. Existing pending routes are not silently rewritten.

The manager can approve, reject or request more information only at their assigned stage. Consecutive stages assigned to the same person complete together; intervening stages still require later decisions. A return records the reason, sends the claim to the employee and requires a revised submission. Final approval is still the only point that produces an HRMS delivery snapshot. Legacy general-expense routes retain their existing Full Expenses requirement.

Readiness synchronization now recognizes assigned manager eligibility. Run Sync now or wait for the coordinator after deployment to refresh HRMS's Avenza acknowledgment. Older mobile builds may hide review actions; distribute the updated build or use updated web.
