#!/usr/bin/env bash
# Dry run of deploy/install-devconsole.sh: every mode against fake docker / git / curl / getent, with every file written
# under a temp folder. Checks what the installer would do to this machine without doing any of it: the checks that
# stop it, the database made once (password on stdin, never an argument), the env file (0600, kept across runs), the
# container's arguments (Traefik labels, the wall in front, read-only, no published port, no volume, no secret in
# argv), the data network join, the cron line, the deploy-log record, the --if-changed cron run, and that nothing of
# the old console is stopped, removed, rebuilt or written. Nothing on this machine changes; no container is started.
#   bash deploy/dryrun/devconsole.sh
set -euo pipefail
DIR="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d /tmp/axf-devconsole-dryrun.XXXXXX)"; trap 'rm -rf "$T"' EXIT
N=0; ok() { N=$((N + 1)); echo "  ✓ $*"; }
fail() { echo "  ✗ $*" >&2; [ ! -f "$T/out.log" ] || sed 's/^/      /' "$T/out.log" >&2; exit 1; }

# A stand-in checkout: the real installer and deploy helpers, placeholders for the shell (the checks only look for files).
mkdir -p "$T/axf/deploy" "$T/axf/framework/deploy" "$T/axf/framework/core" "$T/axf/apps/devconsole/server" "$T/axf/.axf-console" \
  "$T/stubs" "$T/state" "$T/cron" "$T/fake"
cp "$DIR/deploy/install-devconsole.sh" "$DIR/deploy/devconsole-land.mjs" "$DIR/deploy/build-studio-copy.mjs" "$DIR/deploy/devconsole-phone.mjs" "$DIR/deploy/devconsole-switch.mjs" "$DIR/deploy/devconsole-prove.mjs" "$DIR/deploy/devconsole-own.mjs" "$T/axf/deploy/"
cp "$DIR/framework/deploy/axf-deploy.sh" "$T/axf/framework/deploy/"
cp "$DIR/framework/core/amberx-db-schema.sql" "$T/axf/framework/core/"
touch "$T/axf/apps/devconsole/Dockerfile" "$T/axf/apps/devconsole/server/main.ts" "$T/axf/framework/core/amberx-shell.ts"
mkdir -p "$T/axf/apps/devconsole/plugins/pipeline" && touch "$T/axf/apps/devconsole/plugins/pipeline/drive.py"   # the pipeline's driver (its cron line only looks for the file)
HUB_SECRET='hubhubhubhubhubhubhubhubhubhubhubhubhubhub'
printf '%s\n' "$HUB_SECRET" > "$T/axf/.axf-console/wall-secret"

# ---- the fakes. docker keeps the one container's state in $FAKE (running, labels); psql's stdin is kept in $FAKE/sql.
cat > "$T/stubs/docker" <<'STUB'
#!/usr/bin/env bash
{ echo "=== docker"; for a in "$@"; do printf '  [%s]\n' "$a"; done; } >> "$CALLS"
case "$1" in
  ps) [ "${FAKE_COOLIFY:-1}" = 1 ] && echo coolify-proxy; exit 0 ;;
  network) case "$2" in inspect) [ "${FAKE_DATA_NET:-1}" = 1 ] || exit 1 ;; esac; exit 0 ;;
  build) echo "sha256:fake"; exit 0 ;;
  create) : > "$FAKE/labels"; prev=""
    for a in "$@"; do [ "$prev" = "-l" ] && echo "$a" >> "$FAKE/labels"; prev="$a"; done
    echo created > "$FAKE/state"; exit 0 ;;
  start) echo running > "$FAKE/state"; exit 0 ;;
  stop|rm) rm -f "$FAKE/state" "$FAKE/labels"; exit 0 ;;
  exec)
    case "$*" in
      # the walls of the database (amberx-db-schema.sql, with the login named) are kept apart from the SQL that makes
      # the role and the database; the question "are the walls up" answers $FAKE_WALLS
      # the hand-over to the owner account (deploy/devconsole-own.mjs names each question it asks): whose the database
      # is answers $FAKE_OWNED, and nothing waits under the console's id
      *psql*amberx_own=owned*) cat > /dev/null; echo "${FAKE_OWNED:-}"; exit 0 ;;
      *psql*amberx_own=ready*) cat > /dev/null; echo "${FAKE_WALLS:-}"; exit 0 ;;
      *psql*amberx_own=accounts*) cat > /dev/null; exit 0 ;;
      *psql*amberx_own=waiting*|*psql*amberx_own=print*) cat > /dev/null; echo '{"rows":0,"sum":"","tables":{}}'; exit 0 ;;
      *psql*amberx_own=*) cat >> "$FAKE/own"; exit 0 ;;
      *psql*login=*) echo "=== $*" >> "$FAKE/walls"; cat >> "$FAKE/walls"; exit "${FAKE_WALLS_EXIT:-0}" ;;
      *psql*-At*) cat > /dev/null; echo "${FAKE_WALLS:-}"; exit 0 ;;
      *psql*) cat >> "$FAKE/sql"; exit 0 ;;
      *createHmac*) echo "${FAKE_PROBE:-200 401 403 page}"; exit 0 ;;
      *api/health*) exit "${FAKE_HEALTH:-0}" ;;
    esac; exit 0 ;;
  inspect)
    case "$*" in
      *coolify-proxy*'{{$k}} {{end}}'*) echo "coolify bridge " ;;
      *coolify-proxy*) printf 'coolify\nbridge\n' ;;
      *State.Running*axf-data-db*) [ "${FAKE_DB:-1}" = 1 ] && echo true || exit 1 ;;
      *State.Running*) [ -f "$FAKE/state" ] || exit 1; [ "$(cat "$FAKE/state")" = running ] && echo true || echo false ;;
      *axf.devconsole.key*) [ -f "$FAKE/labels" ] || exit 1; sed -n 's/^axf\.devconsole\.key=//p' "$FAKE/labels" ;;
      *axf.sha*) [ -f "$FAKE/labels" ] || exit 1; sed -n 's/^axf\.sha=//p' "$FAKE/labels" ;;
    esac; exit 0 ;;
  *) exit 0 ;;
