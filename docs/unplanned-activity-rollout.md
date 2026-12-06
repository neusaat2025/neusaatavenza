# Field activity and approval corrections

Deploy API and worker compatibility first, followed by web and mobile. No database migration is required. Existing approved reports remain frozen; new late orders follow the DCR amendment workflow.

Verify with a representative account: an unplanned visit, an order-only day, a Quick Visit against a planned client, an offline replay, and a manager two levels above the requester. Stock requests retain their manager, Headquarter head and central stages. Test the actual mobile device before broad rollout.

## Missing DCR preview and repair

This tool only creates missing reports backed by recorded activity. It skips existing reports and approved non-field days. Date ranges use an exclusive end date, are limited to 31 days, and abort before writes if any source exceeds 500 activities. Narrow the range when necessary.

Run inside the API image, replacing the tenant ID:

```bash
npx tsx scripts/repair-missing-dcrs.ts --tenant TENANT_ID --from 2026-10-01 --to 2026-10-29
```

Review the preview before adding `--apply`. Run against a staging copy first. The application does not run the repair automatically during deployment.

## Verification

Check DCR submission with no Tour Plan, primary/secondary order labels, approved-day amendments, My Day completion, senior-manager decisions, rejection reasons, and optional doctor qualifications. Confirm an unrelated manager and the requester cannot approve. Repeat accepted mutations and confirm visits, stock and completion events are not duplicated.
