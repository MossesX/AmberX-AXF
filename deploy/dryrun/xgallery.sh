#!/usr/bin/env bash
# Dry run of deploy/install-xgallery.sh: every mode against fake docker / git / curl / getent, with every file written
# under a temp folder. Checks what the installer would do to this machine without doing any of it: the checks that
# stop it, the env file (0600, secrets kept across runs), the container's arguments (Traefik labels, no published
# port, no secret in argv), the data network join, the cron line, the deploy-log record and the --if-changed cron run.
# Nothing on this machine changes and no container is started.
#   bash deploy/dryrun/xgallery.sh
set -euo pipefail
DIR="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d /tmp/axf-xgallery-dryrun.XXXXXX)"; trap 'rm -rf "$T"' EXIT
N=0; ok() { N=$((N + 1)); echo "  ✓ $*"; }
fail() { echo "  ✗ $*" >&2; [ ! -f "$T/out.log" ] || sed 's/^/      /' "$T/out.log" >&2; exit 1; }

# A stand-in checkout: the real installer and deploy helpers, a placeholder app (the checks only look for its files).
mkdir -p "$T/axf/deploy" "$T/axf/framework/deploy" "$T/axf/apps/xgallery/server" "$T/stubs" "$T/state" "$T/cron" "$T/conf/env" "$T/fake"
cp "$DIR/deploy/install-xgallery.sh" "$T/axf/deploy/"
cp "$DIR/framework/deploy/axf-deploy.sh" "$T/axf/framework/deploy/"
touch "$T/axf/apps/xgallery/Dockerfile" "$T/axf/apps/xgallery/server/main.py" "$T/axf/apps/xgallery/package.json"

# ---- the fakes. docker keeps the one container's state in $FAKE (running, labels) so --if-changed has something to read.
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
  inspect)
    case "$*" in
      *coolify-proxy*'{{$k}} {{end}}'*) echo "coolify bridge " ;;
      *coolify-proxy*) printf 'coolify\nbridge\n' ;;
      *State.Running*) [ -f "$FAKE/state" ] || exit 1; [ "$(cat "$FAKE/state")" = running ] && echo true || echo false ;;
      *axf.xgallery.key*) [ -f "$FAKE/labels" ] || exit 1; sed -n 's/^axf\.xgallery\.key=//p' "$FAKE/labels" ;;
      *axf.sha*) [ -f "$FAKE/labels" ] || exit 1; sed -n 's/^axf\.sha=//p' "$FAKE/labels" ;;
    esac; exit 0 ;;
  *) exit 0 ;;
esac
STUB
cat > "$T/stubs/git" <<'STUB'
#!/usr/bin/env bash
case "$*" in *"HEAD:apps/xgallery"*) echo "${FAKE_TREE:-1111111111111111111111111111111111111111}" ;; *rev-parse*) echo 0123456789abcdef0123456789abcdef01234567 ;; esac
STUB
cat > "$T/stubs/curl" <<'STUB'
#!/usr/bin/env bash
echo "=== curl $*" >> "$CALLS"
case "$*" in *ifconfig.me*) echo 203.0.113.7 ;; *http_code*) printf 200 ;; *) exit 7 ;; esac
STUB
printf '#!/usr/bin/env bash\necho "203.0.113.7 STREAM $2"\n' > "$T/stubs/getent"
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/stubs/sleep"
chmod +x "$T/stubs/"*

SECRET_HASH='scrypt$16384$8$1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA'
DATA_TOKEN='dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd'
inst() {  # inst [ENV=VALUE …] -- [installer args…]: output in $T/out.log, docker/curl calls in $T/calls.log
  local -a envs=(); while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done; [ "$#" -eq 0 ] || shift
  : > "$T/calls.log"
  env -u XGALLERY_SECRET -u XGALLERY_OWNER_PASSWORD_HASH -u AXF_DATA_URL -u AXF_DATA_TOKEN -u DOMAIN -u NAME -u AXF_DEPLOY_WHO \
    PATH="$T/stubs:$PATH" CALLS="$T/calls.log" FAKE="$T/fake" XGALLERY_DRY=1 AXF_DIR="$T/axf" \
    XGALLERY_STATE_DIR="$T/state/xgallery" XGALLERY_CRON_DIR="$T/cron" XGALLERY_LOG="$T/update.log" XGALLERY_HEALTH_WAIT=2 \
    AXF_DATA_CONF="$T/conf" AXF_DEPLOY_LOG="$T/deploys.jsonl" "${envs[@]}" \
    bash "$T/axf/deploy/install-xgallery.sh" "$@" > "$T/out.log" 2>&1
}
called() { grep -qF -- "$1" "$T/calls.log"; }
E="$T/state/xgallery/env"

# 1. The checks stop it before anything changes.
if inst FAKE_COOLIFY=0 --; then fail "installed without Coolify's proxy"; fi
grep -q "coolify-proxy) is not running" "$T/out.log" || fail "no proxy: not said"
if inst --; then fail "installed without a data token"; fi
grep -q "No AXF_DATA_URL / AXF_DATA_TOKEN" "$T/out.log" || fail "no data token: not said"
printf 'AXF_DATA_URL=http://axf-data:7700\nAXF_DATA_TOKEN=%s\n' "$DATA_TOKEN" > "$T/conf/env/xgallery.env"
if inst FAKE_DATA_NET=0 --; then fail "installed without the axf-data network"; fi
called "[build]" && fail "a failed check still built the image"
[ ! -e "$E" ] || fail "a failed check wrote the env file"
ok "stops with nothing changed: no proxy, no data token, no data network"

