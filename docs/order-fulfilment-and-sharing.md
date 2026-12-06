# Order fulfilment and Stockist sharing

## What changes

Secondary orders are customer bookings, not company stock movements. Select a Doctor, Chemist or Farm and an eligible Stockist, add catalogue/custom products, save a draft, then confirm. Confirmation is stored as `booked`. Catalogue prices come from Product Master. Custom lines remain unpriced and are excluded from monetary achievements. The displayed priced subtotal is not a final quotation when custom lines exist.

Primary orders are Stockist purchases from the company. All new orders, including administrator-created orders, require an independent review before warehouse allocation:

`Draft → Confirmed / manager review → Approved / warehouse → Partial or full dispatch → Delivery`

Commercial, approval and fulfilment states are separate. Creating or confirming a new order does not deduct stock. The existing outstanding-balance/payment formulas are retained; partial shipment does not create another amount due. Payment recording remains restricted to the existing manager/admin roles, not warehouse membership.

## Required setup

| Configuration | Why it is needed | Required |
| --- | --- | --- |
| Active customer/Stockist and valid territory IDs | Booking options and API validation use mapped territories, never city-name matching | Yes |
| MR primary/secondary territories or manager reporting territory scope | Limits customer and Stockist selection | Yes for non-admin booking |
| Product Master PTS/PTR and tax values | Server-controlled primary/secondary pricing | Yes for catalogue lines |
| Local `User.managerId`, synchronized from HRMS where used | Routes primary confirmation to the creator's immediate manager | Yes, or explicit administrator resolution |
| HRMS integration inventory/sample custody departments and active synchronized members | Defines the shared warehouse fulfilment pool | Yes before fulfilment |
| Active product batches, expiry dates, free batch quantity and company quantity | Supports safe reservation and dispatch | Yes before allocation |
| Existing notification worker, Redis and FCM configuration | Delivers durable inbox/push events and daily reminders | Yes for background alerts; decisions remain committed during delivery outages |
| Tenant `settings.timezone` | Daily 09:00 reminder timezone | Optional; defaults to `Asia/Kolkata` |
| Customer phone and existing OTP configuration | Verifies confirmation for tenants requiring OTP | Required only when OTP is enabled |
| Stockist phone | Opens their WhatsApp chat | Optional for downloads/system file sharing |

No new WhatsApp Business credentials are needed. This release uses manual file sharing. Tenant branding title is captured in the booking copy; the tenant name is the fallback. No new environment variable enables the workflow.

## Secondary-order operator steps

1. Open **Sales → Secondary Orders**, choose customer type, then search for a published active customer.
2. A valid linked Stockist is selected automatically. Otherwise choose a Stockist in your authorized territories. Choosing here does not alter the customer master.
3. Select catalogue products together, then enter quantities, permitted discounts and free quantities. Company stock availability does not block secondary bookings.
4. Add a custom product when needed: name, pack/unit and quantity are required. Manufacturer and notes are optional. Price is **To be confirmed by stockist**; this does not create a Product Master entry.
5. Save, then confirm. Complete customer OTP verification if configured. Confirmation locks the customer, Stockist and commercial lines.
6. Open the confirmed order's Stockist sharing controls. Download/share PDF or paginated images. Each is generated from the immutable confirmation snapshot, not current addresses or current master prices.
7. **Open Stockist WhatsApp** opens the saved number with text only. Attach the downloaded file yourself. A system share sheet can share files but cannot guarantee the selected recipient.
8. After sending, choose **I have shared this order**. History distinguishes downloaded, share opened and explicitly marked shared, including actor/time/revision. None is delivery confirmation.
9. For a correction, cancel with a reason and send a cancellation update. Create a replacement draft, which references the original. The cancelled order remains historical. A newly generated copy of a cancelled order is clearly marked cancelled; previously downloaded files cannot be recalled.

Historical bookings without a confirmation snapshot remain readable but are not silently given reconstructed documents. They must not be misrepresented as immutable historical confirmations.

## Primary-order operator steps

### Representative and reviewer

1. Create a draft with an authorized Stockist and master-priced products. No stock is reserved or deducted.
2. Confirm the draft. The creator's active immediate manager receives the assigned review. Full permission does not bypass independent review.
3. Open **Approval & shipments** from an order, or the order fulfilment screen's **Assigned** tab. The recorded reviewer can approve, return or reject without general inventory-administration powers.
4. Missing/inactive/cyclic reporting links go to administrator resolution. An administrator with Full order access assigns an independent reviewer and records a reason. Ordinary hierarchy changes do not silently move a pending assignment.
5. A returned order becomes an editable draft and is reconfirmed as a new commercial revision. A rejected order remains cancelled/history and can be copied into a fresh draft. The previous decision remains in history.

