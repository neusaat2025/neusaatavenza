# Production logging and monitoring

This rollout is additive. It does not change database records, Redis business
keys, mobile behavior, API contracts, or user workflows. No Prisma migration is
required.

## Stage 1: structured logs and health

Add these values to the application `.env` before rebuilding. Keep metrics off
during the first observation period.

```dotenv
HTTP_ACCESS_LOG_MODE=completion
SLOW_REQUEST_MS=1000
METRICS_ENABLED=false
METRICS_TOKEN=
WORKER_HEARTBEAT_INTERVAL_MS=30000
QUEUE_SUMMARY_INTERVAL_MS=300000
```

Deploy the API first, check it, then restart the worker. The web service only
needs recreation to receive the Docker log-rotation policy.

```bash
cd /opt/apps/mgsfa
docker compose -f docker-compose.prod.yml build api
docker compose -f docker-compose.prod.yml up -d --no-deps api
curl --fail --silent http://127.0.0.1:4100/readyz | jq .
docker compose -f docker-compose.prod.yml up -d --no-deps worker web
bash scripts/ops/status.sh
```

Expected readiness remains backward compatible: `ok`, `db`, `redis`,
`notificationsWorker` and `fcmSender` are still present. The additive `workers`
object reports each worker's state and heartbeat age. A missing worker heartbeat
is `degraded`; as before, only a database outage makes `/readyz` return 503.

Observe this stage for 24 hours before enabling metrics. Useful commands:

```bash
bash scripts/ops/status.sh
bash scripts/ops/service-logs.sh all 1h warnings
bash scripts/ops/service-logs.sh api 30m errors
bash scripts/ops/slow-requests.sh 6h
bash scripts/ops/queue-health.sh 2h
```

Each completed API request produces one `event=http_request` record containing
only the normalized route, method, status, duration, opaque tenant/user IDs and
bounded client category. Successful health probes are debug-only. Bodies,
query values, tokens, cookies, GPS coordinates and personal fields are not
included. The response header `X-Request-Id` is the support correlation key.

API, web and worker Docker logs rotate at five 20 MB files each. Confirm after
recreation:

```bash
docker inspect -f '{{json .HostConfig.LogConfig}}' mgsales_api
docker inspect -f '{{json .HostConfig.LogConfig}}' mgsales_web
docker inspect -f '{{json .HostConfig.LogConfig}}' mgsales_worker
```

Redis and PostgreSQL are separately managed and are not recreated by this
application Compose file. At their next planned maintenance, add the same block
to the Compose definitions that own them, then recreate only those containers:

```yaml
logging:
  driver: json-file
  options:
    max-size: "20m"
    max-file: "5"
```

Do not change their containers solely to enable rotation during this rollout.
As a host-wide alternative for future containers, configure Docker daemon
`log-opts` during a separate maintenance window; daemon defaults do not alter
already-created containers.

## Stage 2: optional metrics for the existing remote monitor

The repository does not run another Prometheus, Grafana, Alertmanager, Redis
Exporter or PostgreSQL Exporter. Continue using the existing remote monitoring
server and the existing `monitoring-node-exporter` container.

Generate one strong, independent bearer token and store it only in the
application `.env` and the remote Prometheus secret store. It is not a login
token, Redis password or application API key.

```bash
cd /opt/apps/mgsfa
openssl rand -hex 32
```

Add the generated value to `.env`, enable metrics, protect the file, and
recreate only the application API and worker:

```dotenv
METRICS_ENABLED=true
METRICS_TOKEN=PASTE_THE_GENERATED_VALUE
```

```bash
chmod 600 .env
docker compose -f docker-compose.prod.yml up -d --no-deps --force-recreate api worker
```

Test the API endpoint locally without placing the actual token in shell history:

```bash
read -rsp 'Metrics token: ' METRICS_TOKEN_INPUT; echo
curl --fail --silent \
  -H "Authorization: Bearer ${METRICS_TOKEN_INPUT}" \
  http://127.0.0.1:4100/internal/metrics | head
unset METRICS_TOKEN_INPUT
```

The API host port is deliberately bound to `127.0.0.1:4100`, and the worker
metrics port `9091` is exposed only inside the application Docker network. A
remote Prometheus therefore needs a deliberately configured private route,
such as Tailscale or an authenticated HTTPS reverse proxy restricted to the
monitoring server. Do not publish either metrics endpoint directly to the
internet.

Once that private route exists, configure the existing remote Prometheus with
the same token stored in a root-readable file:

```yaml
scrape_configs:
  - job_name: mgsales-api
    metrics_path: /internal/metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/mgsales-metrics-token
    static_configs:
      - targets: [PRIVATE_API_METRICS_ADDRESS]

  - job_name: mgsales-worker
    metrics_path: /internal/metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/mgsales-metrics-token
    static_configs:
      - targets: [PRIVATE_WORKER_METRICS_ADDRESS]
```

Prometheus metrics and application logs are separate. Structured application
logs remain in the rotated Docker logs and are inspected with the operations
scripts in this repository. Sentry continues to handle application exceptions
and traces. Centralized Grafana log search would require a separately approved
Loki/Alloy deployment and is not part of this rollout.

## Validation and rollback

Before production, run API typecheck/tests/build and validate the Compose
files. Smoke-test login, Dashboard, Daily Plan, visits, DCR, orders, samples,
Live Tracking, notifications, reports and one queued job. Compare p95 latency
with the previous 24-hour baseline; continue only if the increase is under 5%.

Metrics are disabled unless both `METRICS_ENABLED=true` and a non-empty token
are configured. Invalid/missing tokens receive 401; disabled metrics receive
404. Prometheus labels never include tenant IDs, user IDs, request IDs or raw
URLs.

Rollback requires no data reversal:

1. Set `HTTP_ACCESS_LOG_MODE=off` and `METRICS_ENABLED=false`.
2. Recreate API and worker, or restore the previous application image.

Worker heartbeat keys have a 90-second TTL and expire automatically. No
monitoring database, volume or application business data requires reversal.