esac
STUB
cat > "$T/stubs/git" <<'STUB'
#!/usr/bin/env bash
case "$*" in *"HEAD:framework/core"*) echo "${FAKE_TREE:-1111111111111111111111111111111111111111}" ;; *HEAD:*) echo 3333333333333333333333333333333333333333 ;; *rev-parse*) echo 0123456789abcdef0123456789abcdef01234567 ;; esac
STUB
cat > "$T/stubs/curl" <<'STUB'
#!/usr/bin/env bash
echo "=== curl $*" >> "$CALLS"
case "$*" in *ifconfig.me*) echo 203.0.113.7 ;; *http_code*) printf 401 ;; *) exit 7 ;; esac
STUB
printf '#!/usr/bin/env bash\n[ "${FAKE_DNS:-1}" = 1 ] || exit 2\necho "203.0.113.7 STREAM $2"\n' > "$T/stubs/getent"
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/stubs/sleep"
chmod +x "$T/stubs/"*

inst() {  # inst [ENV=VALUE …] -- [installer args…]: output in $T/out.log, docker/curl calls in $T/calls.log
  local -a envs=(); while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done; [ "$#" -eq 0 ] || shift
  : > "$T/calls.log"
  env -u AXF_WALL -u AXF_WALL_USERS -u AXF_WALL_SECRET -u AXF_WALL_HUB -u DOMAIN -u NAME -u AXF_DEPLOY_WHO -u AXF_DATA_DB -u AXF_DATA_NET -u AXF_DATA_PG_ADMIN \
    PATH="$T/stubs:$PATH" CALLS="$T/calls.log" FAKE="$T/fake" DEVCONSOLE_DRY=1 AXF_DIR="$T/axf" \
    DEVCONSOLE_STATE_DIR="$T/state/devconsole" DEVCONSOLE_CRON_DIR="$T/cron" DEVCONSOLE_LOG="$T/update.log" DEVCONSOLE_LAND_LOG="$T/land.log" DEVCONSOLE_PIPELINE_LOG="$T/pipeline.log" DEVCONSOLE_PHONE_LOG="$T/phone.log" DEVCONSOLE_HEALTH_WAIT=2 \
    DEVCONSOLE_OWN_BACKUPS="$T/backups" \
    AXF_DEPLOY_LOG="$T/deploys.jsonl" "${envs[@]}" \
    bash "$T/axf/deploy/install-devconsole.sh" "$@" > "$T/out.log" 2>&1
}
called() { grep -qF -- "$1" "$T/calls.log"; }
E="$T/state/devconsole/env"

# 1. The checks stop it before anything changes.
if inst FAKE_COOLIFY=0 --; then fail "installed without Coolify's proxy"; fi
grep -q "coolify-proxy) is not running" "$T/out.log" || fail "no proxy: not said"
if inst FAKE_DATA_NET=0 --; then fail "installed without the axf-data network"; fi
if inst FAKE_DB=0 --; then fail "installed without Postgres"; fi
grep -q "Postgres (axf-data-db) is not running" "$T/out.log" || fail "no Postgres: not said"
mv "$T/axf/.axf-console/wall-secret" "$T/wall-secret.away"
if inst --; then fail "installed with the wall on and no wall secret"; fi
grep -q "No wall secret" "$T/out.log" || fail "no wall secret: not said"
if inst AXF_WALL_SECRET=tooshort --; then fail "installed with a wall secret under 32 characters"; fi
mv "$T/wall-secret.away" "$T/axf/.axf-console/wall-secret"
called "[build]" && fail "a failed check still built the image"
[ ! -e "$E" ] && [ ! -e "$T/fake/sql" ] || fail "a failed check wrote the env file or made the database"
ok "stops with nothing changed: no proxy, no data network, no Postgres, no wall secret"

inst -- --check || fail "--check failed with everything in place"
called "[build]" && fail "--check built the image"
[ ! -e "$E" ] && [ ! -e "$T/cron/devconsole" ] && [ ! -e "$T/cron/devconsole-land" ] && [ ! -e "$T/cron/devconsole-pipeline" ] && [ ! -e "$T/cron/devconsole-phone" ] && [ ! -e "$T/state/devconsole/axhub.env" ] && [ ! -e "$T/fake/sql" ] || fail "--check wrote files"
ok "--check reads only"
inst FAKE_DNS=0 -- --check || fail "--check failed because the DNS record is not there yet"
grep -q "points to 'nothing'" "$T/out.log" || fail "no DNS record: not said"
ok "no DNS record yet: said, not an error (the container can be up before the record)"

# 2. The install.
inst -- || fail "install exited non-zero"
[ "$(stat -c %a "$E")" = 600 ] && [ "$(stat -c %a "$T/state/devconsole")" = 700 ] || fail "env file / state dir modes"
grep -Eq '^AMBERX_DATABASE_URL=postgresql://amberx:[0-9a-f]{48}@axf-data-db:5432/amberx$' "$E" || fail "database address not in the env file"
PW="$(sed -n 's/^AMBERX_DATABASE_URL=postgresql:\/\/amberx:\([0-9a-f]*\)@.*/\1/p' "$E")"
grep -qxF "AMBERX_WALL_SECRET=$HUB_SECRET" "$E" || fail "the hub's wall secret not in the env file"
grep -qx 'AMBERX_TRUST_WALL=1' "$E" && grep -qx 'PORT=7310' "$E" && grep -qx 'AMBERX_SHA=0123456789abcdef0123456789abcdef01234567' "$E" || fail "trust / port / sha lines"
ok "env file: database address, the hub's wall secret, wall trusted, mode 600"
grep -q "CREATE ROLE amberx LOGIN" "$T/fake/sql" && grep -qF "ALTER ROLE amberx WITH LOGIN PASSWORD '$PW'" "$T/fake/sql" \
  && grep -q "CREATE DATABASE amberx OWNER amberx" "$T/fake/sql" && grep -q "REVOKE ALL ON DATABASE amberx FROM PUBLIC" "$T/fake/sql" || fail "database SQL"
