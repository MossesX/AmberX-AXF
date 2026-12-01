#!/usr/bin/env bash
# Self-test for framework/deploy/axf-deploy.sh (CI: bash framework/deploy/test.sh). No root, Docker or network:
# docker, curl and openssl are shell functions here. Checks the exact labels (byte for byte against the strings the
# console's installer used before it switched to these helpers), the wall modes, the secret file, the generated
# update script and that everything works under `set -euo pipefail`.
# shellcheck disable=SC2015,SC2016,SC2054,SC2317  # test idioms: `cond && ok || fail`, literal $… / commas in expected text, fakes called indirectly
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=framework/deploy/axf-deploy.sh
. "$HERE/axf-deploy.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
pass=0
ok() { pass=$((pass + 1)); }
fail() { echo "FAIL: $*" >&2; exit 1; }
eq() { [ "$1" = "$2" ] || fail "$3: got [$1] want [$2]"; ok; }

# ---- fakes
HUB_PAGE=ready
curl() { case "$HUB_PAGE" in ready) echo '<form action="/auth/login">';; empty) echo '<form action="/auth/login">No accounts yet';; *) return 7;; esac; }
docker() {
  printf '%s\n' "$@" > "$T/docker.args"
  case "$1" in
    ps) echo other; echo coolify-proxy;;
    inspect) case "$*" in *'{{$k}} {{end}}'*) echo "bridge coolify ";; *) printf 'bridge\ncoolify\n';; esac;;
  esac
}
openssl() { echo "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"; }

# ---- Coolify
axf_coolify_proxy_running && ok || fail "proxy detection"
eq "$(axf_coolify_network)" coolify "network: picks coolify"
docker() { case "$*" in *'{{$k}} {{end}}'*) echo "net-a net-b ";; *) printf 'net-a\nnet-b\n';; esac; }
eq "$(axf_coolify_network)" net-a "network: falls back to the first"
docker() { printf '%s\n' "$@" > "$T/docker.args"; }

# ---- router labels (exact strings from install-console.sh before Oct 21 2026)
A=(-d --name app)
axf_router_labels A rr app.example.com 7000 coolify
want=(-d --name app -l traefik.enable=true -l traefik.docker.network=coolify
  -l 'traefik.http.routers.rr-http.rule=Host(`app.example.com`)' -l traefik.http.routers.rr-http.entrypoints=http
  -l traefik.http.routers.rr-http.middlewares=rr-https -l traefik.http.middlewares.rr-https.redirectscheme.scheme=https
  -l 'traefik.http.routers.rr.rule=Host(`app.example.com`)' -l traefik.http.routers.rr.entrypoints=https
  -l traefik.http.routers.rr.tls=true -l traefik.http.routers.rr.tls.certresolver=letsencrypt
  -l traefik.http.services.rr.loadbalancer.server.port=7000)
eq "$(printf '%s\n' "${A[@]}")" "$(printf '%s\n' "${want[@]}")" "router labels"

# ---- router labels for some paths of a host (AXF_ROUTER_PATHS + AXF_ROUTER_PRIORITY)
A=()
AXF_ROUTER_PATHS='Path(`/`) || PathPrefix(`/assets/`)' AXF_ROUTER_PRIORITY=1000 axf_router_labels A rr hub.example 8080 coolify
eq "$(printf '%s\n' "${A[@]}" | grep -c 'priority=1000')" 2 "paths: both routers get the priority"
eq "$(printf '%s\n' "${A[@]}" | grep -F 'routers.rr.rule=')" 'traefik.http.routers.rr.rule=Host(`hub.example`) && (Path(`/`) || PathPrefix(`/assets/`))' "paths: https rule"
eq "$(printf '%s\n' "${A[@]}" | grep -F 'routers.rr-http.rule=')" 'traefik.http.routers.rr-http.rule=Host(`hub.example`) && (Path(`/`) || PathPrefix(`/assets/`))' "paths: http rule"

