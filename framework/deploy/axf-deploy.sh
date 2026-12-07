#!/usr/bin/env bash
# shellcheck disable=SC2016  # axf_update_script writes literal $… text into the script it generates
# AmberX AXF deploy helpers (axf-deploy@1): one copy of the pieces every AXF server app on Brett's VPS repeats.
# Source it from an installer (`set -euo pipefail` safe; defines functions only, runs nothing, sets no options):
#
#   . "$DIR/framework/deploy/axf-deploy.sh"      # or the copy an app ships (the web-fastapi-wall template does)
#
# What it covers (see framework/deploy/README.md for a whole installer):
#   - Coolify: is its Traefik proxy running, which Docker network it is on, stop/remove a container cleanly,
#     the `docker run` pattern on that network (HTTPS router + http→https redirect + service port labels)
#   - axHub's sign-in wall (axHub decision #77): Traefik labels that strip client-sent X-Auth-* headers and forwardAuth
#     every request to the hub (`/auth/verify?user_paths=…`), the saved on/off/auto choice, the "can the hub sign
#     someone in yet" probe, and the shared wall secret file (0600; copy it to the axHub app as AXHUB_WALL_SECRET)
#   - the auto-update script + cron file (pull a branch every 5 minutes, re-run the installer when it changed)
#
# Functions that build `docker run` arguments append to a bash array named by their first argument (nameref), so
# arguments are never word-split. All private locals start with `_axf` so they never shadow the caller's array.
#
# Security notes (kept from the copies this came from: deploy/install-console.sh and an earlier app installer):
#   - the strip middleware runs before forwardAuth, so a client can never send its own X-Auth-User/Role/Perms/Via/Sig;
#     the app still trusts those headers only when they carry the hub's signature (X-Auth-Sig, HMAC with the secret)
#   - the wall switches itself on only once the hub really can sign someone in (never locks you out on a fresh hub),
#     and once on it stays on (saved), so a hub outage closes the app instead of opening it
#   - secret and choice files are written 0600 from the start (umask 077), and re-chmodded if they already existed

# Bump when a function's behaviour or signature changes (apps that copy this file can check it).
# shellcheck disable=SC2034  # read by apps that source or copy this file
AXF_DEPLOY_VERSION="1"

# ---------------------------------------------------------------------------------------------------- Coolify

# axf_coolify_proxy_running → 0 when Coolify's Traefik container (coolify-proxy) is running.
axf_coolify_proxy_running() {
  docker ps --format '{{.Names}}' | grep -qx coolify-proxy
}

# axf_coolify_network → prints the Docker network Coolify's proxy is on ("coolify" when it is on that one, else its first).
axf_coolify_network() {
  local _axf_net
  _axf_net="$(docker inspect coolify-proxy --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' | tr ' ' '\n' | grep -x coolify || true)"
  _axf_net="${_axf_net:-$(docker inspect coolify-proxy --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' | head -n1)}"
  printf '%s\n' "$_axf_net"
}

# axf_stop_container NAME → clean shutdown first (15 s, so the app can tell a stop from a crash), then remove it.
axf_stop_container() {
  docker stop -t 15 "$1" >/dev/null 2>&1 || true
  docker rm -f "$1" >/dev/null 2>&1 || true
}

# axf_https_redirect_labels ARRAY ROUTER DOMAIN → appends the plain-http router that redirects to https.
axf_https_redirect_labels() {
  local -n _axf_out="$1"
  local _axf_r="$2" _axf_domain="$3"
  _axf_out+=(-l "traefik.http.routers.$_axf_r-http.rule=$(axf_router_rule "$_axf_domain")" -l "traefik.http.routers.$_axf_r-http.entrypoints=http"
    -l "traefik.http.routers.$_axf_r-http.middlewares=$_axf_r-https" -l "traefik.http.middlewares.$_axf_r-https.redirectscheme.scheme=https")
  [ -z "${AXF_ROUTER_PRIORITY:-}" ] || _axf_out+=(-l "traefik.http.routers.$_axf_r-http.priority=$AXF_ROUTER_PRIORITY")
}