grep -qi "drop \|axfdata" "$T/fake/sql" && fail "the database SQL drops something or names the console's database"
ok "database: its own role and database, made by SQL on stdin; nothing dropped, the console's database not named"
grep -q -- "-U axf -d amberx -v login=amberx\$" "$T/fake/walls" && grep -q "CREATE OR REPLACE FUNCTION amberx_admin.install" "$T/fake/walls" \
  && grep -q "REVOKE ALL ON SCHEMA public FROM PUBLIC" "$T/fake/walls" || fail "the walls of the database were not set up as the Postgres admin with the login named"
grep -qi "axfdata" "$T/fake/walls" && fail "the walls SQL names the console's database"
[ "$(grep -n "amberx_admin.install" "$T/calls.log" | head -n1 | cut -d: -f1)" = "" ] || fail "the walls SQL is on a command line"
ok "database walls: amberx-db-schema.sql on stdin as the Postgres admin, in the shell's own database, login named"
for a in "[create]" "[--env-file]" "[$E]" "[--network]" "[coolify]" "[--restart]" "[unless-stopped]" "[--read-only]" "[--cap-drop]" "[ALL]" "[no-new-privileges]" \
  "[traefik.enable=true]" "[traefik.http.routers.devconsole.rule=Host(\`devconsole.amberxai.com\`)]" \
  "[traefik.http.routers.devconsole.tls.certresolver=letsencrypt]" "[traefik.http.services.devconsole.loadbalancer.server.port=7310]" \
  "[traefik.http.routers.devconsole-http.middlewares=devconsole-https]" \
  "[traefik.http.middlewares.devconsole-wall.forwardauth.address=https://axhub.amberxai.com/auth/verify?user_paths=/]" \
  "[traefik.http.middlewares.devconsole-strip.headers.customrequestheaders.X-Auth-Uid=]" \
  "[traefik.http.routers.devconsole.middlewares=devconsole-strip,devconsole-wall]" "[traefik.http.middlewares.devconsole-strip.headers.customrequestheaders.X-Auth-Sig=]" \
  "[axf.sha=0123456789abcdef0123456789abcdef01234567]"; do
  called "$a" || fail "docker create: missing $a"
done
awk '/^=== docker/{n=0} /^  \[/{n++; if (n==1) c=($0=="  [create]")} c' "$T/calls.log" > "$T/create.log"
grep -qx '  \[-p\]\|  \[--publish\]\|  \[-v\]\|  \[--volume\]\|  \[--mount\]\|  \[--tmpfs\]\|  \[-e\]\|  \[--env\]' "$T/create.log" && fail "docker create publishes a port, mounts something or passes -e"
# Who the wall passes on (amberx-accounts@1): every signed-in hub account, on every path and by one address only, so
# the host is the one place that decides; the headers it trusts are all stripped from what a client sends, the hub's
# user id included.
[ "$(grep -c 'forwardauth.address=' "$T/create.log")" = 1 ] || fail "the wall has more than one address (or none)"
grep -q 'authResponseHeaders=X-Auth-User,X-Auth-Role,X-Auth-Perms,X-Auth-Via,X-Auth-Sig,X-Auth-Uid\]' "$T/create.log" || fail "the wall does not pass on exactly the hub's signed headers"
for h in X-Auth-User X-Auth-Role X-Auth-Perms X-Auth-Via X-Auth-Sig X-Auth-Uid; do
  grep -q "devconsole-strip.headers.customrequestheaders.$h=\]" "$T/create.log" || fail "a client could send its own $h"
done
ok "container: Coolify network, https router + redirect, port 7310, the wall on every path (every signed-in hub account reaches the host, which decides), read-only, no port, no volume"
for s in "$PW" "$HUB_SECRET"; do
  grep -qF -- "$s" "$T/calls.log" "$T/out.log" && fail "a secret value is in a docker argument or the output"
done
ok "no secret in any docker argument or in the output"
order="$(grep -n '^\s*\[\(build\|stop\|create\|connect\|start\)\]$' "$T/calls.log" | sed 's/.*\[\(.*\)\]/\1/' | tr '\n' ' ')"
[ "$order" = "build stop create connect start " ] || fail "order of docker calls: $order"
called "[axf-data]" || fail "not joined to the axf-data network"
ok "order: build, stop the old one, create, join axf-data, start"
# The old console: its container is never an argument of stop / rm / create / build / start / exec, nothing is written into its folder.
awk '/^=== docker/{cmd=""} /^  \[/{ if (cmd=="") cmd=$0; else if ($0 ~ /^  \[axf-console(:latest)?\]$/) bad=1 } END{exit bad?0:1}' "$T/calls.log" && fail "a docker command names the old console's container"
[ "$(ls -A "$T/axf/.axf-console")" = wall-secret ] && [ "$(cat "$T/axf/.axf-console/wall-secret")" = "$HUB_SECRET" ] || fail "the old console's folder was written to"
grep -v devconsole "$T/calls.log" | grep -q "console\.amberxai\.com" && fail "the old console's host name is used"
ok "the old console: no docker command names it, its wall secret is only read, its folder is unchanged"
grep -qxF "*/5 * * * * root bash $T/axf/deploy/install-devconsole.sh --if-changed >> $T/update.log 2>&1" "$T/cron/devconsole" || fail "cron line"
[ "$(stat -c %a "$T/cron/devconsole")" = 644 ] || fail "cron mode"
ok "cron: --if-changed every 5 minutes"
grep -qxE "\*/5 \* \* \* \* root flock -n /run/devconsole-land\.lock [^ ]*node $T/axf/deploy/devconsole-land\.mjs --tick >> $T/land\.log 2>&1" "$T/cron/devconsole-land" || fail "landing tick cron line: $(cat "$T/cron/devconsole-land" 2>/dev/null)"
[ "$(stat -c %a "$T/cron/devconsole-land")" = 644 ] || fail "landing tick cron mode"
ok "cron: the landing tick every 5 minutes (it opens pull requests; it never merges)"
PD="$T/axf/apps/devconsole/plugins/pipeline/drive.py"
grep -qxF "1-59/2 * * * * root if [ -f $PD ]; then flock -w 45 /run/axf-pipeline-v1.lock true; AXF_DEVCONSOLE_CONTAINER=devconsole AXF_DEVCONSOLE_DOMAIN=devconsole.amberxai.com timeout 900 python3 $PD pass >> $T/pipeline.log 2>&1; else rm -f $T/cron/devconsole-pipeline; fi" "$T/cron/devconsole-pipeline" \
  || fail "pipeline driver cron line: $(cat "$T/cron/devconsole-pipeline" 2>/dev/null)"
