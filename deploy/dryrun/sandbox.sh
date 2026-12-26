#!/usr/bin/env bash
# Dry run of deploy/install-sandbox.sh: a stand-in live checkout (a real git repo with main and a feature branch), fake
# docker / psql / curl / getent, and every file written under a temp folder. Checks that the sandbox is a test copy
# that can never push, that its container, router, database, state, cron and deploy log are its own, that a reset
# asked from the Sandbox plugin (a row in either database) is run and written back, and that the live checkout, the
# live Dev Console's container, database and env file are never touched. Nothing on this machine changes.
#   bash deploy/dryrun/sandbox.sh
set -euo pipefail
DIR="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d /tmp/axf-sandbox-dryrun.XXXXXX)"; trap 'rm -rf "$T"' EXIT
N=0; ok() { N=$((N + 1)); echo "  ✓ $*"; }
fail() { echo "  ✗ $*" >&2; [ ! -f "$T/out.log" ] || sed 's/^/      /' "$T/out.log" >&2; exit 1; }

# ---- the stand-in live checkout: the real installers and deploy helpers, placeholders for the shell.
L="$T/live"
mkdir -p "$L/deploy" "$L/framework/deploy" "$L/framework/core" "$L/framework/schemas" "$L/apps/devconsole/server" "$T/stubs" "$T/fake" "$T/cron" "$T/livestate"
cp "$DIR/deploy/install-devconsole.sh" "$DIR/deploy/install-sandbox.sh" "$L/deploy/"
cp "$DIR/framework/deploy/axf-deploy.sh" "$L/framework/deploy/"
touch "$L/apps/devconsole/Dockerfile" "$L/apps/devconsole/server/main.ts" "$L/framework/core/amberx-shell.ts" "$L/framework/schemas/x.json"
g() { git -C "$L" -c user.name=t -c user.email=t@example.invalid "$@"; }
g init -q -b main; g add -A; g commit -qm base
g checkout -qb feature/try; echo try > "$L/framework/core/try.ts"; g add -A; g commit -qm try; FEATURE_SHA="$(g rev-parse HEAD)"
g checkout -q main; MAIN_SHA="$(g rev-parse HEAD)"
HUB_SECRET='hubhubhubhubhubhubhubhubhubhubhubhubhubhub'
LIVE_ENV="$T/livestate/env"
printf 'AMBERX_DATABASE_URL=postgresql://amberx:livepw@axf-data-db:5432/amberx\nAMBERX_WALL_SECRET=%s\n' "$HUB_SECRET" > "$LIVE_ENV"; chmod 600 "$LIVE_ENV"
cp "$LIVE_ENV" "$T/liveenv.before"
live_state() { { g rev-parse HEAD; g for-each-ref; g status --porcelain; } | sha256sum; }
LIVE_BEFORE="$(live_state)"

# ---- the fakes. docker keeps the one container's state in $FAKE; psql: SQL on stdin per database in $FAKE/sql.<db>,
# a reset row per database in $FAKE/asked.<db> ("<askedAt> <db> <id> <branch>" lines answer the SELECT).
cat > "$T/stubs/docker" <<'STUB'
#!/usr/bin/env bash
{ echo "=== docker"; for a in "$@"; do printf '  [%s]\n' "$a"; done; } >> "$CALLS"
case "$1" in
  ps) echo coolify-proxy; exit 0 ;;
  network) exit 0 ;;
  build) echo "sha256:fake"; exit 0 ;;
  create) : > "$FAKE/labels"; prev=""
    for a in "$@"; do [ "$prev" = "-l" ] && echo "$a" >> "$FAKE/labels"; prev="$a"; done
    echo created > "$FAKE/state"; exit 0 ;;
  start) echo running > "$FAKE/state"; exit 0 ;;
  stop|rm) rm -f "$FAKE/state" "$FAKE/labels"; exit 0 ;;
  exec)
    case "$*" in
      *psql*) db=""; prev=""; for a in "$@"; do [ "$prev" = "-d" ] && db="$a"; prev="$a"; done
        sql="$(cat)"; printf '%s\n' "$sql" >> "$FAKE/sql.$db"
        case "$sql" in *"SELECT coalesce"*) [ -f "$FAKE/asked.$db" ] && cat "$FAKE/asked.$db"; exit 0 ;; esac
        case "$sql" in *"UPDATE amberx_rows"*) [ -f "$FAKE/asked.$db" ] && rm -f "$FAKE/asked.$db"; exit 0 ;; esac
        exit 0 ;;
      *createHmac*) echo "200 401 403 page"; exit 0 ;;
      *api/health*) exit 0 ;;
    esac; exit 0 ;;
  inspect)
    case "$*" in
      *coolify-proxy*'{{$k}} {{end}}'*) echo "coolify bridge " ;;
      *coolify-proxy*) printf 'coolify\nbridge\n' ;;
      *State.Running*axf-data-db*) echo true ;;
      *State.Running*) [ -f "$FAKE/state" ] || exit 1; [ "$(cat "$FAKE/state")" = running ] && echo true || echo false ;;
      *axf.devconsole.key*) [ -f "$FAKE/labels" ] || exit 1; sed -n 's/^axf\.devconsole\.key=//p' "$FAKE/labels" ;;
      *axf.sha*) [ -f "$FAKE/labels" ] || exit 1; sed -n 's/^axf\.sha=//p' "$FAKE/labels" ;;
    esac; exit 0 ;;
  *) exit 0 ;;