# axf_router_rule DOMAIN → the Traefik rule: Host(`DOMAIN`), or, with AXF_ROUTER_PATHS set (a Traefik matcher such as
# "Path(`/`) || PathPrefix(`/assets/`)"), only those paths on that host. With AXF_ROUTER_PRIORITY the routers get that
# priority, so an app can take some paths of a host another container serves (the rest stays with it).
axf_router_rule() {
  if [ -n "${AXF_ROUTER_PATHS:-}" ]; then printf '%s\n' "Host(\`$1\`) && ($AXF_ROUTER_PATHS)"; else printf '%s\n' "Host(\`$1\`)"; fi
}

# axf_router_labels ARRAY ROUTER DOMAIN PORT NETWORK → appends Traefik's labels for https://DOMAIN → container PORT:
# enable + network, the http→https redirect router, the https router (letsencrypt) and the service port.
axf_router_labels() {
  local -n _axf_rl="$1"
  local _axf_r="$2" _axf_domain="$3" _axf_port="$4" _axf_net="$5"
  _axf_rl+=(-l traefik.enable=true -l "traefik.docker.network=$_axf_net")
  axf_https_redirect_labels "$1" "$_axf_r" "$_axf_domain"
  [ -z "${AXF_ROUTER_PRIORITY:-}" ] || _axf_rl+=(-l "traefik.http.routers.$_axf_r.priority=$AXF_ROUTER_PRIORITY")
  _axf_rl+=(-l "traefik.http.routers.$_axf_r.rule=$(axf_router_rule "$_axf_domain")" -l "traefik.http.routers.$_axf_r.entrypoints=https"
    -l "traefik.http.routers.$_axf_r.tls=true" -l "traefik.http.routers.$_axf_r.tls.certresolver=letsencrypt"
    -l "traefik.http.services.$_axf_r.loadbalancer.server.port=$_axf_port")
}

# axf_coolify_run ROUTER DOMAIN PORT NETWORK IMAGE [docker run args…]
#   = docker run <args…> <router labels> IMAGE, quietly. Pass the container's own args (-d --name … -e …), then
#   `--network NETWORK`, then any wall labels, in that order. Returns docker's status.
axf_coolify_run() {
  local _axf_r="$1" _axf_domain="$2" _axf_port="$3" _axf_net="$4" _axf_image="$5"
  shift 5
  local -a _axf_args=("$@")
  axf_router_labels _axf_args "$_axf_r" "$_axf_domain" "$_axf_port" "$_axf_net"
  docker run "${_axf_args[@]}" "$_axf_image" >/dev/null
}

# ---------------------------------------------------------------------------------------------------- the wall

# Headers axHub's /auth/verify answers with (and the only ones the app may trust, when signed).
AXF_WALL_HEADERS="X-Auth-User,X-Auth-Role,X-Auth-Perms,X-Auth-Via,X-Auth-Sig"

# axf_save_choice FILE VALUE → saves VALUE (a remembered installer switch such as AXF_WALL=off) 0600; empty = keep.
axf_save_choice() {
  [ -n "${2:-}" ] || return 0
  (umask 077; printf '%s\n' "$2" > "$1")
  chmod 600 "$1"
}

# axf_hub_can_sign_in HUB → 0 when HUB's login page has a form and at least one account (so walling can't lock out).
axf_hub_can_sign_in() {
  local _axf_login
  _axf_login="$(curl -fsS --max-time 10 "$1/auth/login" 2>/dev/null || true)"
  echo "$_axf_login" | grep -q 'action="/auth/login"' && ! echo "$_axf_login" | grep -q 'No accounts yet'
}

# axf_wall_mode FILE HUB → prints the wall mode: "off", "on", or anything else = waiting for the hub.
# Nothing saved = "auto". While not on, probes the hub; the first time it can sign someone in, "on" is saved for good.
axf_wall_mode() {
  local _axf_mode
  _axf_mode="$(cat "$1" 2>/dev/null || echo auto)"
  if [ "$_axf_mode" != "off" ] && [ "$_axf_mode" != "on" ] && axf_hub_can_sign_in "$2"; then
    _axf_mode=on
    axf_save_choice "$1" on
  fi
  printf '%s\n' "$_axf_mode"
}