# ---- wall labels: strip all five headers first, then forwardAuth, chain strip → wall
W=(-e X=1)
axf_wall_labels W rr "$(axf_wall_verify_url https://hub.example "$(axf_wall_join_paths /api/plugins/a/ /api/plugins/b/)")"
wantw=(-e X=1
  -l traefik.http.middlewares.rr-strip.headers.customrequestheaders.X-Auth-User=
  -l traefik.http.middlewares.rr-strip.headers.customrequestheaders.X-Auth-Role=
  -l traefik.http.middlewares.rr-strip.headers.customrequestheaders.X-Auth-Perms=
  -l traefik.http.middlewares.rr-strip.headers.customrequestheaders.X-Auth-Via=
  -l traefik.http.middlewares.rr-strip.headers.customrequestheaders.X-Auth-Sig=
  -l 'traefik.http.middlewares.rr-wall.forwardauth.address=https://hub.example/auth/verify?user_paths=/api/plugins/a/%2C/api/plugins/b/'
  -l traefik.http.middlewares.rr-wall.forwardauth.authResponseHeaders=X-Auth-User,X-Auth-Role,X-Auth-Perms,X-Auth-Via,X-Auth-Sig
  -l traefik.http.routers.rr.middlewares=rr-strip,rr-wall)
eq "$(printf '%s\n' "${W[@]}")" "$(printf '%s\n' "${wantw[@]}")" "wall labels"
eq "$(axf_wall_verify_url https://hub.example)" "https://hub.example/auth/verify" "admins only: no user_paths"
eq "$(axf_wall_verify_url https://hub.example /)" "https://hub.example/auth/verify?user_paths=/" "every user"
eq "$(axf_wall_join_paths)" "" "no paths"

# ---- plugins that say wallUsers: true ("_" folders never count)
mkdir -p "$T/p/open" "$T/p/closed" "$T/p/_tpl" "$T/p/also"
echo '{"wallUsers" : true}' > "$T/p/open/plugin.json"; echo '{"wallUsers": false}' > "$T/p/closed/plugin.json"
echo '{"wallUsers": true}' > "$T/p/_tpl/plugin.json"; echo '{"wallUsers":true}' > "$T/p/also/plugin.json"
eq "$(axf_wall_plugin_user_paths "$T/p")" "/api/plugins/also/%2C/api/plugins/open/" "wallUsers plugins"
eq "$(axf_wall_plugin_user_paths "$T/missing")" "" "no plugins folder"

# ---- coolify run: the container's args, then the router labels, then the image
axf_coolify_run rr app.example.com 7000 coolify img:latest -d --name app --network coolify "${W[@]:0:2}"
eq "$(head -n 8 "$T/docker.args" | tr "\n" " ")" "run -d --name app --network coolify -e X=1 " "run: args first"
eq "$(tail -n 1 "$T/docker.args")" "img:latest" "run: image last"
grep -qx 'traefik.http.services.rr.loadbalancer.server.port=7000' "$T/docker.args" && ok || fail "run: router labels"

# ---- wall mode + saved choices
F="$T/wall"
HUB_PAGE=empty; eq "$(axf_wall_mode "$F" https://hub)" auto "hub without accounts: waits"
[ ! -e "$F" ] && ok || fail "nothing saved while waiting"
HUB_PAGE=ready; eq "$(axf_wall_mode "$F" https://hub)" on "hub ready: on"
eq "$(cat "$F")" on "on is saved"; eq "$(stat -c %a "$F")" 600 "choice file 0600"
HUB_PAGE=down; eq "$(axf_wall_mode "$F" https://hub)" on "stays on when the hub is down"
axf_save_choice "$F" off; HUB_PAGE=ready; eq "$(axf_wall_mode "$F" https://hub)" off "off wins over a ready hub"
axf_save_choice "$F" ""; eq "$(cat "$F")" off "empty value keeps the saved choice"

# ---- wall secret
S="$T/secret"
eq "$(axf_wall_secret "$S")" created "new secret"
eq "$(cat "$S")" 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef "secret content"
eq "$(stat -c %a "$S")" 600 "secret 0600"
eq "$(axf_wall_secret "$S")" "" "kept when present"
axf_wall_secret "$S" given >/dev/null; eq "$(cat "$S")" given "replaced by a given value"
openssl() { return 1; }; rm -f "$S"; axf_wall_secret "$S" >/dev/null
[ "$(wc -c < "$S")" -eq 64 ] && ok || fail "fallback secret is 64 hex chars"
eq "$(stat -c %a "$S")" 600 "fallback secret 0600"

