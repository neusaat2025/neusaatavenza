# eSSL attendance integration boundary

> **Neusaat Avenza (the SaaS product) does not use this arrangement.** It receives eSSL punches itself. See
> [scripts/essl-sync-agent/README.md](../scripts/essl-sync-agent/README.md) and Step 2.2 in [saas/launch-plan.md](saas/launch-plan.md).
> The rest of this page applies only to the older setup, with Avenza and HRMS as separate products. These rules still
> apply: never open the eSSL database to the internet, and never match punches to people by employee code. Use the device codes set up by HR.

eSSL attendance is owned and ingested by Neusaat HRMS. Avenza must never connect to the eSSL database, store its SQL credentials, accept biometric API keys, or reproduce device-user mapping.

The supported identity path is:

```text
eSSL device user code
  -> reviewed HRMS biometric employee mapping
  -> HRMS employee UUID
  -> Avenza User.hrmsEmployeeId
```

`User.employeeCode` is informational and must not be used to join biometric punches. HRMS remains authoritative for shifts, overnight attendance, corrections and payroll. Avenza consumes only the existing authorized HRMS attendance/payroll integration.

Production setup and database-discovery instructions live in the HRMS repository at `scripts/essl-sync-agent/README.md`. The eSSL database must remain local/LAN-only; it is never exposed to the Avenza API or public internet.
