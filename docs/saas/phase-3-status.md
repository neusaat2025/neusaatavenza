# Phase 3 status: Core and Pro verification

Every existing Avenza module, API prefix, report, background job and navigation entry was checked against the plans.

## Must decide before selling

| Item | Detail |
| --- | --- |
| **Incentives** | Built on 2026-12-02 (see launch-plan.md, Step 1). The catalogue entry is "Sales targets and incentives" again. |
| **Features not on the price sheet** | e-Learning and Compliance / integrity review are in Pro. Confirm or move them in the Plans screen. |
| **Workforce and Enterprise** | Not sellable yet. HRMS is not ported, so Workforce currently adds no screens to Pro. Enterprise adds only the existing payroll-status and travel-attendance screens. |

## Problems found and fixed

| Problem | Fix |
| --- | --- |
| A rep locked out by strikes could not appeal on Core, because the plan gate blocked `/account-integrity` (introduced in Phase 1) | The prefix is never plan-gated. Without the integrity feature, no new strikes are issued, so nobody new is locked. Integrity scores are still recorded. Suspension and expiry still apply |
| 13 API prefixes belonging to features were not plan-gated (for example `prescription-intent`, `doctor-inventory`, `sample-budget`, `payroll-integration`) | `ENTITLEMENT_EXTRA_MODULES`, separate from `endpointModules` so write permissions and offline sync do not change |
| Core could run Pro reports (sales, samples, RCPA, integrity), because `reports` is in every plan | Each report has an owning module in `reports/entitlement.ts`. Enforced in the catalogue, run, legacy download, queue, worker, job list and stored-file download |
| Mobile sync sent the product list, including stock, on every plan | Empty unless a feature that uses products is on |
| The Avi companion ignored the plan | `resolveEffectivePermissions` now applies it |
| AI insights, churn, visit prediction and coaching jobs ran for every organisation | Run only with `sfa.analytics` and a live subscription |
| Hourly reminder checks ran for inactive organisations; stock, sample and batch checks ran on Core | Inactive organisations are skipped in the per-organisation checks; stock, sample and batch checks need their feature |
| Core web pages called Pro APIs and would get errors: doctor detail, tour plan, route planner, stockist drawer, report filters | Those calls run only when the feature is on. The doctor sample-stock card is hidden |

`/targets` and the "target vs achievement" report use call targets, so they belong to Core coverage. Sales targets (`/sales-targets`) are Pro.

## Tests that keep this correct

- `entitlement-coverage.test.ts` fails if a module, API prefix, or web or mobile navigation entry is added without a plan decision. It also holds the plan-by-module table.
- `entitlement-matrix.test.ts` calls every gated prefix through the real guard, for all four plans, with GET, POST, PATCH and DELETE.
- `reports/entitlement.test.ts` fails if a report has no owning module. An unlisted report is refused under any plan that blocks modules.
- `strike-entitlement.test.ts` checks that there are no strikes without the integrity feature.
- The integration test has 5 new Core scenarios. With the appeal fix removed, its lockout scenario fails.

## Results

- API and web type checks pass, and the web production build succeeds.
- Integration test on a real PostgreSQL 18: 20 of 20 pass. Redis is not used, and `enqueueAudit` is stubbed. The scratch database was dropped.
- API suite: 2,739 pass, 34 fail, 20 skipped (the opt-in integration tests). The failures are in the same 10 files that fail with 34 failures on the original code.
- Web suite: 191 pass, 2 fail. The failing tests and the files they check are identical to the original repository.
- Not tested: web pages in a browser, the mobile app on a device, and the background workers running against Redis. The web call checks were found by a text scan, so a call built in an unusual way could be missed.

## Known problems

1. **Fixed in the new product before Phase 4, see phase-4-status.md. Still present in the original repository:** requests can hang when Redis is down. If the API starts while Redis is unreachable, `auditQueue.add()` stays pending (still pending after 15 seconds in an isolated check), so the database fallback in `enqueueAudit` never runs. It is awaited in 33 places, including orders, schemes and chemists. A plain timeout could write an audit row twice when Redis returns, so the fix needs a de-duplication key. Fix before launch.
2. **Open lock cases after a downgrade.** The rep can appeal and the review API works, but the Access Reviews screen is hidden without the integrity feature. Close open cases before removing it, or switch the feature back on for that organisation. *Since 2026-12-05 the console warns and asks for confirmation before a plan change or switch-off that leaves open cases (launch-plan.md, Step 5).*
3. **`permissionFor` checks the role only.** This is deliberate, so lock cases can still be reviewed. New routes outside the normal gate must check the plan themselves.
4. **Mobile error handling is unchecked.** How the app handles `FEATURE_NOT_ENABLED` and `TENANT_INACTIVE`, including its offline queue, is part of Phase 6.
5. **A new environment cannot be built from the Prisma migrations** (see the Phase 2 status). Fix before the first deployment.
6. **Accounts lock at 5 active strikes** (`LOCK_THRESHOLD`). `CLAUDE.md` says 3. Decide which is right before quoting it to customers.
