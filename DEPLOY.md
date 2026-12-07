# Neusaat Avenza — running it on a production server

Written for: whoever sets up and looks after the Neusaat Avenza server. You
should be comfortable with SSH, Docker and DNS. No knowledge of the code is
needed.

Neusaat Avenza runs on one dedicated Ubuntu server. Everything it needs is in
`docker-compose.prod.yml`, and nothing is shared with any other install.

```
Internet ──► Caddy (ports 80, 443; HTTPS certificates)
              ├── APP_HOST ──► web     (Next.js)
              └── API_HOST ──► api     (Fastify)
                               worker  (emails, push, reports, payroll jobs)
                               postgres 16 · redis 7 · minio (private files)
```

Only Caddy is reachable from outside. The database, Redis and MinIO have no
public ports.

---

## 1. What you need first

| Item | Notes |
|---|---|
| Server | Ubuntu 24.04, 4 vCPU, 8 GB RAM, 80 GB SSD or more. The images are built on the server; the web build needs about 3 GB of memory. |
| Two DNS names | For example `app.neusaat.com` (web) and `api.neusaat.com` (API). A records pointing at the server. |
| Email sending | An SMTP provider that signs with DKIM (for example Amazon SES, Postmark, Zoho or Google Workspace). See section 6. |
| Off-server backup space | Any storage rclone can reach (Backblaze B2, S3, Wasabi, Google Drive). See section 7. |
| Sentry (recommended) | A project for the API; the DSN goes in `.env`. |
| Firebase (for phone push) | The service-account JSON for the `com.neusaat.avenza` Firebase project. Optional; without it push is off and in-app notices still work. |

---

## 2. Prepare the server

```bash
# as root
apt update && apt -y upgrade
apt -y install ca-certificates curl git ufw rclone
curl -fsSL https://get.docker.com | sh

# Firewall: SSH and web only.
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp
ufw --force enable

# A deploy user that can run Docker.
adduser --disabled-password --gecos "" deploy
usermod -aG docker deploy
mkdir -p /srv/avenza /var/backups/avenza
chown deploy:deploy /srv/avenza /var/backups/avenza
```

Give the deploy user a GitHub deploy key (read-only) and clone:

```bash
sudo -iu deploy
git clone git@github.com:<owner>/<repo>.git /srv/avenza
cd /srv/avenza
```

---

## 3. Settings and secrets

```bash
cd /srv/avenza
scripts/ops/make-secrets.sh
```

This writes `.env` (from `.env.production.example`) with every password and
key generated, and creates `secrets/jwt_private.pem` and `jwt_public.pem`. It
refuses to overwrite an existing `.env`.

Then edit `.env` and fill in:

- `APP_HOST`, `API_HOST`, `ACME_EMAIL`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
- `BILLING_CONTACT_EMAIL`: who customers contact to renew. Named in the renewal reminders (sent by the worker every morning at 09:00 India time) and on Settings > My plan.
- Outbound HTTPS from the server, for the IFSC lookup on employee records (`ifsc.razorpay.com`).
- `SENTRY_DSN`
- `BACKUP_REMOTE` (section 7)

**Copy these two values to a password manager now, separately from the
backups:** `HR_DATA_ENCRYPTION_KEY` (Aadhaar, PAN and bank numbers) and
`SELFIE_ENCRYPTION_KEY` (check-in selfies). A backup restored without them has
those fields unreadable, and nobody can recover them. Never change either key
on a running install.

The containers run as user id 1000. If the deploy user is not uid 1000, run
`sudo chown -R 1000:1000 secrets` once.

For phone push, put the Firebase service account at
`secrets/firebase-adminsdk.json` and uncomment `FIREBASE_SERVICE_ACCOUNT_PATH`
in `.env`.

The API and workers check their settings when they start and refuse to run
with a missing or weak key, a non-https `WEB_URL`, or SMTP without `SMTP_FROM`.
The reason is the first thing in `scripts/ops/service-logs.sh api 10m all`.

---

## 4. First start

DNS for both names must already point at the server, or Caddy cannot get
certificates.

```bash
cd /srv/avenza
scripts/ops/deploy.sh main        # or a release tag
```

This builds the images, starts PostgreSQL, Redis and MinIO, creates the
private bucket and the API's storage user, applies all database migrations,
loads the plan catalogue, and starts the API, workers, web app and Caddy.