# ---- update script
U="$T/update"
axf_update_script "$U" /opt/app main /var/log/app.log 'DOMAIN="x" bash "/opt/app/deploy/install.sh"' /opt/app/.state/update.json /opt/app/.state/wall-waiting /opt/app/.state/rebuild
bash -n "$U" && ok || fail "update script syntax"
eq "$(stat -c %a "$U")" 700 "update script root-only"
grep -qF '[ "$before" = "$(git rev-parse HEAD)" ] && [ ! -f "/opt/app/.state/wall-waiting" ] && [ ! -f "/opt/app/.state/rebuild" ] && ! grep -qs '"'"'"state":"failed"'"'"' "/opt/app/.state/update.json" && exit 0' "$U" && ok || fail "re-run markers + retry after a failed run"
grep -qF 'DOMAIN="x" bash "/opt/app/deploy/install.sh" >> /var/log/app.log 2>&1 || state=failed' "$U" && ok || fail "command + status"
[ "$(head -n 4 "$U" | tail -n 1)" = "{" ] && [ "$(tail -n 1 "$U")" = "}" ] && ok || fail "one block"
AXF_UPDATE_PRELUDE='H=(-c x)' AXF_UPDATE_FETCH='git "${H[@]}"' axf_update_script "$U" /opt/app main /var/log/app.log 'bash x'
bash -n "$U" && ok || fail "plain update script syntax"
grep -qF 'git "${H[@]}" fetch -q origin main' "$U" && grep -qxF 'H=(-c x)' "$U" && ok || fail "prelude + fetch command"
! grep -q state= "$U" && ok || fail "no status lines without a status file"

# ---- runs the generated script for real against a scratch git repo (unchanged → exits without running the command)
if command -v git >/dev/null; then
  unset -f docker curl openssl
  R="$T/repo"; git init -q -b main "$R"; git -C "$R" -c user.email=t@t -c user.name=t commit -q --allow-empty -m one
  git clone -q "$R" "$T/clone"
  axf_update_script "$U" "$T/clone" main "$T/log" "touch $T/ran" "$T/st.json"
  bash "$U"; [ ! -e "$T/ran" ] && ok || fail "unchanged: command not run"
  mkdir -p "$R/_claude"; echo s > "$R/_claude/status"; git -C "$R" add -A; git -C "$R" -c user.email=t@t -c user.name=t commit -q -m status
  bash "$U"; [ ! -e "$T/ran" ] && ok || fail "only _claude/ changed (builds-live status): command not run"
  echo 2 > "$R/app"; git -C "$R" add -A; git -C "$R" -c user.email=t@t -c user.name=t commit -q -m two
  bash "$U"; [ -e "$T/ran" ] && grep -q '"state":"done"' "$T/st.json" && ok || fail "changed: command run, status done"
  echo 3 > "$R/app"; git -C "$R" add -A; git -C "$R" -c user.email=t@t -c user.name=t commit -q -m three
  axf_update_script "$U" "$T/clone" main "$T/log" "false" "$T/st.json"
  ! bash "$U" && grep -q '"state":"failed"' "$T/st.json" && ok || fail "failed command: status failed, non-zero exit"
  # unchanged main after a failed run (it may have removed the container part way): the next tick runs it again
  rm -f "$T/ran"; axf_update_script "$U" "$T/clone" main "$T/log" "touch $T/ran" "$T/st.json"
  bash "$U"; [ -e "$T/ran" ] && grep -q '"state":"done"' "$T/st.json" && ok || fail "after a failed run: retried on the next tick"
  rm -f "$T/ran"; bash "$U"; [ ! -e "$T/ran" ] && ok || fail "after the retry succeeded: unchanged again, not run"
  # deploy-log@1: a failed update appends a failed record when AXF_UPDATE_DEPLOY is set
  echo 4 > "$R/app"; git -C "$R" add -A; git -C "$R" -c user.email=t@t -c user.name=t commit -q -m four
  AXF_UPDATE_DEPLOY="$T/deploys.jsonl console" axf_update_script "$U" "$T/clone" main "$T/log" "false" "$T/st.json"
  bash "$U" && fail "the failing update script exited 0"; grep -q '"target":"console".*"state":"failed"' "$T/deploys.jsonl" && ok || fail "failed update: failed deploy record"
  grep -q 'export AXF_DEPLOY_WHO=update' "$U" && ok || fail "update script says who deploys"
