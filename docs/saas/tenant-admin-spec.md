# Tenant admin (organisation admin)

The tenant admin is the first admin the super admin invites. They manage only their own organisation's users and data.

## What they can do

| Area | Capability |
| --- | --- |
| Users | Invite one by one or bulk import from Excel (validated, all-or-nothing); set role and manager; deactivate and reactivate; reset passwords |
| Seats | See used against maximum users; an invite or import beyond `maxUsers` is blocked with a clear message; the minimum billable users is shown for information only |
| Organisation | Branding (logo, name, colours), timezone, org units, territories and headquarters |
| Roles and access | Module permissions per role within the features their plan allows |
| Approvals and policies | Approval routes, leave policies, statutory settings and similar, only for features enabled for them |
| My plan and features | Read-only list of what is included and not; plan, valid until, seats; a Request feature button that notifies the super admin |
| Data | Import and export their own masters (doctors, chemists, stockists, products, employees) |

## What they cannot do

- See or change another organisation.
- Turn features on or off, change plan, seats or price (super admin only).
- Use any feature that is off for the tenant; the screens are hidden and the API returns `FEATURE_NOT_ENABLED`.

## Behaviour rules

- Suspended or expired tenant: login shows "Your organisation's subscription is inactive. Contact your administrator."
- A feature switched off by the super admin disappears on the next refresh of the session; data is kept and returns when it is switched on.
- One email belongs to one organisation.
- Existing Avenza endpoints that stay: `routes/admin.ts` (invite, role, deactivate, branding); new checks added for `maxUsers` and tenant status.

## Built in Phase 2 (differences from this spec)

- User import skips rows with errors and returns them to fix (same as the client masters), instead of rejecting the whole file. Rows past `maxUsers` are rejected in the preview, and the import re-checks seats inside the transaction.
- Invitations send a 7 day password-setting link, never a password.
- Added public Forgot password and Reset password pages.