### Warehouse

1. Open **Warehouse → Order Fulfilment** on web/mobile. This is the same primary-order record, not a duplicate order system. Warehouse Home links to operational queues.
2. After approval, any active configured store member may allocate, irrespective of their base MR/manager role. Store membership does not grant approval, commercial editing or payment recording.
3. Allocate by product line and usable batch. Physical quantity includes paid and free units. Allocation reduces free company and batch stock exactly once. A shortage holds fulfilment; it does not block approval.
4. Dispatch selected reserved quantities. A partial dispatch splits the reservation, leaving the remainder reserved. Record invoice and transport/delivery references. Dispatch does not deduct stock a second time.
5. Progress each shipment to in transit and delivered. Delivery credits the existing Stockist inventory ledger once per shipment allocation. The order completes only after all paid and free quantities are delivered.
6. Release unused undispatched reservations to restore exactly their reserved quantities. After a rep requests cancellation, allocation/dispatch are blocked until warehouse/admin accepts cancellation or declines the request with a reason.
7. Whole-order cancellation is allowed only before dispatch; it releases reservations and reverses the unpaid balance once. Collected payments remain historical and are not automatically refunded. After dispatch, use discrepancies; short-closing and financial returns are not introduced here.

No active store members means **Fulfilment unavailable** and administrator attention, never automatic completion. Department removal or account inactivation revokes fulfilment immediately at the API.

## Offline, retries and notifications

- Mobile draft writes that lose connectivity use the existing persistent mutation queue and a stable submission key. The UI reports **Waiting to sync**. A lost create response and its replay do not create two orders or increment the balance twice.
- Confirmation, approval, allocation, release, shipment actions and document generation require server connectivity. Warehouse mutations are rejected by offline replay.
- Version conflicts require a reload. A retry of the same warehouse mutation ID/content returns its committed receipt; reusing it for different content is rejected.
- API actions always check current authority; menu visibility is not authorization. Fulfilment screens discard inaccessible data after an authorization/not-found response.
- Durable workflow events drive web alerts, mobile inbox entries and FCM with one event identity. Retry never repeats an inventory decision. Department/reviewer membership and actionability are rechecked before delivery.
- Daily reminders run after 09:00 tenant time for work idle at least 24 hours. They are deduplicated per recipient/day and never automatically approve or escalate. The worker must be running; a stopped worker cannot send reminders until restarted.
- Order detail history remains the decision/movement record even when a phone has no FCM token or push preferences disable delivery.

## API outline

All paths below are under the existing authenticated API prefix.

| Endpoint | Purpose |
| --- | --- |
| `GET /orders/options` | Territory-filtered Stockist choices for primary booking |
| `GET /secondary-orders/options` | Search/paginate customer or Stockist options; prefer a selected customer's territory |
| Existing primary/secondary create/update endpoints | Compatible drafts and server-controlled prices; secondary accepts legacy Chemist payloads |
| Existing status endpoints | Confirmation/cancellation rules; direct warehouse-stage status writes are blocked |
| `GET /orders/workflow` | Mine, Assigned, Team, Fulfilment, History and Legacy views |
| `GET /orders/:id/workflow` | Authorized snapshot, holder, permitted actions, quantities, allocations, shipments and history |
| `POST /orders/:id/actions/:action` | Versioned, idempotent approval and warehouse actions |
| `GET /orders/workflow/report` | Scoped CSV, default last 31 days; optional `from`/`to`, maximum 366 days and 5,000 orders |
| `GET /secondary-orders/:id/document` | `format=info`, PDF, or `format=png&page=N` from confirmation snapshot |
| `POST /secondary-orders/:id/share-events` | Share opened or explicitly marked shared |
| `GET /secondary-orders/:id/history` | Confirmation/cancellation and recipient-specific sharing history |

Primary actions: `approve`, `return`, `reject`, `assign`, `request_cancellation`, `decline_cancellation`, `cancel_draft`, `cancel`, `wait`, `allocate`, `release`, `dispatch`, `in_transit`, `deliver`, `discrepancy`, `reconcile_legacy`. Supply `version` and a unique `mutationId`; use `allowedActions` rather than reconstructing eligibility in a client. Required reasons and action-specific inputs are validated on the server.

## Production rollout — do not skip legacy reconciliation

### Order document header and Doctor shortcuts

In **Settings → Branding → Order document header**, administrators can upload a separate PNG/JPG/WebP logo (maximum 2 MB) and set the legal company name, address, GSTIN, CIN, contact number, email and website. GSTIN/CIN and other non-applicable details can be left blank. Company name falls back to existing branding/tenant name. Logo upload/removal saves immediately; text fields use **Save order header**. These settings do not change the app icon or turn a booking copy into a tax invoice.