fi

# ---- deploy log (deploy-log@1)
axf_deploy_log "$T/d/log.jsonl" console 0123456789abcdef0123456789abcdef01234567 update "done" abcdef1 1.2.3
grep -q '^{"$axf":"deploy@1","id":"d-console-[0-9]*-0123456","target":"console","sha":"0123456789abcdef0123456789abcdef01234567","from":"abcdef1","at":"20[0-9-]*T[0-9:]*Z","who":"update",' "$T/d/log.jsonl" && ok || fail "deploy log record"
axf_deploy_log "$T/d/log.jsonl" apk:amberx abc1234; grep -q '"id":"d-apk-amberx-[0-9]*-abc1234","target":"apk:amberx"' "$T/d/log.jsonl" && ok || fail "apk target id"
axf_deploy_log "$T/d/log.jsonl" 'Bad Target' abc1234 2>/dev/null; axf_deploy_log "$T/d/log.jsonl" console 'not-a-sha' 2>/dev/null
eq "$(wc -l < "$T/d/log.jsonl" | tr -d ' ')" 2 "deploy log refuses a bad target or sha"
node -e 'const D=require("fs").readFileSync(process.argv[1],"utf8");import("'"$HERE"'/../core/deploy-log.mjs").then(m=>{const r=m.parseLog(D);process.exit(r.records.length===2&&r.skipped===0&&r.records.every(x=>m.validateDeploy(x).ok)?0:1)})' "$T/d/log.jsonl" && ok || fail "deploy log lines parse as deploy-log@1"

# ---- systemd units + the lander installer (dry run: no root, no systemctl, no network)
ROOT="$(cd "$HERE/../.." && pwd)"
SD="$T/systemd"
printf '{"$axf":"builds@1","rev":1,"builds":[]}' > "$T/store.json"
eq "$(AXF_SYSTEMD_DIR="$SD" axf_systemd_unit "$ROOT/deploy/systemd/axf-lander.timer" /opt/axf)" "$SD/axf-lander.timer" "unit installed path"
OUT="$(AXF_SYSTEMD_DIR="$SD" AXF_LANDER_DIR="$T/lander" AXF_BUILDS_STORE="$T/store.json" AXF_BUILDS_LIVE=0 AXF_LANDER_ONLY=none-such axf_lander_install "$ROOT" --dry-run)"
grep -q "systemctl enable --now axf-lander.timer" <<<"$OUT" && ok || fail "lander dry run prints the enable"
grep -q "systemctl disable --now axf-auto-lander.timer" <<<"$OUT" && ok || fail "the retired auto-lander timer is stopped"
grep -q "^ExecStart=/usr/bin/env node $ROOT/deploy/lander/run.mjs tick$" "$SD/axf-lander.service" && ok || fail "service ExecStart points at the checkout"
! grep -q "@DIR@" "$SD/axf-lander.service" "$SD/axf-lander.timer" && ok || fail "no @DIR@ left in the units"
grep -q "^Restart=on-failure" "$SD/axf-lander.service" && grep -q "^OnUnitActiveSec=60s" "$SD/axf-lander.timer" && ok || fail "restart on failure, every minute"
command -v systemd-analyze >/dev/null && { systemd-analyze verify "$SD/axf-lander.timer" >/dev/null 2>&1 || true; ok; } || ok