Create the platform administrator (the person who creates companies and
assigns plans):

```bash
docker compose -f docker-compose.prod.yml run --rm --no-deps \
  -e PLATFORM_ADMIN_PASSWORD='<a long password>' api \
  node_modules/.bin/tsx scripts/create-platform-admin.ts --email=<email> --name="<name>"
```

Then sign in at `https://APP_HOST/platform/login`, create the first company and
its owner, and choose its plan.

Check it:

```bash
scripts/ops/status.sh            # containers, health, /readyz
curl -sI https://APP_HOST/login | grep -i content-security-policy
```

---

### On a server that already runs Caddy

If the server already has a reverse proxy in a Docker container (for example a
Caddy shared by several apps), do not let Avenza's Caddy take ports 80 and 443:

1. In `.env`, set `PROXY_NETWORK` to that proxy's Docker network (for example
   `app_net`). `deploy.sh` then adds `docker-compose.external-proxy.yml`: the
   API and web app also join that network as `avenza-api:4000` and
   `avenza-web:3000`, and the bundled Caddy is not started.
2. Append `infra/caddy/external-proxy.Caddyfile`, with your two host names, to
   that proxy's Caddyfile and reload it (`docker exec caddy caddy reload
   --config /etc/caddy/Caddyfile`). Edit the file in place: an editor that
   replaces it breaks a single-file bind mount.
3. Both DNS names must point straight at the server (with Cloudflare: "DNS
   only"), so the proxy can get the certificates.

### Demo company (optional)

Set `DEMO_COMPANY=1` and `DEMO_PASSWORD` in `.env` to keep a shared demo company that is rebuilt every night. See docs/saas/operator-runbook.md, "Demo company for prospects".

## 5. Releasing a new version

On GitHub: publish a release (tag such as `v1.4.0`), or run the **Deploy
Production** workflow by hand with a tag. It connects over SSH and runs
`scripts/ops/deploy.sh <tag>`, which:

1. checks out the tag,
2. builds the images,
3. takes a database backup if the app is running,
4. applies migrations and refreshes the plan catalogue,
5. restarts the API, workers and web app, and waits for the API to be healthy.

Pushing to `main` deploys nothing.

GitHub settings (environment `production`): `PROD_HOST`, `PROD_USER`
(`deploy`), `PROD_SSH_KEY` (a key only for deploys), `PROD_SSH_FINGERPRINT`
(the server's host key fingerprint), and optionally `SENTRY_AUTH_TOKEN`,
`SENTRY_ORG`, `SENTRY_PROJECT`.

The same command works by hand on the server: `scripts/ops/deploy.sh v1.4.0`.

**Going back:** `scripts/ops/deploy.sh <previous tag>`. Migrations are not
undone, so this works when the release's migrations only added tables or
columns, which is the rule for this project; check the release notes first. If
a release damaged data, restore the backup taken just before it (section 7).

---

## 6. Email (SPF, DKIM, DMARC)

Invites, password resets, and leave, payroll, overtime, comp-off and
reactivation emails all go through SMTP. Without SPF and DKIM most of them land
in spam.

1. Pick the sending address, for example `noreply@neusaat.com`, and set
   `SMTP_FROM=Neusaat Avenza <noreply@neusaat.com>`.
2. In the provider, verify the domain. It gives you DNS records to add:
   - **SPF**: one TXT record on the domain, for example
     `v=spf1 include:<provider's include> ~all`. A domain has only one SPF
     record; merge with any that exists.
   - **DKIM**: one or more TXT or CNAME records the provider names (for example
     `<selector>._domainkey.neusaat.com`).
   - **DMARC**: TXT on `_dmarc.neusaat.com`, starting with
     `v=DMARC1; p=none; rua=mailto:<an address you read>`. Move to
     `p=quarantine` once reports show everything passing.
3. Test: use **Forgot password** on the login page for your own account, and
   check the message headers say `spf=pass` and `dkim=pass`.

---

## 7. Backups

`scripts/ops/backup.sh` makes a backup in `/var/backups/avenza/<time>/`:

- `db.dump`: the whole database (`pg_dump` custom format), checked by listing
  it with `pg_restore`;
- `counts.txt`: companies, users and applied migrations, used by the restore
  check;
- `SHA256SUMS`;