grep -qxF "HOME=/root" "$T/cron/devconsole-pipeline" && grep -q "^PATH=/root/.local/bin:" "$T/cron/devconsole-pipeline" && [ "$(stat -c %a "$T/cron/devconsole-pipeline")" = 644 ] || fail "pipeline driver cron: HOME, PATH or mode"
sed 's/devconsole//g' "$T/cron/devconsole-pipeline" | grep -q "axf-console\|console\.amberxai\.com\|console-web" && fail "the pipeline's cron line names the old console"
ok "cron: the pipeline's driver every 2 minutes, on the host, asking this console's own container; nothing of the old console in it"
# The two pipelines share one lock and the old one's line starts on the even minutes (*/2) without waiting: this one
# starts on the odd minutes, and waits for a pass that is still going instead of giving up at once.
PL="$(sed -n 's/^1-59\/2 \* \* \* \* root //p' "$T/cron/devconsole-pipeline")"
[ -n "$PL" ] && ! grep -q '^\*/2 ' "$T/cron/devconsole-pipeline" || fail "the pipeline's cron line is not on the odd minutes: $(cat "$T/cron/devconsole-pipeline")"
PLT="$(printf '%s' "$PL" | sed "s#/run/axf-pipeline-v1.lock#$T/pass.lock#")"
( flock -n 8 || exit 1; touch "$T/pass.held"; sleep 2; rm -f "$T/pass.held" ) 8> "$T/pass.lock" &
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -e "$T/pass.held" ] && break; sleep 0.2; done
[ -e "$T/pass.held" ] || fail "the stand-in pass never took the lock"
( cd "$T" && sh -c "[ ! -e $T/pass.held ] || echo waited-from-held > $T/pass.seen; $PLT; [ -e $T/pass.held ] && echo still-held >> $T/pass.seen || echo free >> $T/pass.seen" )
wait
[ "$(tr '\n' ' ' < "$T/pass.seen")" = "waited-from-held free " ] || fail "the pipeline's pass did not wait for the lock: $(cat "$T/pass.seen" 2>/dev/null)"
rm -f "$T/pass.lock" "$T/pass.seen"
ok "the pipeline's pass runs on the odd minutes (the old pipeline's are the even ones) and waits for a pass that holds the lock"
# the line removes its own file once the plugin is gone, and a re-install without the plugin leaves no line
mv "$PD" "$PD.away"
( cd "$T" && sh -c "$(sed -n 's/^1-59\/2 \* \* \* \* root //p' "$T/cron/devconsole-pipeline")" ) || true
[ ! -e "$T/cron/devconsole-pipeline" ] || fail "the pipeline's cron line did not remove itself once the plugin was gone"
mv "$PD.away" "$PD"
ok "the pipeline's cron line removes its own file once the plugin folder is gone"

# The carrier of the phone notices: every minute, on the host, one at a time; it removes itself once it is gone.
PC="$T/axf/deploy/devconsole-phone.mjs"
grep -qxE "\* \* \* \* \* root if \[ -f $PC \]; then AXF_DEVCONSOLE_CONTAINER=devconsole AXF_DEVCONSOLE_DOMAIN=devconsole\.amberxai\.com flock -n /run/devconsole-phone\.lock timeout 120 [^ ]*node $PC loop >> $T/phone\.log 2>&1; else rm -f $T/cron/devconsole-phone; fi" "$T/cron/devconsole-phone" \
  || fail "phone carrier cron line: $(cat "$T/cron/devconsole-phone" 2>/dev/null)"
[ "$(stat -c %a "$T/cron/devconsole-phone")" = 644 ] || fail "phone carrier cron mode"
sed 's/devconsole//g' "$T/cron/devconsole-phone" | grep -q "axf-console\|console\.amberxai\.com\|console-web" && fail "the phone carrier's cron line names the old console"
ok "cron: the phone carrier every minute, on the host, asking this console's own container; nothing of the old console in it"

