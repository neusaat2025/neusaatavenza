# Headquarter access correction rollout

Deploy migration `20261029090000_assignment_provenance` and the API before web/mobile. Existing assignment origins remain unknown; the migration does not remove access or alter historical work.

Preview ambiguous secondary grants and the manager's current effective scope:

```sh
npx tsx scripts/reconcile-headquarter-access.ts --tenant TENANT_ID --manager MANAGER_ID
```

Review the printed assignment IDs. Explicitly retain administrative secondary grants and remove confirmed obsolete assignments. Comma-separated IDs are accepted:

```sh
npx tsx scripts/reconcile-headquarter-access.ts --tenant TENANT_ID --retain ASSIGNMENT_ID --remove OBSOLETE_ID
```

The command remains read-only until `--apply` is included. After review, use `--enable-scope --apply` to activate the existing tenant feature flag. Preview the manager again after activation. No production command is run automatically.

Pilot a manager with reportees in several Headquarters. Verify clients, planning, orders, samples, visits and unrelated-user denial; verify HRMS movement and inactivation, explicit secondary retention and automatic mobile refresh. Preserve pending offline work and let the server validate it on replay. Test minimal Doctor entry, cached qualification, directory counts and Route search on the Samsung device. Device and production checks require the corresponding environment and are separate from unit tests.