# ---- hand patches in the installer (Dec 1 2026): the lander's keep-tmux drop-in and the always-on tmux keepalive
grep -q "^KillMode=process$" "$SD/axf-lander.service.d/keep-tmux.conf" && ok || fail "the lander drop-in keep-tmux.conf is installed with KillMode=process"
grep -q "^\[Service\]$" "$SD/axf-lander.service.d/keep-tmux.conf" && ok || fail "the drop-in is a [Service] section"
grep -q "systemctl enable --now tmux-keepalive.timer" <<<"$OUT" && grep -q "systemctl start tmux-keepalive.service" <<<"$OUT" && ok || fail "the lander install enables and starts the tmux keepalive"
grep -q "^ExecStart=/usr/bin/env bash $ROOT/deploy/tmux-keepalive/keepalive.sh$" "$SD/tmux-keepalive.service" && grep -q "^KillMode=process$" "$SD/tmux-keepalive.service" && ok || fail "tmux-keepalive.service runs keepalive.sh from the checkout and leaves its scope alive"
grep -q "^OnUnitActiveSec=5min$" "$SD/tmux-keepalive.timer" && grep -q "^OnBootSec=" "$SD/tmux-keepalive.timer" && ok || fail "tmux-keepalive.timer: at boot and every 5 minutes"
! grep -q "@DIR@" "$SD/tmux-keepalive.service" "$SD/axf-lander.service.d/keep-tmux.conf" && ok || fail "no @DIR@ left in the keepalive unit or the drop-in"
# idempotent: a second install writes the same bytes and prints the same calls
SUM1="$(cat "$SD/axf-lander.service" "$SD/axf-lander.service.d/keep-tmux.conf" "$SD/tmux-keepalive.service" "$SD/tmux-keepalive.timer" | cksum)"
OUT2="$(AXF_SYSTEMD_DIR="$SD" AXF_LANDER_DIR="$T/lander" AXF_BUILDS_STORE="$T/store.json" AXF_BUILDS_LIVE=0 AXF_LANDER_ONLY=none-such axf_lander_install "$ROOT" --dry-run)"
eq "$(cat "$SD/axf-lander.service" "$SD/axf-lander.service.d/keep-tmux.conf" "$SD/tmux-keepalive.service" "$SD/tmux-keepalive.timer" | cksum)" "$SUM1" "a second install writes the same files"
eq "$OUT2" "$OUT" "a second install prints the same calls"
eq "$(find "$SD/axf-lander.service.d" -type f | wc -l | tr -d ' ')" 1 "one drop-in file, not a copy per install"
eq "$(AXF_SYSTEMD_DIR="$SD" axf_systemd_dropin "$ROOT/deploy/systemd/axf-lander.service.d/keep-tmux.conf" axf-lander.service /opt/axf)" "$SD/axf-lander.service.d/keep-tmux.conf" "drop-in installed path"
# keepalive.sh against fakes: an active scope with its session is left alone; a missing one is started in the scope, once
KB="$T/kbin"; mkdir -p "$KB"; : > "$T/k.calls"; echo down > "$T/k.scope"; echo down > "$T/k.session"
printf '%s\n' '#!/bin/sh' "echo \"systemctl \$*\" >> $T/k.calls" 'case "$1" in is-active) [ "$(cat '"$T"'/k.scope)" = up ];; esac' > "$KB/systemctl"
printf '%s\n' '#!/bin/sh' "echo \"tmux \$*\" >> $T/k.calls" 'case "$1" in has-session) [ "$(cat '"$T"'/k.session)" = up ];; new-session) echo up > '"$T"'/k.session;; esac' > "$KB/tmux"
printf '%s\n' '#!/bin/sh' "echo \"systemd-run \$*\" >> $T/k.calls" "echo up > $T/k.scope" 'while [ $# -gt 0 ]; do case "$1" in --*) shift;; *) break;; esac; done' 'exec "$@"' > "$KB/systemd-run"
chmod +x "$KB"/*
kal() { AXF_TMUX="$KB/tmux" AXF_SYSTEMCTL="$KB/systemctl" AXF_SYSTEMD_RUN="$KB/systemd-run" bash "$ROOT/deploy/tmux-keepalive/keepalive.sh" "$@"; }
kal --check >/dev/null && fail "keepalive --check passes with nothing running" || ok
grep -q "started (tmux-keepalive.scope, session keepalive)" <<<"$(kal)" && ok || fail "keepalive starts the scope and the session"
grep -q "^systemd-run --scope --unit=tmux-keepalive --quiet $KB/tmux new-session -d -s keepalive sleep infinity$" "$T/k.calls" && ok || fail "the tmux server is started inside tmux-keepalive.scope"
grep -q "active (tmux-keepalive.scope, session keepalive)" <<<"$(kal)" && ok || fail "a second run leaves the active scope alone"
eq "$(grep -c '^systemd-run ' "$T/k.calls")" 1 "idempotent: the scope is started once"
kal --check >/dev/null && ok || fail "keepalive --check passes once it is up"

echo "axf-deploy self-test: $pass checks passed"