# axHub's token for the MCP door: made once, in the container's env file and in the file axHub reads, root only.
HT="$(sed -n 's/^AMBERX_MCP_TOKEN=//p' "$E")"
[ "${#HT}" -ge 32 ] || fail "no axHub token for the MCP door in the env file"
[ "$(sed -n 's/^AMBERX_MCP_TOKEN=//p' "$T/state/devconsole/axhub.env")" = "$HT" ] && [ "$(stat -c %a "$T/state/devconsole/axhub.env")" = 600 ] || fail "axHub's copy of the token is missing, different or readable by others"
grep -rq "$HT" "$T/cron" "$T/update.log" 2>/dev/null && fail "the hub token leaked into a cron file or the log"
ok "axHub's token for the MCP door: made once, in the env file and in axhub.env (0600), nowhere else"
[ "$(wc -l < "$T/deploys.jsonl")" = 1 ] || fail "deploy log: not one record"
grep -q '"target":"devconsole","sha":"0123456789abcdef0123456789abcdef01234567".*"who":"install".*"state":"done"' "$T/deploys.jsonl" || fail "deploy-log record"
ok "deploy-log@1: one record, target devconsole, done"

# 3. Idempotent: the same run again keeps the database and writes the same env file.
cp "$E" "$T/env.before"; cp "$T/fake/sql" "$T/sql.before"
inst -- || fail "re-run exited non-zero"
cmp -s "$E" "$T/env.before" || fail "re-run changed the env file"
cmp -s "$T/fake/sql" "$T/sql.before" || fail "re-run sent SQL again (the password would change under the running container)"
[ "$(grep -c '^=== ' "$T/fake/walls")" = 2 ] || fail "a re-run did not set up the walls again (it is safe to run again and brings a new version in)"
ok "re-run: same env file, the role and the database not touched again, the walls checked again"
# a set-up Postgres refuses (a move that does not match): nothing is replaced
before="$(cat "$T/fake/state")"; : > "$T/calls.log"
if inst FAKE_WALLS_EXIT=3 --; then fail "the installer went on after the walls could not be set up"; fi
grep -q "Nothing in it was changed and the running container was left as it is" "$T/out.log" || fail "a refused set-up is not said"
[ "$(cat "$T/fake/state")" = "$before" ] && ! called "[create]" && ! called "[stop]" && ! called "[rm]" || fail "a refused set-up touched the running container"
ok "walls refused by Postgres: said, and the running container left as it is"
# a checkout that predates the walls (an older branch in the sandbox, a roll back): the shared tables are put back
mv "$T/axf/framework/core/amberx-db-schema.sql" "$T/schema.away"; : > "$T/fake/sql"
inst FAKE_WALLS=2 -- || fail "an install of a checkout without the walls exited non-zero"
grep -q "SELECT amberx_admin.unwall();" "$T/fake/sql" && grep -q "predates the database walls" "$T/out.log" || fail "an older checkout did not get the shared tables back"
: > "$T/fake/sql"; inst -- || fail "an older checkout on a database without walls exited non-zero"
[ ! -s "$T/fake/sql" ] || fail "an older checkout on a database without walls sent SQL"
mv "$T/schema.away" "$T/axf/framework/core/amberx-db-schema.sql"; inst -- || fail "back on this checkout the install exited non-zero"
ok "a checkout that predates the walls: the shared tables are put back once, and the walls return with this one"
# a checkout whose walls predate the wall between users (version 3 of the set-up) on a database that has it: the
# version before is put back first, and only then
cp "$T/axf/framework/core/amberx-db-schema.sql" "$T/schema.v4"
grep -q "VALUES ('version', to_jsonb(5))" "$T/schema.v4" || fail "the set-up does not say it is version 5 (the installer reads the version from it)"
sed -i "s/VALUES ('version', to_jsonb(5))/VALUES ('version', to_jsonb(3))/" "$T/axf/framework/core/amberx-db-schema.sql"; : > "$T/fake/sql"
inst FAKE_WALLS=4 -- || fail "an install of a checkout from before the wall between users exited non-zero"
grep -q "SELECT amberx_admin.unuser();" "$T/fake/sql" && grep -q "predates the wall between users" "$T/out.log" || fail "a checkout from before the wall between users did not get the version before back"
: > "$T/fake/sql"; inst FAKE_WALLS=3 -- || fail "that checkout on a database of its own version exited non-zero"
[ ! -s "$T/fake/sql" ] || fail "a database that has no wall between users was asked to take it down"
cp "$T/schema.v4" "$T/axf/framework/core/amberx-db-schema.sql"; : > "$T/fake/sql"; inst FAKE_WALLS=4 -- || fail "back on this checkout the install exited non-zero"
[ ! -s "$T/fake/sql" ] || fail "this checkout took the wall between users down"
grep -q "every user's rows walled off inside them" "$T/out.log" || fail "the install does not say the users are walled off"
ok "a checkout from before the wall between users: the version before is put back once, and every user is walled off again with this one"
# everything the console has belongs to the owner's own account (version 5; deploy/devconsole-own.mjs). A new
# database has nothing to hand over. One that has rows is backed up and the hand-over is tried on a copy first; here
# the copy's Postgres cannot start (docker is a stand-in), so it is said, nothing is handed over, and the install goes on
: > "$T/update.log"; inst -- || fail "an install on a new database exited non-zero"
! grep -q "owner account" "$T/out.log" "$T/update.log" || fail "the hand-over was tried on a database that is new"
: > "$T/update.log"; rm -f "$T/fake/own"; inst FAKE_WALLS=4 -- || fail "an install whose rehearsal could not run exited non-zero"
grep -q "The hand-over to the owner account was not started" "$T/out.log" && grep -q "Rehearsal FAILED. The real database was not touched" "$T/update.log" || fail "a rehearsal that did not pass is not said"
called "[pg_dump]" && called "[create]" && called "[start]" && ! grep -q "amberx_admin.own(" "$T/fake/own" 2>/dev/null || fail "a rehearsal that did not pass: no backup was taken, the console was not started, or the hand-over was sent anyway"
awk '/\[pg_dump\]/ && !d { d = NR } /login=amberx/ && !w { w = NR } /\[stop\]/ && !s { s = NR } END { exit !(d && w && s && d < w && w < s) }' "$T/calls.log" || fail "the backup and the rehearsal do not come before the set-up, or the set-up not before the console is stopped"
# handed over already: the installer says whose it is, and nothing is backed up, tried, stopped twice or changed
OWNED='{"account":"0f1e2d3c-0000-4000-8000-00000000000a","at":"2026-12-26T16:00:00Z","rows":2135}'
: > "$T/update.log"; : > "$T/fake/sql"; rm -f "$T/fake/own"
inst FAKE_WALLS=5 FAKE_OWNED="$OWNED" -- || fail "an install on a database that was handed over exited non-zero"
grep -q "Everything on this console belongs to the owner account" "$T/out.log" && grep -q "Nothing to prepare" "$T/update.log" && grep -q "Nothing was changed" "$T/update.log" \
  || fail "an install on a database that was handed over does not say whose it is"