and mirrors the file bucket to `/var/backups/avenza/files`. With
`BACKUP_REMOTE` set it copies both off the server with rclone; files removed
since the last run are kept on the remote under `files-removed/<time>`.
Local copies older than `BACKUP_KEEP_DAYS` (14) are removed.

`.env`, `secrets/` and the encryption keys are **not** in the backups. Keep
them in the password manager.

Set up the off-server copy once:

```bash
sudo -iu deploy rclone config          # create a remote, e.g. "b2"
# in .env:  BACKUP_REMOTE=b2:avenza-backups
```

Give the bucket a lifecycle rule (for example, delete after 90 days) so the
remote does not grow for ever.

Nightly backup and weekly restore drill (as root):

```bash
cp /srv/avenza/infra/systemd/avenza-*.service /srv/avenza/infra/systemd/avenza-*.timer /etc/systemd/system/
# Run them as the deploy user:
sed -i '/^\[Service\]/a User=deploy' /etc/systemd/system/avenza-backup.service /etc/systemd/system/avenza-restore-check.service
systemctl daemon-reload
systemctl enable --now avenza-backup.timer avenza-restore-check.timer
systemctl start avenza-backup.service && journalctl -u avenza-backup -n 20
```

### Restoring

```bash
# The drill: restore the latest dump into a scratch database, compare the
# counts, drop it. Touches nothing live.
scripts/ops/restore.sh check

# Replace the live database (stops the API, workers and web while it runs).
scripts/ops/restore.sh database /var/backups/avenza/<time> --replace-live

# Copy the backed-up files back into the bucket (adds and overwrites only).
scripts/ops/restore.sh files --replace-live
```

On a new server: do sections 2 and 3, put back the old `.env` and `secrets/`
(not new ones: the encryption keys must match), run `scripts/ops/deploy.sh`
once, copy a dump and the files down with
`rclone copy $BACKUP_REMOTE/db/<time> /var/backups/avenza/<time>` and
`rclone copy $BACKUP_REMOTE/files /var/backups/avenza/files`, then run the two
restore commands above.

---

## 8. Watching it

| Check | How |
|---|---|
| Everything at once | `scripts/ops/status.sh` |
| Readiness | `/readyz` on the API: database, Redis and workers. In production it never shows error details. |
| Queues | `scripts/ops/queue-health.sh` |
| Logs | `scripts/ops/service-logs.sh api 1h` (`web`, `worker`, `postgres`, `redis`, `all`; `errors` or `all` as a third word) |
| Slow requests | `scripts/ops/slow-requests.sh` |
| Errors | Sentry (`SENTRY_DSN`). Each deploy sets `APP_RELEASE` to the tag. |
| Backups | `systemctl list-timers 'avenza-*'`, `journalctl -u avenza-backup -u avenza-restore-check` |
| Uptime | Point an external monitor (UptimeRobot, Better Stack) at `https://API_HOST/readyz` and `https://APP_HOST/login`. |

Metrics at `/internal/metrics` are blocked at Caddy.

---

## 9. Security notes

- The app containers have read-only filesystems, a `noexec` `/tmp`, no Linux
  capabilities and `no-new-privileges`. Uploaded files live in MinIO, not on
  the API's disk.
- Browsers may only call the API and the address search
  (`nominatim.openstreetmap.org`); the web app's Content-Security-Policy is
  built from `API_HOST` at image build time.
- Sign-in uses RS256 access tokens (`secrets/jwt_*.pem`) and rotating refresh
  cookies (`Secure`, `SameSite=None`, because the app and API are on different
  names).
- `ALLOW_PUBLIC_SIGNUP=false`: companies are created only from the platform
  console.
- Rate limits per caller: sign-in 5 a minute (company and console), file
  uploads 20 a minute, data export 5 a minute, everything else 100 a minute.
  They are kept in Redis, so they hold across restarts.
- Files served by the API carry a sandboxing Content-Security-Policy, so an
  uploaded SVG or mislabelled file is shown but never run.
- A company's data export (console, *Actions*) holds identity and bank numbers
  in full. Each export is in the platform audit log. Running customers:
  `docs/saas/operator-runbook.md`.
- Keep Ubuntu patched (`unattended-upgrades`) and rebuild images monthly to
  pick up base-image fixes (`scripts/ops/deploy.sh <current tag>`).
