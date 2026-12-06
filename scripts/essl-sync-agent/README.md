# Neusaat Avenza eSSL sync agent

Runs on the Windows PC that has the eSSL software (eTimeTrackLite). Every 10 minutes it reads new punches from the eSSL database and sends them to Avenza over HTTPS. It only reads from eSSL, and sends only device codes, times, in or out, and which device was used. It never sends fingerprints or faces.

Avenza decides where each run starts, and saves each batch completely or not at all. If a run stops, the next one continues from there. Nothing needs repairing by hand, and no punches are kept in files on the PC. Each run reads the last 6 hours again. Once a day it reads the last 7 days again, so punches from a device that was offline are not missed. Sending a punch twice does no harm.

## What you need

- Windows PowerShell 5.1 (included with Windows 10 and 11) and outgoing HTTPS to the Avenza API.
- eSSL data in **SQL Server**. For Access, MySQL or Oracle, use eSSL's **Parallel Database** export to SQL Server.
- Somebody who manages the eSSL database, or the eSSL vendor.
- A code-signing certificate for the release scripts. Unsigned scripts do not run.

Never guess or reset eSSL or SQL passwords, never use `sa` or the eSSL program's own login, and never open SQL Server to the internet.

## 1. Set up Avenza

In **People > Biometric Devices**:

1. Add a connection. You will need its **connection code** later. Capital letters matter.
2. Add its device codes, one by one or from a CSV file. `0007` and `7` are different codes.
3. Switch the connection on.
4. Make a key (company admins only). It is shown only once, so make it when you reach step 4 below.

## 2. Give the agent read-only access to the punches

1. To find likely tables, run this command. It changes nothing:

   ```powershell
   .\Invoke-EsslSync.ps1 -Mode Discover
   ```

2. Ask the vendor or database administrator which table is right. Do not rely on the list alone.
3. Create a Windows account for the agent, such as `svc_neusaat_essl`. It must not be an administrator, and needs the **Log on as a batch job** right.
4. The database administrator fills in `dba-bootstrap-template.sql`, checks it and runs it. It makes one view and lets the agent's account read only that view.

| Column | Why it matters |
|---|---|
| `SourceRecordId` | Identifies each punch. It must never change or be reused, or punches can be missed or overwritten. Required. |
| `DeviceUserCode`, `PunchTime` | Required. Times must be in the time zone set in `essl.sourceTimeZone`. |
| `Direction` | `in` or `out` (`0` or `1`, and similar words, also work). **Needed for night shifts.** Without it, possible night shifts and very long days go to HR to check. Check what the numbers mean in your eSSL software. If `0` is not in and `1` is not out, convert them in the view. |
| `SourceUpdatedAt` | Optional. Stops an older version of a punch replacing a newer one. |

A change made in eSSL is picked up if the punch's new time is within the part being read again: the last 7 days, once a day. Deleting a punch in eSSL does not delete it in Avenza. For both older changes and deleted punches, HR enters the day by hand.

## 3. Install

1. Sign the four agent scripts with your certificate: `Invoke`, `Initialize`, `Install` and `Uninstall`. Use an `AllSigned` policy, and do not use `-ExecutionPolicy Bypass`.
2. In PowerShell, opened as an administrator:

   ```powershell
   .\Install-EsslAgent.ps1 -TaskCredential (Get-Credential '.\svc_neusaat_essl')
   ```

   This copies the agent to `C:\Program Files\Neusaat\AvenzaEsslSync`, limits who can open its folders, and adds a scheduled task that is **switched off**.

3. Edit `sync-config.json` in that folder:
   - Set the API address, connection code, SQL Server and database.
   - Set `allowedTaskUser` to the agent's account.
   - Do not put keys or passwords in this file.
   - Keep `trustServerCertificate` as `false`. If SQL Server's certificate is not trusted, install the right certificate instead.

## 4. Save the key and test

