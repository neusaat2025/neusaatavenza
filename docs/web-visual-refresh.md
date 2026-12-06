# Avenza web visual refresh — review milestone

## Status and boundary

The shared visual foundation and five representative screens are implemented for design review. This is not yet the completed, page-by-page rollout or a production release.

The first review set is Dashboard, Doctors (including the add form styling), Secondary Orders, Client Approvals and HRMS Integration Settings. Shared tokens and components also affect other pages, but those pages still require a custom-style audit after this review.

No API, database, RBAC, payment, approval, inventory or mobile logic was changed for this redesign. Existing work already in the checkout is retained. The HRMS reference repositories are not modified.

## Visual contract

- Inter throughout; 24px page titles, 18–20px section headings, 14px body text, 12–13px supporting text.
- White navigation/cards, grey page background, solid blue primary actions. Semantic statuses and chart series remain distinct.
- 240px sidebar / 64px collapsed rail, 64px header. Tenant branding appears in the sidebar, narrow header and mobile drawer.
- Appearance contains theme, navigation and density controls. Existing persisted choices remain valid; only users without a theme preference default to light.
- Existing routes, menu grouping and workspace/permission filtering are retained. Tabs remain an optional desktop navigation mode.
- Flat bordered cards, quieter shadows, 8px controls / 12px cards; comfortable touch targets.

## Reproducing the review

Run the web dev server on a dedicated port, then run the isolated fixtures. No API server or login credentials are needed. All API calls in these tests are intercepted; business writes fail the test.

```powershell
# Terminal 1 — apps/web
$env:NEXT_PUBLIC_API_URL='http://localhost:4000/api/v1'
pnpm exec next dev -p 3100

# Terminal 2 — apps/web
$env:PLAYWRIGHT_NO_SERVER='1'
$env:PLAYWRIGHT_BASE_URL='http://localhost:3100'
pnpm exec playwright test e2e/web-refresh.spec.ts e2e/design-tokens.spec.ts e2e/toolbar-menu-stacking.spec.ts --workers=1
pnpm typecheck
pnpm test
```

The review suite writes screenshots to `apps/web/test-results/web-refresh-*`. It covers all five screens at 1440px, 768px and 390px in light/dark themes; appearance controls, collapsed/sidebar/tab menus, notifications, mobile permission-filtered navigation and the order-entry dialog. Screenshots contain synthetic data, not production records. The unit suite protects existing validators, approval field grouping and target calculations.

## Remaining after design approval

Verification on 19 September 2026: web TypeScript validation passed, all 71 existing unit tests passed, and all 18 visual/navigation/token/toolbar checks passed. The captured review set includes light/dark desktop, tablet and phone layouts plus phone order entry. These fixture checks do not exercise production business writes or establish full workflow regression coverage.

1. Audit and align remaining Field, Clients, Sales, Inventory, Warehouse, Org, Insights, Settings and authentication page-specific styles. Do not replace semantic chart/map colours indiscriminately.
2. Validate populated, empty, error, long-text and enlarged-text states throughout those routes; extend representative screenshots as pages are migrated.
3. Run authenticated staging regressions for client saves, order confirmation/sharing, approvals, fulfilment, payments and integration settings with each relevant role. The fixture suite does not replace backend/workflow acceptance tests.
4. Deploy the coordinated web build only after design review and regression sign-off. No new environment variables or migrations are required by this visual refresh.

Do not deploy a partially audited redesign merely because shared CSS is ready. Other order-workflow changes already in this checkout have their own deployment requirements.