esac
STUB
cat > "$T/stubs/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in *ifconfig.me*) echo 203.0.113.7 ;; *http_code*) printf 401 ;; *) exit 7 ;; esac
STUB
printf '#!/usr/bin/env bash\necho "203.0.113.7 STREAM $2"\n' > "$T/stubs/getent"
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/stubs/sleep"
chmod +x "$T/stubs/"*

S="$T/sandbox"; C="$S/repo"; SS="$T/sbstate"; E="$SS/env"
run() {  # run [ENV=VALUE …] -- [install-sandbox args…]
  local -a envs=(); while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done; [ "$#" -eq 0 ] || shift
  : > "$T/calls.log"
  env -u AXF_WALL -u AXF_WALL_SECRET -u DOMAIN -u NAME -u AXF_DEPLOY_WHO \
    PATH="$T/stubs:$PATH" CALLS="$T/calls.log" FAKE="$T/fake" DEVCONSOLE_DRY=1 AXF_DIR="$L" \
    SANDBOX_HOME="$S" SANDBOX_STATE_DIR="$SS" DEVCONSOLE_STATE_DIR="$T/livestate" SANDBOX_CRON_DIR="$T/cron" SANDBOX_LOG="$T/update.log" \
    DEVCONSOLE_CRON_DIR="$T/cron" DEVCONSOLE_HEALTH_WAIT=2 "${envs[@]}" \
    bash "$L/deploy/install-sandbox.sh" "$@" > "$T/out.log" 2>&1
}
called() { grep -qF -- "$1" "$T/calls.log"; }
live_untouched() {
  [ "$(live_state)" = "$LIVE_BEFORE" ] || fail "$1: the live checkout changed"
  cmp -s "$LIVE_ENV" "$T/liveenv.before" || fail "$1: the live Dev Console's env file changed"
  [ ! -e "$T/cron/devconsole" ] || fail "$1: the live Dev Console's cron line was written"
  awk '/^=== docker/{n=0} /^  \[/{n++; if (n==1) cmd=$0} /^  \[devconsole\]$/ && cmd != "  [exec]" {bad=1} END{exit bad?0:1}' "$T/calls.log" && fail "$1: a docker command names the live container"
  ! grep -q 'routers\.devconsole\.' "$T/calls.log" || fail "$1: the live router is named"
  if grep -hq 'ROLE amberx \|ROLE amberx;\|DATABASE amberx \|DATABASE amberx;' "$T/fake/"sql.* 2>/dev/null; then fail "$1: SQL names the live role or database"; fi
}

# 1. --check with no copy: says so, makes nothing.
run -- --check || fail "--check without a copy exited non-zero"
grep -q "No test copy yet" "$T/out.log" && [ ! -e "$C" ] || fail "--check made a copy"
ok "--check with no copy: said, nothing made"

# 2. The install: a test copy from main that cannot push, the sandbox's own container, database, state and cron.
run -- || fail "install exited non-zero"
[ "$(git -C "$C" rev-parse HEAD)" = "$MAIN_SHA" ] || fail "the copy is not on main"
[ "$(git -C "$C" remote get-url --push origin)" = "no-push://the-sandbox-never-pushes" ] || fail "the copy can push"
if git -C "$C" push -q origin HEAD:refs/heads/from-sandbox >/dev/null 2>&1; then fail "a push from the copy went through"; fi
[ "$(stat -c %a "$S")" = 700 ] || fail "sandbox home mode"
ok "test copy: a clone of main that cannot push (a push from it fails)"
for a in "[create]" "[--name]" "[devconsole-sandbox]" "[--read-only]" "[traefik.http.routers.devconsole-sandbox.rule=Host(\`sandbox.amberxai.com\`)]" \
  "[traefik.http.routers.devconsole-sandbox.middlewares=devconsole-sandbox-strip,devconsole-sandbox-wall]" "[$E]"; do
  called "$a" || fail "docker create: missing $a"
