# Stock Requests: sample and inventory replenishment

Status: proposed for approval; application implementation is not started.
Prepared: 10 September 2026.

## 1. Feature name and scope

Use **Stock Requests** in navigation and **Request stock** for the action. The business process is a **stock requisition**, with **Sample replenishment** and **Company inventory replenishment** as its purposes.

Veeva describes reps requesting additional sample lots when their supply is running out, followed by distributor fulfilment and assignment to the user. This is the closest industry analogue: [Requesting Sample Lots](https://crmhelp.veeva.com/doc/Content/CRM_topics/SampleManagement/DefaultFunct/Inventory/RequestSampleLots.htm). Its [Sample Management Overview](https://vaultcrmhelp.veeva.com/doc/Content/CRM_topics/SampleManagement/SMOverview.htm) also separates inventory orders, transfers, and pending receipts.

Do not label this a BRC: Veeva uses [Sample Requests/BRCs](https://crmhelp.veeva.com/doc/Content/CRM_topics/Activities/CallSampling/DefaultFunct/CreateBRC.htm) for requests on behalf of an HCP shipped to the HCP. This proposal replenishes internal stock. These sources establish terminology, not jurisdiction-specific regulatory requirements.

First release covers:

- A rep or authorised employee requests unavailable, insufficient, or soon-needed products. Stock need not be exactly zero.
- Requests contain multiple existing catalogue products, one purpose, one destination and one territory context.
- Sample requests replenish a territory sample shelf; the requester is a tracked beneficiary, not a new personal stock balance.
- Company-inventory requests replenish the company warehouse, carrying a territory context when raised from the field. Central staff may raise a warehouse request without a territory using a configured central approval route.
- Reporting-line review, territory-head endorsement, central approval, fulfilment, receipt, history, web alerts, mobile inbox, and FCM.
- Partial fulfilment, stock waiting, and receipt discrepancies are supported in the first release.

External purchasing, supplier purchase orders, payments, direct-to-doctor shipping, inter-territory transfers, and automatic product substitution are outside this release. Stockist and chemist sales replenishment continues through Primary/Secondary orders; a shortage may link to a stock request without becoming a duplicate order.

## 2. Existing foundations and required gaps

| Current foundation | How this feature uses it |
|---|---|
| `User.managerId`, populated through HRMS | Immediate reviewer and explicit one-level forwarding |
| `Territory.managerId`, `Territory.orgUnitId`, `OrgUnit.headUserId` | Territory/head resolution and route validation |
| `ApprovalStep` and `approval-routing.service.ts` | Common hand-off history; add a stock-request entity and actions |
| `Product.stock`, `ProductBatch` | Company stock and batch/expiry information |
| `TerritorySampleStock`, `SampleStockTxn` | Destination sample balances and audited stock movements |
| `SamplePlan`, `SampleAllocation` | Existing planned sample reservations and monthly budgets; retain distinct meanings |
| `inventory/company/receive`, `samples/transfer` | Receipt and transfer foundations, extended to link to a request |
| Client-change durable events and notification worker | Reuse the delivery pattern, push service, inbox and alert conventions |
| Effective RBAC, web navigation and Flutter module registry | One consistent entry point and server-enforced actions |

The repository has no end-to-end requisition lifecycle. Existing sample transfers immediately credit a territory; they do not model a shipment awaiting receipt. Company goods receipt currently updates batch and product balances through separate writes. The transfer service also needs to verify both guarded balance updates succeeded. These paths need transactional changes before request fulfilment can depend on them.

This is based on repository inspection. Live tenant HRMS links, designated heads, permissions, stock reconciliation and device push configuration still need rollout verification.

## 3. Routing and decision rules

Recommended default:

`Requester -> immediate manager -> next reporting manager(s) -> designated territory head -> central inventory approver -> fulfilment owner -> receiver`

1. Submission assigns one eligible immediate manager from the local HRMS reporting link. A role title alone does not determine the recipient.
2. Managers use **Endorse and forward**, **Return for changes**, or **Reject**. Forwarding moves one reporting level and records who handed it to whom. Intermediate endorsement does not authorise stock movement.
3. The designated territory head uses **Approve and send to inventory**. This endorses the business need and assigns the configured central approver, who authorises quantities and stock release.
4. A manager raising their own request starts above themselves. A territory head's own request requires an independent reviewer before central release. Admins cannot approve their own request; where no other eligible person exists, it remains in Admin resolution.
5. Once authorised centrally, the request has a fulfilment owner who arranges existing stock or new warehouse receipts. Approval permission and inventory movement permission are separate.
6. If stock is already available, central staff can fulfil immediately after the required approvals. There is no need to wait for procurement merely because the feature started as a shortage request.

### Territory-head and route configuration

- Add a compact **Stock request routing** section to existing admin settings, scoped by tenant and optionally purpose/territory.
- Default head candidate: `Territory.managerId`. Allow an explicit associated org-unit head as the approval ceiling where the company's territory head sits at area, region or zone level.
- Show resolved names and route preview before saving configuration. A valid configuration must identify the head and central approver explicitly; do not infer seniority from job-title strings.
- Validate the head is reachable through the requester's reporting chain, or require an explicitly configured, audited hand-off. If the immediate manager is also the head, show that person once.
- Configuration supports an explicit simplified route for company-wide requests raised by central staff. It must still provide an independent approver.
- Missing/inactive/ineligible managers, missing heads, disconnected org mappings, cycles, and unavailable central owners enter **Admin resolution**, with a reason. Never broadcast an ordinary pending approval to all managers or auto-approve it.
- Preserve recorded ownership after ordinary HRMS hierarchy changes. Revalidate permission/account status before every decision; invalid owners enter resolution. Reassignment requires a reason and an audit event.
- Reminders never change routing. Bypass of a required stage is an explicit, reasoned admin action by someone other than the requester, recorded as an override.

## 4. Access and visibility

Add `stock_requests` to the existing Full/Write/Read/None matrix. Proposed defaults: MR Write, manager Full, admin/super_admin Full. Existing Samples and Inventory permission defaults stay unchanged.

| Access/assignment | Allowed behaviour |
|---|---|
| None | No module, list, count, details or actions |
| Read | Read requests within authorised scope; no submissions or decisions |
| Write | Create requests, manage own drafts/returned requests, withdraw eligible requests, confirm receipt when explicitly assigned |
| Full + current reviewer | Endorse, return, reject, or centrally approve according to the recorded stage |
| Full + tenant admin | Resolve routing, assign owners, apply audited overrides; no self-approval |
| Inventory-authorised fulfilment owner | Reserve, release, dispatch and reconcile stock for approved quantities, subject to existing inventory/batch movement permissions |

- Sample purpose additionally requires Samples Read; company-inventory purpose requires Inventory Read. Raising a shortage request never grants permission to adjust inventory.
- Initial fulfilment rights remain with inventory-authorised admins/super_admins, matching existing transfer/receive restrictions. A future warehouse role requires explicit delegation; manager Full alone does not grant these rights.
- MRs see their own requests in assigned primary/secondary territories. Managers see requests in their reporting subtree or managed territory scope; only the recorded holder can decide. Eligible tenant admins see tenant-wide requests.
- Assigned reviewers may inspect the request snapshot necessary to decide it. Assignment does not open unrelated inventory or client records.
- Recheck scope on lists, counts, exports, details, actions, deep links, offline replay, and cached data refresh. Unmapped field users receive an actionable empty state.
- Separate `createdById`, `requestedForUserId`, `currentApproverId`, `fulfilmentOwnerId`, and `receiverId`. On-behalf submissions are limited to authorised scope, and self-approval exclusions cover both creator and beneficiary.
- Responses return `allowedActions` and current owner information; web and mobile do not independently infer authority.

## 5. Request form and lifecycle

Form fields: purpose, destination/territory, beneficiary, needed-by date, Normal/Urgent priority, shortage reason, optional notes, and optional related visit/tour-plan reference. Urgent requests require a reason; urgency does not bypass approvals.

Products use a searchable multi-select catalogue followed by compact quantity rows. Each row shows product, pack/unit, requested quantity, relevant available quantity, and already-open demand. Use existing inventory units explicitly; do not silently convert packs to units. Price is not editable and is not required to request sample stock. Catalogue products with zero stock remain selectable.

Offer **Request stock** from Samples > Territory, low-stock views, sample planning/visit shortage errors, and Inventory Hub. Prefill product, territory and shortage quantity where known. Never create a request automatically from a failed visit or record samples as given merely because they were requested.

Approval state and fulfilment state are separate:

| Approval state | Behaviour |
|---|---|
| Draft | Editable, no remote notification |
| Pending review | Immutable proposal with a recorded stage and owner |
| Returned for changes | Creator edits and resubmits the same reference as a new revision; approvals reset |
| Rejected / Withdrawn | Historical; copying into a new draft is supported |
| Approved | Requested and approved quantities retained separately; fulfilment permitted |

Fulfilment states: **Not started, Waiting for stock, Allocated, Dispatched, Partially received, Received, Discrepancy, Closed with shortfall, Cancelled**. Display the most actionable state in lists and both tracks in request details. Admin resolution is a routing condition, not an approval decision.

- Keep one request reference, e.g. `SR-2026-000123`, throughout revisions and partial shipments.
- Earlier reviewers return quantity changes to the requester. The final central approver may approve less than requested with a mandatory reason; increases or product changes require a new revision.
- Capture requested, approved, reserved, dispatched, received, cancelled remainder, and outstanding quantities per line. Avoid a single ambiguous fulfilled counter.
- Draft/returned requests can be edited. Withdraw a pending request before editing. Rejected requests remain unchanged.
- Cancellation after approval is an audited fulfilment action that releases reservations. Shipped quantities require receipt/return/discrepancy handling; they cannot disappear through withdrawal.
- Multi-line requests can receive partial shipments. The outstanding balance stays open until delivered or explicitly closed with a reason; partial receipt is never presented as full completion.
- Warn about open requests for the same product/territory and link to them. Distinct needs may be submitted with a reason; retries must never duplicate a request.

## 6. Stock fulfilment and accounting

### Sample replenishment

1. Central approver authorises quantities; no balance changes yet.
2. Fulfilment owner selects usable batches, earliest expiry first, and reserves available warehouse stock. Exclude expired/recalled batches, rechecking at dispatch.
3. If insufficient, retain an approved **Waiting for stock** balance. Record expected date and procurement/reference notes. New stock uses the existing goods-receipt flow, linked to the request.
4. **Allocate** reserves units specifically for this request. A generic warehouse stock increase does not reserve units, fulfil this request, or notify every requester that their stock is ready.
5. **Dispatch** converts reservation to in-transit quantities and reduces warehouse balances once. Record batch, quantity, sender, date, destination, carrier/reference if applicable, and assigned receiver. Territory usable stock is not credited yet.
6. **Confirm receipt** credits only accepted quantities to `TerritorySampleStock`, writes linked ledger entries and updates the request in the same transaction. A physical direct handover may combine dispatch and receipt explicitly.
7. Short, damaged, wrong-batch or lost deliveries record a discrepancy. Unaccepted stock remains traceable in transit/discrepancy until authorised reconciliation, return or write-off.

### Company-inventory replenishment

The destination is the company warehouse. A validated, linked goods receipt is the fulfilment event; no territory sample transfer is created. Partial receipts remain open. Receiving warehouse stock for a sample request is only an intermediate step until allocation and delivery to its destination.

### Shared safeguards

- Add request-linked reservations and fulfilment/receipt ledger records. Available-to-promise stock must subtract live reservations consistently across stock-consuming paths, including order dispatch and manual transfers.
- Stock service functions must accept an existing transaction so decision, reservation, shipment/receipt, counters, audit and notification events commit together.
- Guard both batch and product counters, check affected-row counts, and roll back on any mismatch. Prevent negative stock, duplicate receipts and over-fulfilment under concurrency.
- Link receipts/transfers through IDs, not free-text request references. A received quantity can satisfy a request once only; several requests may split one receipt through explicit allocations.
- Preserve existing `SamplePlan` reservations when computing usable territory stock. Replenishment does not silently increase doctor sample budgets or record a sample handout.
- Existing direct transfer history stays valid. Request-based transfers must use the new dispatch/receipt path and cannot be fulfilled again via an unrelated adjustment.

## 7. Web and mobile design

Add **Inventory > Stock Requests** to both navigation registries and global search. Samples gets a **Requests** entry/deep link into the same feature, filtered to sample purpose. Inventory Hub gets a matching fulfilment entry. This is one module with shared records.

| Surface | Layout and actions |
|---|---|
| Queue | My requests, Needs my action, Fulfilment, History; Admin resolution only when authorised. Counts, search, purpose/status/territory/priority/date filters |
| Desktop web | Existing `PageHeader`, filter bar and `DataTable`; detail in `RightDrawer`, with a stable shareable request URL |
| Narrow web | Shared shell spacing, wrapping actions, scrollable table and full-width detail drawer; no page-level horizontal overflow |
| Flutter phone | `PrCard` request list with reference, territory, status, current owner, requested/received progress and needed-by date; full detail page with a sticky primary action |
| Flutter tablet | Existing adaptive breakpoints; wider product rows and list/detail arrangement where space allows |
| Request form | Details -> select products -> quantities/review; server-resolved reviewer shown before Submit request |
| Review detail | Requested versus approved/received quantities, current availability, reason, prior decisions and named next recipient; comments required for return/reject/forward/override |
| Fulfilment detail | Approved/outstanding quantities, stock availability, batch allocation, expected date, dispatch and receipt sections |
| Timeline | Who submitted, endorsed, forwarded, approved, allocated, dispatched and received; comments, timestamps, revision and discrepancy history |

Use existing light/dark and tenant-brand tokens and the components specified in `docs/ui-conventions.md`: web `Button`, `Field`, `FormError`, `Badge`, `Skeleton`, `EmptyState`, `Modal`/`RightDrawer`; Flutter `PrButton`, `PrCard`, `PrBadge`, `PrStepIndicator`, existing loading/error/empty widgets. Routine surfaces remain neutral with brand-colour actions. Status always includes text, not colour alone. Retain keyboard/focus handling, text scaling, touch targets and reduced-motion support.

No duplicate notification on Submit request: show a success message and **Track request** link. Request details show the responsible person's name and the next expected action, including when waiting for stock.

## 8. Notifications and complete wiring

| Event | Recipients |
|---|---|
| Submitted / resubmitted | Assigned reviewer only; requester gets local confirmation and history |
| Endorsed / forwarded | Next reviewer and requester/beneficiary, deduplicated |
| Approved / rejected / returned | Requester/beneficiary; approved work also goes to its fulfilment owner |
| Routing failure | Eligible resolution admins plus actionable status to requester |
| Reassigned | New owner and requester; old holder loses actionable queue ownership |
| Waiting for stock / expected date changed | Requester when status/date actually changes |
| Stock allocated / dispatched | Requester and assigned receiver, deduplicated |
| Receipt / discrepancy / closed with shortfall | Requester plus responsible fulfilment owner; reviewers inspect history rather than receiving every stock event |
| Withdrawal | Current owner only; initiator sees local confirmation |
| Pending reminder | Current responsible owner after 48 hours, at most once per day; no automatic escalation |

Create durable request events with recipient delivery records in the same transaction as the business action. Extend the existing notification worker and push helper; no extra worker process is needed for this feature. Reuse delivery/backoff code where safe without forcing stock requests into client-specific event tables.

Wire targeted web Alerts, mobile inbox queries, unread counts, FCM, foreground device alerts and background/cold-start navigation. Use a shared event ID across channels, a unique event-recipient key, and device deduplication. Retry transient failures without duplicating inbox entries; suppress stale actionable notifications after ownership changes. Respect preferences and quiet hours. Delivery failure never rolls back a business decision.

Canonical web route: `/stock-requests?request=<id>`; mobile resolves the same identifier. Extend web alert-link mapping, Flutter notification route allow-list, app router and post-login navigation. Recheck authorisation before showing details. Refresh queues, counts, request details and relevant stock caches after decisions, receipts, notification taps and app resume.

## 9. API, storage and offline behaviour

Proposed tenant-scoped storage:

- `StockRequest`: reference, purpose, destination, creator/beneficiary, route snapshot/version, review stage, approval status, current owner, fulfilment owner/receiver, priority, needed-by, reason, revision, optimistic version, timestamps and routing issue.
- `StockRequestLine`: product/unit snapshot, requested/approved quantities and links to reservations/shipments/receipts. Derived totals must reconcile to movement records.
- `StockRequestRevision`: immutable submitted snapshots; extended `ApprovalStep` for decisions and hand-offs.
- `StockReservation`, `StockFulfilment`, `StockFulfilmentLine`, `StockReceipt` and receipt lines: explicit allocations, transit, acceptance and discrepancies linked to batch and movement IDs.
- `StockRequestEvent`/recipient delivery records: durable lifecycle delivery with unique event/recipient identity and retry state.
- `StockRequestRoutingPolicy` and idempotent mutation receipts: versioned routing plus safe web/mobile retries.

API under `/api/v1/stock-requests`: create draft, list/detail/counts, submit, return, reject, endorse/forward, approve, resubmit, withdraw, assign, allocate/release, dispatch, receive, reconcile and close-remainder actions. Scope every lookup by tenant. Separate draft creation from submission; acceptance returns the reference, actual status, owner and permitted actions. Use action version checks and unique mutation IDs for submissions, decisions and every stock movement.

Offline: allow local drafts and queued submissions with **Waiting to sync**. Show **Awaiting review** only after server acceptance. Retrying retains the same mutation ID. Approval, allocation, dispatch and confirmed receipt require connectivity. Cached availability is labelled with its last refresh; it cannot authorise a stock movement. A request never adds usable inventory to an offline cache. Revalidate account, permission and territory on replay; preserve failed drafts with a useful explanation. Clear scoped caches when accounts or territory access change.

## 10. Implementation sequence and acceptance

1. Schema, routing configuration/preview, permission registry, request service, state/version guards and audit history.
2. Transactional stock-service changes, reservation-aware consumers, linked goods receipts, dispatch/receipt and partial/discrepancy handling.
3. Web queues/forms/detail/fulfilment and Samples/Inventory navigation entry points.
4. Flutter request/review/receipt screens, offline drafts/submission and adaptive layouts.
5. Existing worker integration, inbox/counts, FCM/foreground handling, exact deep links, reminders and cache invalidation.
6. Integration and UI tests, tenant setup validation, staged API/worker/web/mobile release with feature gating until all required parts are available.

Required acceptance scenarios:

- MR raises a zero-stock request; only the immediate manager receives its initial notification.
- Manager forwards to head; head endorses to central admin; central approval and fulfilment remain separate.
- Manager/head/admin-created requests never self-approve; on-behalf requests cannot be approved by the beneficiary.
- Missing head, inactive reviewer, cycles, hierarchy changes and permissions revoked mid-request remain visible and recoverable.
- Return/resubmit resets prior approvals; retries and simultaneous decisions do not duplicate requests or history.
- A warehouse receipt does not falsely fulfil a sample request. Only its linked allocation/dispatch/receipt advances fulfilment.
- Two requests and a sales dispatch competing for stock cannot oversell the same batch or drive either balance negative.
- Requested 30, approved 20, dispatched 12, received 10 shows the right approved remainder and 2-unit receipt discrepancy; it is not marked complete.
- Duplicate receipts, expired/recalled batches, cancellation after dispatch and partial closure preserve balanced stock and audit history.
- Primary/secondary territory scope, tenant isolation, direct URLs, exports, mobile replay and deep links enforce the same access.
- Samples budgets, existing plan reservations, normal sales orders and historical transfers keep their intended behaviour.
- Notification retry produces one inbox item; foreground/background/terminated-app FCM taps reach authorised details on a real device. Requester receives no submission push.
- Web at 390/768/1440 widths and Flutter phone/tablet pass light/dark, loading, empty, error, keyboard, text-scale and permission-state checks.

Completion: a field user can raise a shortage, see exactly who holds it, follow it through the configured head and central inventory approval, receive partial or full stock with an auditable batch trail, and get the correct status notifications in either app.

## 11. Proposed defaults to approve with this plan

- Name: Stock Requests; two purposes, sample and company-inventory replenishment.
- Mandatory reporting-line endorsement to the configured territory head, followed by central stock-release approval; configurable explicit route for central staff.
- Destination sample stock remains territory-owned; personal rep custody is not introduced.
- Partial fulfilment and receipt confirmation are required; stock-added-to-warehouse is not sample-request completion.
- Existing UI/theme/RBAC and notification worker are extended; requester submission notifications remain suppressed.

These are proposed product decisions, not assumed live tenant settings. Approving implementation should approve these defaults; tenant-specific head and owner mapping is selected during setup.
