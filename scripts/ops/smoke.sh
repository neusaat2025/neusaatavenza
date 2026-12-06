#!/usr/bin/env bash
# After a deploy (and before inviting the pilot company): checks the live site
# from the outside, the way a browser sees it. Read-only: it signs nobody in
# and changes nothing.
#
#   scripts/ops/smoke.sh                       # hosts from /srv/avenza/.env
#   scripts/ops/smoke.sh app.example.com api.example.com
#
# Exit code 0 when every check passes. Each failure says what to look at.
set -uo pipefail

ROOT_DIR="${APP_ROOT:-/srv/avenza}"
if [[ $# -ge 2 ]]; then
  APP_HOST="$1"; API_HOST="$2"
elif [[ -f "$ROOT_DIR/.env" ]]; then
  APP_HOST="$(grep -E '^APP_HOST=' "$ROOT_DIR/.env" | cut -d= -f2-)"
  API_HOST="$(grep -E '^API_HOST=' "$ROOT_DIR/.env" | cut -d= -f2-)"
fi
: "${APP_HOST:?give APP_HOST and API_HOST, or run on the server}"
: "${API_HOST:?give APP_HOST and API_HOST, or run on the server}"
SCHEME="${SMOKE_SCHEME:-https}"   # http only for a local rehearsal

failures=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n        %s\n' "$1" "$2"; failures=$((failures + 1)); }

# headers <url> [curl args...]: prints the response headers, lower-cased names.
headers() { local url="$1"; shift; curl -s -o /dev/null -D - --max-time 20 "$@" "$url" | tr -d '\r' | sed -E 's/^([^:]+):/\L\1:/'; }
status() { local url="$1"; shift; curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@" "$url"; }
header_value() { grep -i "^$2:" <<<"$1" | head -1 | cut -d: -f2- | sed 's/^ *//'; }

echo "== $SCHEME://$APP_HOST and $SCHEME://$API_HOST =="

# 1. The API is up and its dependencies answer.
body="$(curl -s --max-time 20 "$SCHEME://$API_HOST/readyz")"
if grep -q '"ok":true' <<<"$body"; then pass "API ready (/readyz)"; else fail "API ready (/readyz)" "got: ${body:0:200}. Run scripts/ops/status.sh and service-logs.sh api"; fi

# 2. The sign-in page and the console load.
for path in /login /platform/login; do
  code="$(status "$SCHEME://$APP_HOST$path")"
  [[ "$code" == 200 ]] && pass "web $path" || fail "web $path" "HTTP $code. Check the web container and Caddy"
done

# 3. Security headers on the web app.
h="$(headers "$SCHEME://$APP_HOST/login")"
csp="$(header_value "$h" content-security-policy)"
if [[ "$csp" == *"connect-src"*"$API_HOST"* ]]; then pass "web CSP allows its own API"; else fail "web CSP allows its own API" "connect-src does not name $API_HOST: was the web image built with the right API_HOST?"; fi
if [[ "$csp" == *"connect-src"*" https: "* || "$csp" == *"connect-src"*" * "* ]]; then fail "web CSP is narrow" "connect-src allows any address"; else pass "web CSP is narrow"; fi
if [[ "$SCHEME" == https ]]; then
  [[ -n "$(header_value "$h" strict-transport-security)" ]] && pass "HSTS" || fail "HSTS" "no Strict-Transport-Security header; check infra/caddy/Caddyfile"
  code="$(status "http://$APP_HOST/login")"
  [[ "$code" =~ ^30[18]$ ]] && pass "plain http redirects to https" || fail "plain http redirects to https" "HTTP $code"
  for host in "$APP_HOST" "$API_HOST"; do
    end="$(echo | openssl s_client -servername "$host" -connect "$host:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
    if [[ -z "$end" ]]; then fail "certificate $host" "could not read it"; continue; fi
    days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
    (( days >= 14 )) && pass "certificate $host ($days days left)" || fail "certificate $host" "expires in $days days; Caddy renews automatically, so check its logs"
  done
fi

# 4. Things that must not be reachable from outside.
code="$(status "$SCHEME://$API_HOST/internal/metrics")"
[[ "$code" != 200 ]] && pass "metrics blocked (HTTP $code)" || fail "metrics blocked" "/internal/metrics answers 200 from outside; check the Caddyfile"
code="$(status "$SCHEME://$API_HOST/api/v1/platform/tenants")"
[[ "$code" == 401 ]] && pass "console API needs a console sign-in" || fail "console API needs a console sign-in" "HTTP $code"
code="$(status "$SCHEME://$API_HOST/api/v1/users/me")"
[[ "$code" == 401 ]] && pass "company API needs a sign-in" || fail "company API needs a sign-in" "HTTP $code"
allowed="$(header_value "$(headers "$SCHEME://$API_HOST/api/v1/auth/branding" -X OPTIONS -H 'Origin: https://evil.example' -H 'Access-Control-Request-Method: GET')" access-control-allow-origin)"
[[ -z "$allowed" || "$allowed" == "null" ]] && pass "CORS refuses other sites" || fail "CORS refuses other sites" "Access-Control-Allow-Origin: $allowed; check CORS_ORIGINS"

# 5. Public answers and limits.
body="$(curl -s --max-time 20 "$SCHEME://$API_HOST/api/v1/auth/branding")"
grep -q '"appName"' <<<"$body" && pass "login branding" || fail "login branding" "got: ${body:0:200}"
grep -qi 'medigrand\|mg avenza' <<<"$body" && fail "no old branding" "the login page names the old product" || pass "no old branding"
# One empty sign-in attempt: refused as invalid, and carries the sign-in limit.
limit="$(header_value "$(headers "$SCHEME://$API_HOST/api/v1/auth/login" -X POST -H 'content-type: application/json' --data '{}')" x-ratelimit-limit)"
[[ "$limit" == 5 ]] && pass "sign-in limited to 5 a minute" || fail "sign-in limited to 5 a minute" "x-ratelimit-limit is '${limit:-missing}'"

echo
if (( failures )); then echo "$failures check(s) failed."; exit 1; fi
echo "All checks passed."