inst -- --check || fail "--check failed with everything in place"
called "[build]" && fail "--check built the image"
[ ! -e "$E" ] && [ ! -e "$T/cron/xgallery" ] || fail "--check wrote files"
ok "--check reads only"

# 2. First install without the owner's hash: the image is built (it makes the hash), nothing is started.
if inst --; then fail "started without the owner's password hash"; fi
called "[build]" || fail "no image build"
called "[create]" && fail "created the container without the owner's hash"
grep -q "python -m server.routes.auth" "$T/out.log" || fail "does not say how to make the hash"
[ "$(stat -c %a "$E")" = 600 ] && [ "$(stat -c %a "$T/state/xgallery")" = 700 ] || fail "env file / state dir modes"
grep -Eq '^XGALLERY_SECRET=[0-9a-f]{64}$' "$E" || fail "no generated XGALLERY_SECRET"
SECRET="$(sed -n 's/^XGALLERY_SECRET=//p' "$E")"
ok "no owner hash: image built, secret made (0600), container not started"

# 3. The install.
inst "XGALLERY_OWNER_PASSWORD_HASH=$SECRET_HASH" -- || fail "install exited non-zero"
[ "$(sed -n 's/^XGALLERY_SECRET=//p' "$E")" = "$SECRET" ] || fail "XGALLERY_SECRET changed on re-run"
grep -qxF "XGALLERY_OWNER_PASSWORD_HASH=$SECRET_HASH" "$E" || fail "owner hash not saved as given"
grep -qxF "AXF_DATA_TOKEN=$DATA_TOKEN" "$E" && grep -qx 'AXF_DATA_URL=http://axf-data:7700' "$E" || fail "data store address / token not in the env file"
grep -qx 'XGALLERY_PUBLIC_URL=https://xgallery.amberxai.com' "$E" || fail "public URL"
ok "env file: secret kept, owner hash and data token saved, mode 600"
for a in "[create]" "[--env-file]" "[$E]" "[--network]" "[coolify]" "[--restart]" "[unless-stopped]" \
  "[traefik.enable=true]" "[traefik.http.routers.xgallery.rule=Host(\`xgallery.amberxai.com\`)]" \
  "[traefik.http.routers.xgallery.tls.certresolver=letsencrypt]" "[traefik.http.services.xgallery.loadbalancer.server.port=7290]" \
  "[traefik.http.routers.xgallery-http.middlewares=xgallery-https]" "[axf.sha=0123456789abcdef0123456789abcdef01234567]"; do
  called "$a" || fail "docker create: missing $a"
done
grep -qx '  \[-p\]\|  \[--publish\]\|  \[-v\]\|  \[-e\]' "$T/calls.log" && fail "docker create publishes a port, mounts a volume or passes -e"
ok "container: Coolify network, https router + redirect, port 7290, no published port, no volume"
for s in "$SECRET" "$SECRET_HASH" "$DATA_TOKEN"; do
  grep -qF -- "$s" "$T/calls.log" "$T/out.log" && fail "a secret value is in a docker argument or the output"
done
ok "no secret in any docker argument or in the output"
order="$(grep -n '^\s*\[\(build\|stop\|create\|connect\|start\)\]$' "$T/calls.log" | sed 's/.*\[\(.*\)\]/\1/' | tr '\n' ' ')"
[ "$order" = "build stop create connect start " ] || fail "order of docker calls: $order"
called "[axf-data]" || fail "not joined to the axf-data network"
ok "order: build, stop the old one, create, join axf-data, start"
grep -qxF "*/5 * * * * root bash $T/axf/deploy/install-xgallery.sh --if-changed >> $T/update.log 2>&1" "$T/cron/xgallery" || fail "cron line"
[ "$(stat -c %a "$T/cron/xgallery")" = 644 ] || fail "cron mode"
ok "cron: --if-changed every 5 minutes"
[ "$(wc -l < "$T/deploys.jsonl")" = 1 ] || fail "deploy log: not one record"
grep -q '"target":"xgallery","sha":"0123456789abcdef0123456789abcdef01234567".*"who":"install".*"state":"done"' "$T/deploys.jsonl" || fail "deploy-log record"
ok "deploy-log@1: one record, target xgallery, done"

# 4. Idempotent: the same run again writes the same env file.
cp "$E" "$T/env.before"
inst -- || fail "re-run exited non-zero"
cmp -s "$E" "$T/env.before" || fail "re-run changed the env file"
ok "re-run: same env file (secret, hash and token kept with nothing passed)"

# 5. The cron run: nothing while the container runs this tree; an update when the tree moved or it is not running.
inst -- --if-changed || fail "--if-changed exited non-zero"
called "[build]" && fail "--if-changed rebuilt an unchanged app"
ok "--if-changed: unchanged and running → nothing"
inst FAKE_TREE=2222222222222222222222222222222222222222 -- --if-changed || fail "--if-changed (new tree) exited non-zero"
called "[build]" && called "[start]" || fail "--if-changed did not update a changed app"
grep -q '"who":"update"' "$T/deploys.jsonl" || fail "the cron's deploy is not logged as an update"
cmp -s "$E" "$T/env.before" || fail "the cron run changed the env file"
ok "--if-changed: new tree → rebuilt, restarted, logged as an update, env kept"
echo "✓ install-xgallery dry run: $N checks"