[ ! -s "$T/fake/sql" ] && [ ! -e "$T/fake/own" ] && ! called "[pg_dump]" && ! called "[run]" || fail "a database that was handed over was backed up, tried or changed again"
# switched off: the tool is not run at all
: > "$T/update.log"; inst FAKE_WALLS=5 FAKE_OWNED="$OWNED" DEVCONSOLE_OWN=off -- || fail "an install with the hand-over switched off exited non-zero"
! grep -q "owner account" "$T/out.log" "$T/update.log" || fail "DEVCONSOLE_OWN=off still ran the hand-over"
# a checkout that predates the owner account, on a database that was handed over: the console is stopped first, the
# rows get the console's id back, and only then is that checkout's set-up run
sed -i "s/VALUES ('version', to_jsonb(5))/VALUES ('version', to_jsonb(4))/" "$T/axf/framework/core/amberx-db-schema.sql"; : > "$T/fake/sql"; : > "$T/update.log"
inst FAKE_WALLS=5 FAKE_OWNED="$OWNED" -- || fail "an install of a checkout from before the owner account exited non-zero"
grep -q "SELECT amberx_admin.disown();" "$T/fake/sql" && grep -q "predates the owner account" "$T/out.log" || fail "a checkout from before the owner account did not get the console's id back on the rows"
! grep -q "SELECT amberx_admin.unuser();" "$T/fake/sql" || fail "a checkout that has the wall between users had it taken down"
awk '/\[stop\]/ && !s { s = NR } /amberx_own=owned/ && !o { o = NR } END { exit !(s && o && o < s) }' "$T/calls.log" || fail "the console was not stopped for the way back (or before it was asked whose the database is)"
! grep -q "owner account (" "$T/out.log" || fail "an older checkout handed the database over again"
: > "$T/fake/sql"; inst FAKE_WALLS=4 -- || fail "that checkout on a database of its own version exited non-zero"
[ ! -s "$T/fake/sql" ] || fail "a database that was never handed over was asked for the way back"
cp "$T/schema.v4" "$T/axf/framework/core/amberx-db-schema.sql"; : > "$T/fake/sql"; inst FAKE_WALLS=5 FAKE_OWNED="$OWNED" -- || fail "back on this checkout the install exited non-zero"
[ ! -s "$T/fake/sql" ] || fail "this checkout took the owner account's rows back"
ok "the owner account: said when the database was handed over, nothing done twice, off when switched off, and an older checkout gets the console's id back with the console stopped"
inst -- --check || fail "--check on the running container failed"
grep -q "gives a signed-in user only the not-ready page" "$T/out.log" || fail "--check does not prove who gets in"
if inst FAKE_PROBE="200 200 200 200" -- --check; then fail "--check passed a container that lets everybody in"; fi
# the new rule: a signed-in user reaches the host and must get nothing but the "not ready" page
if inst FAKE_PROBE="200 401 200 page" -- --check; then fail "--check passed a container that hands a signed-in user the shell"; fi
if inst FAKE_PROBE="200 401 open page" -- --check; then fail "--check passed a container that runs a signed-in user's command"; fi
if inst FAKE_PROBE="200 401 403 open" -- --check; then fail "--check passed a container whose page for a user is not the not-ready page"; fi
if inst FAKE_PROBE="200 401 403 200" -- --check; then fail "--check passed a container that serves a user a page of its own"; fi
if inst FAKE_PROBE="200 401 403 403" -- --check; then fail "--check passed a container with no not-ready page while users are let through"; fi
if inst FAKE_PROBE="200 401 403" -- --check; then fail "--check passed without asking what a user's page is"; fi
if inst FAKE_PROBE="403 401 403 page" -- --check; then fail "--check passed a container that keeps the owner out"; fi
ok "--check: proves a signed admin gets in, nobody signed out does, and a signed-in user gets only the not-ready page; fails on anything else"
# AXF_WALL_USERS=off (the sandbox): hub admins only at the wall, as before
inst AXF_WALL_USERS=off -- || fail "AXF_WALL_USERS=off exited non-zero"
grep -q 'user_paths' "$T/calls.log" && fail "AXF_WALL_USERS=off still lets signed-in users through the wall"
called "[traefik.http.middlewares.devconsole-wall.forwardauth.address=https://axhub.amberxai.com/auth/verify]" || fail "AXF_WALL_USERS=off: the wall is not admins only"
inst AXF_WALL_USERS=off FAKE_PROBE="200 401 403 403" -- --check || fail "AXF_WALL_USERS=off refused a checkout that predates the not-ready page"
if inst AXF_WALL_USERS=off FAKE_PROBE="200 401 200 page" -- --check; then fail "AXF_WALL_USERS=off passed a container that hands a user the shell"; fi
inst -- || fail "back to the default the install exited non-zero"
called "[traefik.http.middlewares.devconsole-wall.forwardauth.address=https://axhub.amberxai.com/auth/verify?user_paths=/]" || fail "the default does not let signed-in users reach the host"
ok "AXF_WALL_USERS=off: hub admins only at the wall (the sandbox); the default passes every signed-in hub account on"