done
# the sandbox shows what is not merged yet: only hub admins get past its wall (amberx-accounts@1 lets users reach the live one only)
grep -q 'user_paths' "$T/calls.log" && fail "the sandbox's wall lets signed-in hub users through"
ok "container: devconsole-sandbox at sandbox.amberxai.com, its own router, behind the wall (hub admins only), read-only"
grep -q "CREATE ROLE amberx_sandbox LOGIN" "$T/fake/sql.postgres" && grep -q "CREATE DATABASE amberx_sandbox OWNER amberx_sandbox" "$T/fake/sql.postgres" || fail "the sandbox's database SQL"
grep -Eq '^AMBERX_DATABASE_URL=postgresql://amberx_sandbox:[0-9a-f]{48}@axf-data-db:5432/amberx_sandbox$' "$E" || fail "the sandbox env file has no database of its own"
grep -qx 'AMBERX_SANDBOX=1' "$E" && grep -qx 'AMBERX_DOMAIN=sandbox.amberxai.com' "$E" && grep -qxF "AMBERX_WALL_SECRET=$HUB_SECRET" "$E" || fail "sandbox env lines"
[ "$(stat -c %a "$E")" = 600 ] || fail "sandbox env mode"
ok "database amberx_sandbox with its own role; env file says sandbox, carries the hub's wall secret, mode 600"
grep -qxF "*/5 * * * * root bash $L/deploy/install-sandbox.sh --tick >> $T/update.log 2>&1" "$T/cron/devconsole-sandbox" || fail "sandbox cron line"
grep -q '"target":"devconsole-sandbox"' "$S/deploys.jsonl" || fail "deploy-log record"
grep -qF -- "$HUB_SECRET" "$T/calls.log" "$T/out.log" && fail "the wall secret is in a docker argument or the output"
ok "cron: --tick every 5 minutes; deploy log of its own; no secret in any argument"
live_untouched "install"
ok "install: the live checkout, env file, cron, container, router and database untouched"

# 3. A reset asked from the live Dev Console's Sandbox plugin: run, the copy moved to that branch, written back.
echo "2026-12-23T05:00:00Z amberx r000001 feature/try" > "$T/fake/asked.amberx"
: > "$T/fake/sql.amberx"
run -- --tick || fail "--tick exited non-zero"
[ "$(git -C "$C" rev-parse HEAD)" = "$FEATURE_SHA" ] || fail "the copy was not moved to feature/try"
called "[build]" || fail "the reset did not rebuild the sandbox"
grep -q "'state', 'running'" "$T/fake/sql.amberx" && grep -q "'state', 'done'" "$T/fake/sql.amberx" && grep -q "'sha', '$FEATURE_SHA'" "$T/fake/sql.amberx" || fail "the reset was not written back running then done with its commit"
grep -q "owner = 'plugins/sandbox' AND tbl = 'requests' AND id = 'r000001'" "$T/fake/sql.amberx" || fail "the write-back is not on the plugin's own row"
grep -qi 'delete\|drop\|insert' "$T/fake/sql.amberx" && fail "the tick deletes, drops or inserts in the live database"
live_untouched "reset"
ok "--tick: a reset row in the live database → fresh copy of feature/try, rebuilt, written back on that row only"

# 4. The oldest reset of either database goes first; a bad branch fails without touching the copy.
echo "2026-12-23T06:00:00Z amberx r000002 main" > "$T/fake/asked.amberx"
echo "2026-12-23T05:30:00Z amberx_sandbox r000001 bad..name" > "$T/fake/asked.amberx_sandbox"
: > "$T/fake/sql.amberx_sandbox"
run -- --tick || fail "--tick (bad branch) exited non-zero"
grep -q "'state', 'failed'" "$T/fake/sql.amberx_sandbox" || fail "a bad branch was not marked failed"
[ "$(git -C "$C" rev-parse HEAD)" = "$FEATURE_SHA" ] && ! called "[build]" || fail "a bad branch moved the copy or rebuilt"
ok "--tick: the oldest ask first (the sandbox's own database too); a bad branch is failed, copy and container left as they are"
run -- --tick || fail "--tick (main) exited non-zero"
[ "$(git -C "$C" rev-parse HEAD)" = "$MAIN_SHA" ] || fail "the next tick did not reset to main"
ok "--tick: the next ask runs on the next tick"

# 5. Nothing asked: nothing rebuilt while the container runs the copy.
run -- --tick || fail "--tick (idle) exited non-zero"
called "[build]" && fail "an idle tick rebuilt"
ok "--tick with nothing asked: nothing rebuilt"

# 6. --reset by hand, and a branch the live checkout does not have.
if run -- --reset no-such-branch; then fail "--reset to a missing branch succeeded"; fi
[ "$(git -C "$C" rev-parse HEAD)" = "$MAIN_SHA" ] || fail "a failed --reset moved the copy"
run -- --reset feature/try || fail "--reset feature/try exited non-zero"
[ "$(git -C "$C" rev-parse HEAD)" = "$FEATURE_SHA" ] || fail "--reset did not move the copy"
echo junk > "$C/left-behind.txt"
run -- --reset main || fail "--reset main exited non-zero"
[ ! -e "$C/left-behind.txt" ] && [ "$(git -C "$C" rev-parse HEAD)" = "$MAIN_SHA" ] || fail "--reset left files behind in the copy"
live_untouched "--reset"
ok "--reset: a missing branch changes nothing; a fresh copy drops whatever was left in the old one"
echo "✓ install-sandbox dry run: $N checks"