# axf_wall_secret FILE [VALUE] → makes sure FILE holds the wall secret (0600). VALUE replaces it when given; an empty
# file gets 32 random bytes as hex. Prints "created" when it made a new one (the caller tells Brett to copy it to the
# axHub app as AXHUB_WALL_SECRET). Read it back with: "$(cat FILE)".
axf_wall_secret() {
  if [ -n "${2:-}" ]; then (umask 077; printf '%s' "$2" > "$1"); chmod 600 "$1"; fi
  if [ ! -s "$1" ]; then
    (umask 077; openssl rand -hex 32 2>/dev/null > "$1" || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$1")
    chmod 600 "$1"
    echo created
  fi
}

# axf_wall_join_paths PATH… → the paths joined for the user_paths query (%2C = ",", kept out of Traefik's label lists).
axf_wall_join_paths() {
  local _axf_p _axf_s=""
  for _axf_p in "$@"; do [ -n "$_axf_p" ] && _axf_s="$_axf_s$_axf_p%2C"; done
  printf '%s\n' "${_axf_s%\%2C}"
}

# axf_wall_plugin_user_paths PLUGINS_DIR → user_paths for plugin@1 plugins whose plugin.json says "wallUsers": true
# (open to every signed-in hub user; the plugin limits them): /api/plugins/<folder>/ each. "_" folders never count.
axf_wall_plugin_user_paths() {
  (cd "$1" 2>/dev/null && for f in */plugin.json; do
    d="${f%/plugin.json}"; case "$d" in _*) continue;; esac
    if grep -Eq '"wallUsers"[[:space:]]*:[[:space:]]*true' "$f"; then printf '/api/plugins/%s/%%2C' "$d"; fi; done; true) | sed 's/%2C$//'
}

# axf_wall_verify_url HUB [USER_PATHS] → the forwardAuth address. Without user_paths the hub lets only admins through;
# user_paths=/ lets every signed-in user reach the app (the app then decides per user, default-deny).
axf_wall_verify_url() {
  printf '%s\n' "$1/auth/verify${2:+?user_paths=$2}"
}

# axf_wall_labels ARRAY ROUTER VERIFY_URL → appends the wall: a headers middleware ROUTER-strip that blanks every
# X-Auth-* header a client sent, a forwardAuth middleware ROUTER-wall to VERIFY_URL that copies the hub's answer
# headers in, and ROUTER's middleware chain strip → wall (order matters: strip first).
axf_wall_labels() {
  local -n _axf_wl="$1"
  local _axf_r="$2" _axf_addr="$3" _axf_h
  local -a _axf_hs
  IFS=, read -ra _axf_hs <<< "$AXF_WALL_HEADERS"
  for _axf_h in "${_axf_hs[@]}"; do
    _axf_wl+=(-l "traefik.http.middlewares.$_axf_r-strip.headers.customrequestheaders.$_axf_h=")
  done
  _axf_wl+=(-l "traefik.http.middlewares.$_axf_r-wall.forwardauth.address=$_axf_addr"
    -l "traefik.http.middlewares.$_axf_r-wall.forwardauth.authResponseHeaders=$AXF_WALL_HEADERS"
    -l "traefik.http.routers.$_axf_r.middlewares=$_axf_r-strip,$_axf_r-wall")
}

# ---------------------------------------------------------------------------------------------------- deploy log