The confirmed secondary order freezes the entire header, including logo bytes. Changes affect **new confirmations only**; existing confirmed documents are not rewritten. No additional environment variable or database migration is needed for these header settings.

Doctors can be selected in Secondary Orders, or preselected through **Quick order** on Doctor details (web/mobile). Mobile **Log visit** offers **Take order for [customer]** after selection; it uses the same draft form in a sheet and leaves the visit draft intact. Visit details also offer the shortcut. Saving an order does not submit a visit or confirm an order: open Secondary Orders to confirm/OTP and share. Shortcuts require Write/Full Secondary Orders permission, and server territory/active-customer rules still apply.

1. Back up PostgreSQL and test restoration. Rehearse this release on a production-like staging copy.
2. Pause order writes and stop the old API/workers before applying the migration. **Do not run the old binary against the new schema:** old draft logic deducts stock and the new default marks new orders as workflow v2.
3. Install the locked dependencies on the deployment platform with `pnpm install --frozen-lockfile`. This includes `sharp` for image generation; verify its platform binary is installed on Ubuntu.
4. In `apps/api`, run `pnpm exec prisma migrate deploy`, then `pnpm prisma:generate`. Do not use `db push` as a substitute. The migration is `20260919090000_order_fulfilment`.
5. Build API/shared/web using the project's deployment commands, then start the matching API and notification worker versions together. Release the compatible Flutter build. Do not restore the old API as a casual rollback after new allocations exist; use a reviewed recovery plan.
6. Confirm the migration tagged existing primary orders as `workflowVersion=1`. It does **not** restore or deduct inventory. Existing completed/cancelled orders remain unchanged.
7. Inventory administrators review **Legacy** open orders before adoption. Reconcile physical/company/batch records, identify the paid quantities already deducted, and record batch assignments with an audit reason. Explicitly declare whether batch quantities were already deducted and whether any delivered quantities were already credited to Stockist inventory.
8. Adoption never deducts company stock again. It may deduct batch stock only when explicitly declared not already deducted. Preserve actual historical shipments. Inconsistencies stay held. Legacy paid quantities must reconcile completely; free units require new allocation after approval.
9. Adopted orders without independent approval stay in administrator resolution until an independent reviewer is assigned and approves. Existing payments and shipment evidence are preserved.
10. Validate managers, territory mappings, active store membership, batches, inbox delivery, FCM and installed mobile versions. Pilot one territory through the checklist below before allowing all users to book/fulfil.

The legacy UI captures one opening batch/state per line. The audited API supports multiple opening allocation entries for a line. Complex legacy multi-batch reconciliation should be performed through reviewed API requests, not by guessing a single batch.

## Pilot acceptance checklist

- Doctor, Chemist and Farm: confirm a catalogue-plus-custom order; unauthorized/unmapped parties are rejected through both the form and direct API.
- Capture company, batch, Stockist, customer and sample balances before/after every secondary action: none changes.
- Confirm an order, then change the live product/customer master: regenerated PDF/images retain the confirmation values. Test long orders, cancellation marking, download and manual sharing on actual Android/iOS/browser targets.
- An MR and a Full-access admin both require an independent primary approval. Test self-manager, missing/inactive manager, return/reconfirm, rejection and explicit reassignment.
- Start with company/batch free stock of 30. Approve an order for 10 paid + 2 free. Allocate 12: both free balances become 18. Dispatch 5: both remain 18. Deliver 5: Stockist gains 5. Dispatch/deliver the remaining 7: Stockist total gain becomes 12. Replay each action: no further stock movement.
- Competing orders attempting to reserve the final batch units must not oversell. Repeat on real PostgreSQL, not only service mocks.
- Release and pre-dispatch cancellation restore only outstanding reservations. Verify partial payments, outstanding balances, paid advances and credit limits against the existing finance workflow.
- A normal MR-role store member can fulfil; an ordinary manager cannot dispatch without store membership. Remove the member while viewing the order and verify subsequent actions and deep links are denied.
- Test no-store alerts, recovery, manager alerts, requester decisions, 09:00 daily digests, push preferences, failed FCM retry, mobile/web read state and exact-order notification taps.
- Test offline draft creation, a server-committed/lost HTTP response, restart/replay, and access revoked before replay. Warehouse/approval actions must never be queued.
- Verify scoped operational CSV, secondary customer-type exports, unpriced quantity separation and DCR summaries. Reconcile historical orders without changing existing balances.

Automated checks cover service decisions, mocked atomic inventory/idempotency, territory filtering, PDF/PNG generation, notification ownership/retries, route compatibility and Flutter layouts. Deployment migration, real PostgreSQL contention, physical-device share sheets and live FCM delivery still require the staging/pilot checks above.