# 4. A container that lets the wrong people in, or has no database, is a failed deploy.
if inst FAKE_PROBE="200 200 200 200" --; then fail "an open container counted as installed"; fi
if inst FAKE_PROBE="200 401 200 page" --; then fail "a container that hands a signed-in user the shell counted as installed"; fi
if inst FAKE_PROBE="200 401 403 open" --; then fail "a container whose page for a user is not the not-ready page counted as installed"; fi
grep -q '"state":"failed"' "$T/deploys.jsonl" || fail "an open container was not logged as failed"
if inst FAKE_HEALTH=1 --; then fail "a container without its database counted as installed"; fi
inst -- || fail "install after the failures exited non-zero"
ok "failed deploys: everybody let in, or no database → non-zero and logged as failed"

# 5. The wall switched off: no forwardAuth, the host trusts nobody; the choice is kept until switched back.
inst AXF_WALL=off FAKE_PROBE="401 401 401 401" -- || fail "AXF_WALL=off exited non-zero"
grep -q 'forwardauth' "$T/calls.log" && fail "AXF_WALL=off still put the wall in front"
grep -qx 'AMBERX_TRUST_WALL=0' "$E" || fail "AXF_WALL=off: the host still trusts wall headers"
inst FAKE_PROBE="401 401 401 401" -- || fail "re-run with the wall off exited non-zero"
grep -qx 'AMBERX_TRUST_WALL=0' "$E" || fail "the wall choice was not kept"
inst AXF_WALL=on -- || fail "AXF_WALL=on exited non-zero"
grep -qx 'AMBERX_TRUST_WALL=1' "$E" && called "forwardauth" || fail "AXF_WALL=on did not bring the wall back"
cmp -s "$E" "$T/env.before" || fail "switching the wall off and on changed the database address or the secret"
ok "AXF_WALL=off: no wall, nobody trusted, kept; AXF_WALL=on brings it back"

# 6. The cron run: nothing while the container runs this tree; an update when the tree moved or it is not running.
inst -- --if-changed || fail "--if-changed exited non-zero"
called "[build]" && fail "--if-changed rebuilt an unchanged shell"
ok "--if-changed: unchanged and running → nothing"
inst FAKE_TREE=2222222222222222222222222222222222222222 -- --if-changed || fail "--if-changed (new tree) exited non-zero"
called "[build]" && called "[start]" || fail "--if-changed did not update a changed shell"
grep -q '"who":"update"' "$T/deploys.jsonl" || fail "the cron's deploy is not logged as an update"
cmp -s "$E" "$T/env.before" || fail "the cron run changed the env file"
ok "--if-changed: framework/core moved → rebuilt, restarted, logged as an update, env kept"
# The file service (amberx-files@1): a checkout that has it gets a second container, on the internal network only, with
# the one folder of files; the shell's own container still has no volume.
mkdir -p "$T/axf/services/amberx-files"; touch "$T/axf/services/amberx-files/Dockerfile"
cp "$DIR/deploy/amberx-files-backup.sh" "$T/axf/deploy/"
FD="$T/files"; FB="$T/files-backups"
inst DEVCONSOLE_FILES_DIR="$FD" DEVCONSOLE_FILES_BACKUPS="$FB" -- || fail "install with the file service exited non-zero"
FE="$T/state/devconsole/files-env"
grep -qx 'AMBERX_FILES_URL=http://devconsole-files:7311' "$E" && grep -Eq '^AMBERX_FILES_SECRET=[0-9a-f]{64}$' "$E" || fail "the file service's address and secret are not in the shell's env file"
FS="$(sed -n 's/^AMBERX_FILES_SECRET=//p' "$E")"
[ "$(stat -c %a "$FE")" = 600 ] && grep -qxF "AMBERX_FILES_SECRET=$FS" "$FE" && grep -qx 'AMBERX_FILES_ROOT=/data' "$FE" || fail "the file service's env file (0600, the same secret)"
grep -qF -- "$FS" "$T/calls.log" "$T/out.log" && fail "the file service's secret is in a docker argument or the output"
awk '/^=== docker/{if (keep) print buf; buf=""; keep=0; n=0} {buf=buf $0 "\n"} /^  \[/{n++; if (n==1 && $0!="  [create]") n=-1000} /^  \[devconsole-files\]$/{if (n>0) keep=1} END{if (keep) print buf}' "$T/calls.log" > "$T/files-create.log"
for a in "[--network]" "[axf-data]" "[--read-only]" "[--cap-drop]" "[ALL]" "[no-new-privileges]" "[-v]" "[$FD:/data]" "[--env-file]" "[$FE]" "[devconsole-files:latest]"; do
  grep -qxF -- "  $a" "$T/files-create.log" || fail "docker create of the file service: missing $a"
done
grep -qx '  \[-p\]\|  \[--publish\]\|  \[-e\]\|  \[--env\]' "$T/files-create.log" && fail "the file service publishes a port or passes -e"
grep -q 'traefik' "$T/files-create.log" && fail "the file service has a route from outside"
awk '/^=== docker/{if (keep) print buf; buf=""; keep=0; n=0} {buf=buf $0 "\n"} /^  \[/{n++; if (n==1 && $0!="  [create]") n=-1000} /^  \[devconsole:latest\]$/{if (n>0) keep=1} END{if (keep) print buf}' "$T/calls.log" > "$T/shell-create.log"
[ -s "$T/shell-create.log" ] || fail "the shell's container was not created"
grep -qx '  \[-v\]\|  \[--volume\]\|  \[--mount\]\|  \[--tmpfs\]' "$T/shell-create.log" && fail "the shell's container got a volume"
[ -d "$FD" ] && [ "$(stat -c %a "$FD")" = 700 ] && [ -d "$FB" ] || fail "the folder of files / of backups"
ok "file service: its own container on axf-data only, no port, no route, read-only but the one folder of files; the shell still has no volume"
grep -q "^30 3 \* \* \* root AMBERX_FILES_VOLUME=$FD AMBERX_FILES_BACKUPS=$FB AMBERX_FILES_DUMP_CMD='docker exec axf-data-db pg_dump -U axf -d amberx' bash $T/axf/deploy/amberx-files-backup.sh" "$T/cron/devconsole-files" || fail "the nightly backup of files and records is not in cron"
ok "cron: every night the records and the files are backed up together"
inst DEVCONSOLE_FILES_DIR="$FD" DEVCONSOLE_FILES_BACKUPS="$FB" -- || fail "re-run with the file service exited non-zero"
[ "$(sed -n 's/^AMBERX_FILES_SECRET=//p' "$E")" = "$FS" ] || fail "a re-run made a new secret for the file service"
ok "re-run: the file service's secret is kept"