# axf_deploy_log LOGFILE TARGET SHA [WHO] [STATE] [FROM] [VERSION]
# Appends one deploy-log@1 record (framework/core/deploy-log.mjs) to LOGFILE: what went live where, and when. Every
# deploy script calls it once per target after the container / site is up (STATE done) or when it failed (STATE
# failed: logged, but a failed deploy never makes a feature live). Shapes only: target and sha are checked here,
# nothing else is interpreted. WHO defaults to $AXF_DEPLOY_WHO (the auto-update script sets "update"), else install.
axf_deploy_log() {
  local _f="$1" _t="$2" _sha="$3" _who="${4:-${AXF_DEPLOY_WHO:-install}}" _st="${5:-done}" _from="${6:-}" _ver="${7:-}"
  case "$_t" in ''|*[!a-z0-9:-]*) echo "[axf] deploy log: bad target '$_t'" >&2; return 0 ;; esac
  case "$_sha" in ''|*[!0-9a-f]*) echo "[axf] deploy log: bad sha for $_t" >&2; return 0 ;; esac
  case "$_st" in "done"|failed) ;; *) _st="done" ;; esac
  case "$_from" in *[!0-9a-f]*) _from="" ;; esac
  local _at _id _host
  _at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"; _host="$(hostname 2>/dev/null | tr -cd 'A-Za-z0-9._-')"
  _id="d-${_t/:/-}-$(date -u +%s)-${_sha:0:7}"
  _who="$(printf '%s' "$_who" | tr -cd 'A-Za-z0-9 ._:-' | cut -c1-120)"; _ver="$(printf '%s' "$_ver" | tr -cd 'A-Za-z0-9._+-' | cut -c1-60)"
  mkdir -p "$(dirname "$_f")"
  printf '{"$axf":"deploy@1","id":"%s","target":"%s","sha":"%s","from":"%s","at":"%s","who":"%s","host":"%s","kind":"deploy","state":"%s","version":"%s","note":"","guessed":false}\n' \
    "$_id" "$_t" "$_sha" "$_from" "$_at" "$_who" "$_host" "$_st" "$_ver" >> "$_f"
}

# ---------------------------------------------------------------------------------------------------- tokens in env files