Sign in as the agent's account, or open PowerShell as that account. Windows encrypts the key so that only this account, on this PC, can read it.

```powershell
cd 'C:\Program Files\Neusaat\AvenzaEsslSync'
.\Initialize-EsslAgent.ps1 -ConnectionCode 'HQ-1'
.\Invoke-EsslSync.ps1 -Mode Diagnose
```

If SQL Server does not accept Windows accounts, add `-SqlAuthentication sql` to the first command, use a login that can only read the view, and set `essl.authentication` to `sql`. `Diagnose` checks the database, the key and the device codes without sending any punches.

## 5. Before relying on it

Once the task is switched on, the punches become attendance, but days HR has already entered do not change. So keep entering days as you do now for 7 to 14 days. During that time, compare the device times in **Sync history** with your own records.

Two people should check that:

- for one day, the number of punches and the first and last times match eSSL;
- device codes belong to the right people (check at least 20), including any that start with zero;
- night shifts, breaks, missed punches and in/out directions look right;
- the agent's account cannot change the eSSL database or read anything else in it;
- the eSSL software still works normally.

Then switch on **Neusaat Avenza eSSL Sync** in Task Scheduler and watch the first run in Avenza.

## Every day

In **People > Biometric Devices**, check:

- **Connections**: a warning appears if nothing has been received for an hour.
- **Device codes**: choose the employee for each unknown code. Punches already received then become attendance.
- **Days to check**: enter each unclear day after asking the employee.
- **Sync history**: look at anything marked as failed or needing attention.

Logs are in `C:\ProgramData\Neusaat\AvenzaEsslSync\logs` and are kept for 30 days. They do not contain keys, passwords or individual punches. If eSSL returns an error, its text may name the server or database.

| Task Scheduler result | Meaning |
|---|---|
| 0 | Finished |
| 1 | Stopped. The log says why, and the next run tries again. |
| 2 | Finished, but some punches were not accepted. See Sync history. |

Punches more than 90 days old or more than 10 minutes ahead are not accepted. Punches ahead of time usually mean a device's clock is wrong.

## Common problems

| Message | What to do |
|---|---|
| `INVALID_KEY` or HTTP 401 | The key was revoked, has expired or was copied wrongly. Make a new key and run `Initialize-EsslAgent.ps1` again. |
| `WRONG_CONNECTION` | The connection code does not belong to this key. Check `sync-config.json`. |
| `CONNECTION_NOT_ACTIVE` | Switch the connection on in Avenza. |
| `TENANT_INACTIVE` or `FEATURE_NOT_ENABLED` | Check the company's subscription and plan. |
| `This PC was set up for a different connection` | Run `Initialize-EsslAgent.ps1` again with the right code. |
| `A row has no record ID` | The database administrator must fix `SourceRecordId` in the view. |

## Change, stop or remove

- **Replace a key**: make a new key, run `Initialize-EsslAgent.ps1` as the agent's account, run `Diagnose`, then revoke the old key.
- **Lost PC or leaked key**: revoke the key in Avenza straight away. Other keys keep working.
- **Stop for a while**: switch off the task, or pause the connection in Avenza. If it is off for more than 90 days, older punches are not accepted.
- **Update the agent**: switch off the task, replace the files with the new signed ones, run `Diagnose`, then switch the task on.
- **Remove it**: revoke the key, run `Uninstall-EsslAgent.ps1 -RemoveSecretsAndLogs` as an administrator, then ask the database administrator to remove its login. If the connection will not be used again, revoke it too. This cannot be undone. Attendance already saved stays.

**Moving from the older Neusaat HRMS agent:** switch off its scheduled task first. This agent uses different folders, settings and keys, and the old key does not work with Avenza.

## For developers

Run the tests with Pester 3, which comes with Windows. They do not connect to SQL Server or Avenza:

```powershell
Import-Module Pester -RequiredVersion 3.4.0
Invoke-Pester .\Invoke-EsslSync.Tests.ps1
```