# The pipeline's driver again: the installs above put its line back, and a sandbox (its own state, its own cron folder) never gets one.
[ -f "$T/cron/devconsole-pipeline" ] || fail "a later install did not put the pipeline's cron line back"
mkdir -p "$T/cron-sbx"
inst AMBERX_SANDBOX=1 DEVCONSOLE_CRON_DIR="$T/cron-sbx" DEVCONSOLE_STATE_DIR="$T/state/sbx" DEVCONSOLE_FILES_DIR="$T/files-sbx" DEVCONSOLE_FILES_BACKUPS="$T/files-sbx-backups" AXF_DEPLOY_LOG="$T/deploys-sbx.jsonl" -- || fail "the install as a sandbox exited non-zero"
[ -f "$T/cron-sbx/devconsole" ] && [ ! -e "$T/cron-sbx/devconsole-pipeline" ] || fail "a sandbox got the pipeline's driver"
[ ! -e "$T/cron-sbx/devconsole-phone" ] || fail "a sandbox got the phone carrier"
grep -q "^AMBERX_MCP_TOKEN=" "$T/state/sbx/env" && fail "a sandbox got a token for axHub's MCP door"
[ ! -e "$T/state/sbx/axhub.env" ] || fail "a sandbox wrote a token file for axHub"
[ "$(sed -n 's/^AMBERX_MCP_TOKEN=//p' "$E")" = "$HT" ] || fail "a later install changed axHub's token"
ok "a sandbox gets no phone carrier and no token for axHub; the live token is the same after every install"
ok "the pipeline's cron line comes back with an install, and a sandbox never gets it (a sandbox builds nothing)"

# Build Studio's store copy (deploy/build-studio-copy.mjs): its timer comes with an install, only reads, and stays away once the switch was made.
BC="$T/cron/devconsole-build-studio-copy"
grep -q "^\*/5 \* \* \* \* root flock -n /run/devconsole-build-studio-copy.lock timeout 900 .*deploy/build-studio-copy.mjs tick --to live >> " "$BC" || fail "the store copy's cron line: $(cat "$BC" 2>/dev/null)"
[ "$(stat -c %a "$BC")" = 644 ] && [ ! -e "$T/cron-sbx/devconsole-build-studio-copy" ] && [ ! -e "$T/cron-sbx/devconsole-sandbox-build-studio-copy" ] || fail "the store copy's cron line has the wrong mode, or the live installer gave a sandbox one"
: > "$T/state/devconsole/build-studio-copy.done"
inst DEVCONSOLE_FILES_DIR="$FD" DEVCONSOLE_FILES_BACKUPS="$FB" -- || fail "the install after the switch exited non-zero"
[ ! -e "$BC" ] || fail "the store copy's timer was put back after the switch was made"
rm -f "$T/state/devconsole/build-studio-copy.done"
ok "the store copy's timer comes with an install (every 5 minutes, one at a time), and is not put back once the switch was made"

# The switch from the old pipeline and back (deploy/devconsole-switch.mjs): its look comes with a live install, never with a sandbox's.
SW="$T/cron/devconsole-switch"
grep -q "^\* \* \* \* \* root if \[ -f $T/axf/deploy/devconsole-switch.mjs \]; then flock -n /run/devconsole-switch.lock timeout 7200 .*deploy/devconsole-switch.mjs tick --to live >> .*; else rm -f $SW; fi$" "$SW" || fail "the switch's cron line: $(cat "$SW" 2>/dev/null)"
[ "$(stat -c %a "$SW")" = 644 ] && [ ! -e "$T/cron-sbx/devconsole-switch" ] && [ ! -e "$T/cron-sbx/devconsole-sandbox-switch" ] || fail "the switch's cron line has the wrong mode, or a sandbox got one"
grep -qi "token\|secret\|bearer" "$SW" && fail "the switch's cron line names a secret"
ok "the switch's look comes with a live install (every minute, one at a time), and a sandbox never gets it"
# The proof build that follows a switch (deploy/devconsole-prove.mjs): its look is in the same file, live only.
grep -q "^\* \* \* \* \* root if \[ -f $T/axf/deploy/devconsole-prove.mjs \]; then flock -n /run/devconsole-prove.lock timeout 600 .*deploy/devconsole-prove.mjs tick --to live >> .*; fi$" "$SW" \
  || fail "the proof build's look is not in the switch's cron file"
ok "the proof build's look comes with a live install (every minute, one at a time)"

echo "✓ install-devconsole dry run: $N checks"

# What the pipeline's cron line runs has to work: the Pipeline plugin's own tests and its host's end-to-end test
# (deploy/dryrun/devconsole-pipeline.sh). In memory and in a scratch repo; nothing here is changed.
if [ "${DEVCONSOLE_DRYRUN_PIPELINE:-on}" != off ]; then bash "$DIR/deploy/dryrun/devconsole-pipeline.sh"; fi
