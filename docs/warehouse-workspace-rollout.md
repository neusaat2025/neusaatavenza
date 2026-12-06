# Stock requests and warehouse workspace

## Configuration and deployment

1. Deploy the API, worker and web together with the compatible Flutter build. No new environment variable is required. Keep the notification worker running.
2. Back up the database, then run the normal Prisma deployment migration and generate the Prisma client. Migration `20260918120000_stock_department_fulfilment` makes the legacy policy fulfilment owner optional; existing owner values and history remain intact.
3. In **Settings → Integrations → HRMS**, sync employees and select the inventory/sample custody departments. Check that the intended employees are active and their mirrored department IDs match. The departments form one tenant-wide store pool, not separate physical warehouses.
4. Non-admin employees in those departments now receive a warehouse-only workspace. Their personal expenses, notifications, profile and payroll payments remain available. Review department selection before deploying: field reps should not be in the store pool unless this restricted workspace is intended. Admins keep their administration workspace.
5. In **Stock Requests → Routing settings**, select the purpose, territory, territory head and **Final approver**, enable the route and enter an audit reason. Any active tenant employee can be selected. Fulfilment departments and active member counts are displayed read-only; there is no new fulfilment-owner selection.
6. Existing requests retain their recorded approval chain. Only explicit, audited administrator reassignment changes an existing review. Legacy fulfilment owners no longer authorize open stock actions; current department members handle them. With no active store members, approved requests remain waiting and raise an administrator incident.
7. Use the existing mobile release-management controls to require the compatible build before switching store accounts. Old apps cannot display the new workspace even though the server denies their field-sales access.

## Who can do what

- Recorded manager/head: forward, return or reject their assigned request.
- Recorded final approver: approve quantities, return or reject. Assignment grants request access without general inventory or Product Master editing.
- A requester or beneficiary cannot approve their own request, including administrators.
- Store members: fulfil approved requests, receive request-linked stock, allocate, release, dispatch and reconcile. Membership alone never authorizes approval.
- Unlisted products: the assigned final approver can link an existing tenant product. Store members or an authorized Product Master administrator must create new catalogue entries. Approval waits until all products are resolved.
- Receiver: confirms the actual received quantity and reports discrepancies. Every decision and movement records its actor in request history.

## Workspace

Warehouse Home links to filtered stock queues and a separate product-setup queue (not a shared approval queue), Inventory Hub, Samples, Batch Tracking and Warehouse Reports. Warehouse Reports reuses company stock/exports, batch balances/expiry, territory sample ledgers and stock-request history; it does not expose the general sales/client report catalogue. Personal screens remain separate.

Permissions refresh on web focus/polling and mobile resume/sync/notification navigation. The API checks current membership for stock actions. Removed/inactive store members lose fulfilment authority. Mobile clears unauthorized directory caches; queued changes are retained as blocked/failed with an explanation and are never silently published. Review and stock-moving operations cannot be replayed from an offline queue.

## Pilot checklist

1. Use an MR-role employee in a store department. Verify Warehouse Home, inventory, samples, batches and products work; direct doctors, tour plan, visit, DCR, tracking, sales and general report URLs/API calls are denied.
2. Assign an active limited-permission employee as final approver. Submit through the reporting chain. Verify only that person can finally approve; no general inventory edit rights are granted.
3. Try creator/beneficiary self-approval, an unrelated employee and a different tenant. All must be denied.
4. Approve a sample request. Verify notifications for the requester and current store pool, then fulfil using two different store employees. Confirm approved quantities cannot be increased.
5. Repeat the same mutation ID and try a stale version from a second device. No duplicate movement or second decision should occur.
6. Dispatch, confirm partial receipt and reconcile the discrepancy. Verify receiver/store notifications and history identify the actual employee.
7. Remove a store employee from the selected department, sync HRMS and refresh the app. Their fulfilment actions and warehouse workspace should disappear. Remove all members and verify an administrator-resolution notice; restore a member and verify worker recovery.
8. Test an unlisted product with a limited final approver: linking existing products succeeds, creating a Product Master record is denied. A store member can complete product setup without gaining approval rights.
9. Test offline caches, blocked queued mutations, notification deep links, small/large screens and dark mode. Confirm normal non-store workflows remain unchanged.

Verification completed locally: API and web TypeScript checks, the complete API and web unit suites, targeted Flutter navigation/layout/cache/notification/payroll tests, and targeted Flutter analysis with no errors or warnings (existing router style notices remain). Additional approval-quantity and pre-approval stock-movement regression tests pass.

Local automated tests do not replace a pilot with the real database, HRMS department sync and device FCM delivery. No production deployment, department selection or minimum-mobile-version change is performed by this code change.