# axf_env_value FILE KEY → prints KEY's value from an env file (lines `KEY=value`, the value optionally in single or
# double quotes; the last one wins). Prints nothing when FILE or KEY is not there. The file is read, never sourced.
axf_env_value() {
  [ -f "$1" ] || return 0
  local _axf_line
  _axf_line="$(grep -E "^[[:space:]]*(export[[:space:]]+)?$2=" "$1" 2>/dev/null | tail -n1 || true)"
  [ -n "$_axf_line" ] || return 0
  _axf_line="${_axf_line#*=}"
  _axf_line="${_axf_line%$'\r'}"
  case "$_axf_line" in
    \"*\") _axf_line="${_axf_line#\"}"; _axf_line="${_axf_line%\"}" ;;
    \'*\') _axf_line="${_axf_line#\'}"; _axf_line="${_axf_line%\'}" ;;
  esac
  printf '%s' "$_axf_line"
}

# axf_token_env_file FILE KEY [VALUE] [HUB_ENV] [SAVED] → makes FILE a root-only (0600) env file holding KEY=<token>, so
# no installed script has to carry the token in its own text. The token is, in this order: VALUE (given on the command
# line), KEY's value in HUB_ENV (the hub's .env), SAVED (what an older install kept elsewhere), or what FILE already
# holds. Prints where it came from: arg | hub | saved | kept | none. Never prints the token. With none, FILE is still
# written (empty value) so the reader finds it.
axf_token_env_file() {
  local _axf_file="$1" _axf_key="$2" _axf_val="${3:-}" _axf_hub="${4:-}" _axf_saved="${5:-}" _axf_from=arg
  if [ -z "$_axf_val" ] && [ -n "$_axf_hub" ]; then _axf_val="$(axf_env_value "$_axf_hub" "$_axf_key")"; _axf_from=hub; fi
  if [ -z "$_axf_val" ]; then _axf_val="$_axf_saved"; _axf_from=saved; fi
  if [ -z "$_axf_val" ]; then _axf_val="$(axf_env_value "$_axf_file" "$_axf_key")"; _axf_from=kept; fi
  [ -n "$_axf_val" ] || _axf_from=none
  mkdir -p "$(dirname "$_axf_file")"
  (umask 077; printf '# Written by framework/deploy/axf-deploy.sh (axf_token_env_file). Root only (0600): read by the update script, never copied into it.\n%s=%s\n' "$_axf_key" "$_axf_val" > "$_axf_file.tmp")
  chmod 600 "$_axf_file.tmp"
  mv -f "$_axf_file.tmp" "$_axf_file"
  printf '%s\n' "$_axf_from"
}

# axf_update_env_prelude FILE KEY… → prints the shell lines an update script runs to take KEY… from FILE into its
# environment (use as AXF_UPDATE_PRELUDE). The file is read line by line, never sourced, and only when it is a regular
# file no group or other user can read; a missing file is not an error (the installer then runs without the token).
# The generated lines carry the file's path and the key names, never a value.
axf_update_env_prelude() {
  local _axf_file="$1" _axf_k; shift
  printf '%s\n' "# Tokens are read from a root-only env file at run time; none is written in this script."
  printf '%s\n' "_axf_env=\"$_axf_file\""
  printf '%s\n' 'if [ -f "$_axf_env" ] && [ -z "$(find "$_axf_env" -maxdepth 0 -perm /077 2>/dev/null)" ]; then'
  for _axf_k in "$@"; do
    printf '%s\n' "  _axf_v=\"\$(grep -E '^$_axf_k=' \"\$_axf_env\" | tail -n1 | cut -d= -f2-)\"; [ -n \"\$_axf_v\" ] && export $_axf_k=\"\$_axf_v\""
  done
  printf '%s\n' 'elif [ -e "$_axf_env" ]; then echo "update: $_axf_env is readable by others: not read (chmod 600 it)" >&2; fi' 'unset _axf_v _axf_env'
}

# ---------------------------------------------------------------------------------------------------- auto-update

# axf_update_script PATH DIR BRANCH LOG COMMAND [STATUS_FILE] [RERUN_MARKER…]
# Writes the auto-update script (root only, 0700): pull BRANCH in DIR; when HEAD moved, or any RERUN_MARKER file
# exists (e.g. "the wall is waiting for the hub"), run COMMAND (a shell command line, embedded as given, usually
# `VAR="…" bash "$DIR/deploy/install.sh"`) with its output appended to LOG. With STATUS_FILE it also writes
# activity@1-style progress JSON there ({"state":"building"|"done"|"failed","from","to","startedAt","finishedAt"};
# no secrets). The whole script is one { … } block, so bash has read all of it before COMMAND rewrites the file.
# Optional, read when called: AXF_UPDATE_DEPLOY = "LOGFILE TARGET": a failed run appends a failed deploy-log@1 record
# (needs STATUS_FILE); AXF_UPDATE_FETCH = the git command used for the fetch (default `git`; e.g. a private repo:
# `git "${H[@]}"`), AXF_UPDATE_PRELUDE = shell lines run right after `cd DIR` (e.g. building that H array),
# AXF_UPDATE_BEFORE_PULL = shell lines run after the fetch and before the pull: a gate. Setting _axf_pull=0 there leaves
# the checkout where it is on this run (e.g. main is checked before it is pulled: its head's CI run is not green); the
# lines must not fail (set -e is on);
# AXF_UPDATE_AFTER_PULL = shell lines run right after the pull on every run, before the "unchanged" exits (e.g. a hook
# that restarts long-running processes whose code the pull changed; it must not fail: end it with `|| true`).
# The script is root-only (0700): COMMAND may carry a token the installer passes on to itself.
axf_update_script() {
  local _axf_path="$1" _axf_dir="$2" _axf_branch="$3" _axf_log="$4" _axf_cmd="$5" _axf_st="${6:-}"
  shift 5; [ "$#" -gt 0 ] && shift
  local _axf_cond='[ "$before" = "$(git rev-parse HEAD)" ]' _axf_data='git diff --quiet "$before" HEAD -- . '"'"':(exclude)_claude'"'"'' _axf_m
  for _axf_m in "$@"; do _axf_cond="$_axf_cond && [ ! -f \"$_axf_m\" ]"; _axf_data="$_axf_data && [ ! -f \"$_axf_m\" ]"; done
  # A run that failed part way (it may already have removed the old container) is retried on the next tick even when
  # main hasn't moved; before Nov 4 2026 the next tick saw "unchanged" and the app stayed down until the next merge.
  [ -n "$_axf_st" ] && { _axf_cond="$_axf_cond && ! grep -qs '\"state\":\"failed\"' \"$_axf_st\""; _axf_data="$_axf_data && ! grep -qs '\"state\":\"failed\"' \"$_axf_st\""; }
  {
    printf '%s\n' '#!/usr/bin/env bash' \
      '# Written by framework/deploy/axf-deploy.sh (axf_update_script). One block, so bash reads it all before running:' \
      '# the installer rewrites this file while it runs.' \
      '{' 'set -e' "cd \"$_axf_dir\"" 'export AXF_DEPLOY_WHO=update  # deploy-log@1: the installer it runs logs the deploy as an update'
    [ -n "${AXF_UPDATE_PRELUDE:-}" ] && printf '%s\n' "$AXF_UPDATE_PRELUDE"
    # fetch, then the gate (it may set _axf_pull=0: BRANCH is fetched but not pulled on this run), then the pull
    printf '%s\n' \
      "before=\$(git rev-parse HEAD); _axf_pull=1; ${AXF_UPDATE_FETCH:-git} fetch -q origin $_axf_branch || _axf_pull=0"
    [ -n "${AXF_UPDATE_BEFORE_PULL:-}" ] && printf '%s\n' "$AXF_UPDATE_BEFORE_PULL"
    printf '%s\n' \
      "[ \"\$_axf_pull\" = 1 ] && git reset -q --hard origin/$_axf_branch"
    [ -n "${AXF_UPDATE_AFTER_PULL:-}" ] && printf '%s\n' "$AXF_UPDATE_AFTER_PULL"
    printf '%s\n' \
      "$_axf_cond && exit 0  # unchanged (and no marker asks for a re-run)" \
      "$_axf_data && exit 0  # only _claude/ changed (builds-live status commits): the checkout is current, nothing to rebuild"
    if [ -n "$_axf_st" ]; then
      printf '%s\n' '# Progress for the app'"'"'s Activity banner (activity@1, source "update"). No secrets in it.' \
        "st=\"$_axf_st\"; after=\$(git rev-parse HEAD); t0=\$(date +%s)" \
        "printf '{\"state\":\"building\",\"from\":\"%s\",\"to\":\"%s\",\"startedAt\":%s}\\n' \"\$before\" \"\$after\" \"\$t0\" > \"\$st.tmp\" && mv -f \"\$st.tmp\" \"\$st\"" \
        'state=done' \
        "$_axf_cmd >> $_axf_log 2>&1 || state=failed" \
        "${AXF_UPDATE_DEPLOY:+[ \"\$state\" = failed ] && printf '{\"\$axf\":\"deploy@1\",\"target\":\"%s\",\"sha\":\"%s\",\"from\":\"%s\",\"at\":\"%s\",\"who\":\"update\",\"kind\":\"deploy\",\"state\":\"failed\"}\\n' \"${AXF_UPDATE_DEPLOY#* }\" \"\$after\" \"\$before\" \"\$(date -u +%Y-%m-%dT%H:%M:%SZ)\" >> \"${AXF_UPDATE_DEPLOY%% *}\" || true  # deploy-log@1: a failed update is logged (never makes anything live)}" \
        "printf '{\"state\":\"%s\",\"from\":\"%s\",\"to\":\"%s\",\"startedAt\":%s,\"finishedAt\":%s}\\n' \"\$state\" \"\$before\" \"\$after\" \"\$t0\" \"\$(date +%s)\" > \"\$st.tmp\" && mv -f \"\$st.tmp\" \"\$st\"" \
        '[ "$state" = done ]'
    else
      printf '%s\n' "$_axf_cmd >> $_axf_log 2>&1"
    fi
    printf '%s\n' 'exit' '}'
  } > "$_axf_path"
  chmod 700 "$_axf_path"
}

# axf_update_main_gate DIR BRANCH LOG → the AXF_UPDATE_BEFORE_PULL lines that check main before it is pulled (main-hold@1).
# When BRANCH moved, DIR/framework/cli/main-hold.mjs is asked `blocks pulling --sha <the commit just fetched>`. Exit 4
# (held: the CI run on that commit is not green, or main is on hold) = nothing is pulled on this run and the reason is
# appended to LOG. Any other answer (no main-hold in the checkout, a check that breaks or times out) pulls as before:
# a broken gate must never lock a host out of the commit that fixes it. AXF_UPDATE_MAIN_GATE=off at run time skips it.
axf_update_main_gate() {
  local _axf_d="$1" _axf_b="$2" _axf_l="$3"
  printf '%s\n' \
    "if [ \"\$_axf_pull\" = 1 ] && [ \"\${AXF_UPDATE_MAIN_GATE:-on}\" != off ] && [ -f \"$_axf_d/framework/cli/main-hold.mjs\" ] && [ \"\$(git rev-parse origin/$_axf_b)\" != \"\$before\" ]; then" \
    "  _axf_rc=0; _axf_why=\"\$(timeout 120 node \"$_axf_d/framework/cli/main-hold.mjs\" blocks pulling --build host-update --sha \"\$(git rev-parse origin/$_axf_b)\" 2>/dev/null)\" || _axf_rc=\$?" \
    "  if [ \"\$_axf_rc\" = 4 ]; then _axf_pull=0; echo \"[axf] \$(date -u +%Y-%m-%dT%H:%M:%SZ) update: $_axf_b (\$(git rev-parse --short origin/$_axf_b)) is not pulled: \$_axf_why\" >> \"$_axf_l\"; fi" \
    "fi; unset _axf_rc _axf_why"
}

# axf_cron_file NAME LINE… → /etc/cron.d/NAME with one cron line per argument (0644, as cron requires).
# Example: axf_cron_file my-app "*/5 * * * * root /usr/local/bin/my-app-update"
axf_cron_file() {
  local _axf_name="$1"; shift
  printf '%s\n' "$@" > "/etc/cron.d/$_axf_name"
  chmod 644 "/etc/cron.d/$_axf_name"
}

# ---------------------------------------------------------------------------------------------------- systemd units

# axf_systemd_unit SRC DIR → installs the unit file SRC into $AXF_SYSTEMD_DIR (default /etc/systemd/system) with every
# @DIR@ replaced by DIR (0644). Prints the installed path. Does not reload or enable anything.
axf_systemd_unit() {
  local _axf_src="$1" _axf_dir="$2" _axf_to="${AXF_SYSTEMD_DIR:-/etc/systemd/system}"
  [ -f "$_axf_src" ] || { echo "axf_systemd_unit: no unit file $_axf_src" >&2; return 1; }
  mkdir -p "$_axf_to"
  sed "s|@DIR@|$_axf_dir|g" "$_axf_src" > "$_axf_to/$(basename "$_axf_src")"
  chmod 644 "$_axf_to/$(basename "$_axf_src")"
  printf '%s\n' "$_axf_to/$(basename "$_axf_src")"
}

# axf_systemd_dropin SRC UNIT DIR → installs the drop-in file SRC as $AXF_SYSTEMD_DIR/UNIT.d/<its name> with every @DIR@
# replaced by DIR (0644). Prints the installed path. Idempotent (same bytes every time); reloads nothing.
axf_systemd_dropin() {
  local _axf_src="$1" _axf_unit="$2" _axf_dir="$3" _axf_to="${AXF_SYSTEMD_DIR:-/etc/systemd/system}/$2.d"
  [ -f "$_axf_src" ] || { echo "axf_systemd_dropin: no drop-in file $_axf_src" >&2; return 1; }
  mkdir -p "$_axf_to"
  sed "s|@DIR@|$_axf_dir|g" "$_axf_src" > "$_axf_to/$(basename "$_axf_src")"
  chmod 644 "$_axf_to/$(basename "$_axf_src")"
  printf '%s\n' "$_axf_to/$(basename "$_axf_src")"
}

# axf_tmux_keepalive_install DIR [--dry-run] → the always-on tmux server (deploy/tmux-keepalive): installs
# tmux-keepalive.{service,timer}, enables the timer and runs the service once, so tmux-keepalive.scope is up with its
# idle `keepalive` session and no service's cgroup kill takes the build sessions with it. Idempotent: an active scope is
# left alone (keepalive.sh). --dry-run (or AXF_DEPLOY_DRY=1) writes the units to $AXF_SYSTEMD_DIR and prints the
# systemctl calls instead of running them.
axf_tmux_keepalive_install() {
  local _axf_dir="$1" _axf_dry="${AXF_DEPLOY_DRY:-}"
  [ "${2:-}" = "--dry-run" ] && _axf_dry=1
  [ -f "$_axf_dir/deploy/tmux-keepalive/keepalive.sh" ] || { echo "axf_tmux_keepalive_install: $_axf_dir has no deploy/tmux-keepalive" >&2; return 1; }
  axf_systemd_unit "$_axf_dir/deploy/tmux-keepalive/tmux-keepalive.service" "$_axf_dir" >/dev/null
  axf_systemd_unit "$_axf_dir/deploy/tmux-keepalive/tmux-keepalive.timer" "$_axf_dir" >/dev/null
  if [ -n "$_axf_dry" ]; then
    echo "systemctl daemon-reload"
    echo "systemctl enable --now tmux-keepalive.timer"
    echo "systemctl start tmux-keepalive.service"
    return
  fi
  systemctl daemon-reload
  systemctl enable --now tmux-keepalive.timer
  systemctl start tmux-keepalive.service || echo "tmux keepalive: the service did not start (bash $_axf_dir/deploy/tmux-keepalive/keepalive.sh says why)" >&2
}

# axf_lander_install DIR [--dry-run] → the lander (lander@1, deploy/lander/run.mjs) as a systemd service + timer: checks
# that the fix-PR parts are in the checkout (fix-pr.mjs, fix-brief.md: fix-pr@1; its fix sessions need no entry
# anywhere: the VPS watchdog reads the builds store and a session belongs to its fix build's record), installs
# deploy/systemd/axf-lander.{service,timer} from DIR with its drop-in axf-lander.service.d/keep-tmux.conf
# (KillMode=process) and the always-on tmux keepalive (axf_tmux_keepalive_install), reloads systemd and enables the
# timer (every minute). Idempotent: the same files and the same calls on every deploy. The retired
# auto-lander@1 timer (axf-auto-lander) is stopped and its units removed, so a deploy never runs two landers.
# --dry-run (or AXF_DEPLOY_DRY=1): writes the units to $AXF_SYSTEMD_DIR, runs one `run.mjs tick --dry-run` against
# $AXF_LANDER_DIR (AXF_LANDER_ONLY=<build> limits it to one build) and prints the systemctl calls instead of running them.
axf_lander_install() {
  local _axf_dir="$1" _axf_dry="${AXF_DEPLOY_DRY:-}" _axf_sd="${AXF_SYSTEMD_DIR:-/etc/systemd/system}"
  [ "${2:-}" = "--dry-run" ] && _axf_dry=1
  [ -f "$_axf_dir/deploy/lander/run.mjs" ] || { echo "axf_lander_install: $_axf_dir has no deploy/lander" >&2; return 1; }
  # fix-pr@1 (Brett, Nov 30 2026: red CI is fixed by its own PR off main): the lander opens fix builds itself, so what it
  # needs for that has to be in place before the timer runs: the seam, the fix brief's template and the fix session
  local _axf_f
  for _axf_f in deploy/lander/fix-pr.mjs deploy/lander/fix-brief.md deploy/lander/fix-session.mjs framework/core/fix-pr.mjs; do
    [ -f "$_axf_dir/$_axf_f" ] || { echo "axf_lander_install: $_axf_dir has no $_axf_f (fix-pr@1: a red CI could not get its fix PR)" >&2; return 1; }
  done
  axf_systemd_unit "$_axf_dir/deploy/systemd/axf-lander.service" "$_axf_dir" >/dev/null
  axf_systemd_unit "$_axf_dir/deploy/systemd/axf-lander.timer" "$_axf_dir" >/dev/null
  # keep-tmux.conf (KillMode=process): the tick's cgroup kill must not take the tmux sessions it started (Nov 30 2026)
  axf_systemd_dropin "$_axf_dir/deploy/systemd/axf-lander.service.d/keep-tmux.conf" axf-lander.service "$_axf_dir" >/dev/null
  # the always-on tmux server in its own scope: the lander is never the first tmux user
  axf_tmux_keepalive_install "$_axf_dir" ${_axf_dry:+--dry-run} || echo "tmux keepalive: not installed (see above)" >&2
  if [ -n "$_axf_dry" ]; then
    echo "systemctl disable --now axf-auto-lander.timer"
    echo "systemctl daemon-reload"
    echo "systemctl enable --now axf-lander.timer"
    (cd "$_axf_dir" && node deploy/lander/run.mjs tick --dry-run --json ${AXF_LANDER_ONLY:+--only "$AXF_LANDER_ONLY"} >/dev/null)
    return
  fi
  systemctl disable --now axf-auto-lander.timer axf-auto-lander.service >/dev/null 2>&1 || true
  rm -f "$_axf_sd/axf-auto-lander.service" "$_axf_sd/axf-auto-lander.timer"
  touch /var/log/axf-lander.log
  systemctl daemon-reload
  systemctl enable --now axf-lander.timer
}

