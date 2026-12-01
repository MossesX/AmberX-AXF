# Deploy helpers — `axf-deploy@1`

One copy of what every AXF server app on the VPS (Hostinger, Coolify, Traefik, axHub) repeats in its installer.
`axf-deploy.sh` defines bash functions only (no options set, nothing runs on source) and is safe under
`set -euo pipefail`. Harvested Oct 21 2026 from `deploy/install-console.sh` and an earlier app installer.

Used by: `deploy/install-console.sh` (the Dev Console), the `web-fastapi-wall` app template (baked into the app as
`src/axf/deploy/axf-deploy.sh`, sourced by its `deploy/install.sh`).

| Function | What it does |
| --- | --- |
| `axf_coolify_proxy_running` | 0 when `coolify-proxy` runs |
| `axf_coolify_network` | the proxy's Docker network (`coolify` when it's on it, else its first) |
| `axf_stop_container NAME` | `docker stop -t 15` (clean shutdown), then `rm -f` |
| `axf_router_labels ARR ROUTER DOMAIN PORT NET` | appends Traefik labels: enable, network, http→https redirect router, https router (letsencrypt), service port |
| `axf_https_redirect_labels ARR ROUTER DOMAIN` | just the http→https router |
| `axf_coolify_run ROUTER DOMAIN PORT NET IMAGE args…` | `docker run args… <router labels> IMAGE` (quiet) |
| `axf_save_choice FILE VALUE` | saves an installer switch (e.g. `AXF_WALL=off`) 0600; empty keeps the saved one |
| `axf_hub_can_sign_in HUB` | 0 when the hub's login page has a form and at least one account |
| `axf_wall_mode FILE HUB` | `off`, `on`, or waiting; saves `on` the first time the hub can sign someone in (then stays on) |
| `axf_wall_secret FILE [VALUE]` | ensures the 0600 shared wall secret (32 random bytes hex); prints `created` when new |
| `axf_wall_plugin_user_paths DIR` | `user_paths` for plugin@1 plugins with `"wallUsers": true` (`_` folders skipped) |
| `axf_wall_join_paths P…` | joins paths with `%2C` (kept out of Traefik's label list syntax) |
| `axf_wall_verify_url HUB [PATHS]` | `HUB/auth/verify[?user_paths=…]` (no paths = admins only, `/` = every signed-in user) |
| `axf_wall_labels ARR ROUTER VERIFY_URL` | strip middleware for all five `X-Auth-*` headers, forwardAuth to the hub, router chain strip → wall |
| `axf_update_script PATH DIR BRANCH LOG CMD [STATUS] [MARKER…]` | root-only (0700) auto-update script: pull, re-run CMD when HEAD moved or a marker exists; optional activity@1 status JSON. `AXF_UPDATE_PRELUDE` / `AXF_UPDATE_FETCH` for private repos |
| `axf_token_env_file FILE KEY [VALUE] [HUB_ENV] [SAVED]` | a root-only (0600) env file holding `KEY=<token>`, taken from the command line, the hub's `.env`, an older install or the file itself; prints where it came from, never the token |
| `axf_env_value FILE KEY` | reads one value from an env file (never sources it) |
| `axf_update_env_prelude FILE KEY…` | the `AXF_UPDATE_PRELUDE` lines that make an update script read `KEY…` from that env file at run time (only when no group or other user can read it) |
| `axf_cron_file NAME LINE…` | `/etc/cron.d/NAME` (0644) |

Array functions take the **name** of a bash array and append to it (nameref), so arguments are never word-split.

## Security rules kept from both copies

- The strip middleware runs **before** forwardAuth, so a client can never send its own `X-Auth-*`; the app still trusts
  those headers only with the hub's HMAC signature (`X-Auth-Sig`, 120 s, this host) and `*_TRUST_WALL=1`.
- The wall turns itself on only once the hub can sign someone in, and stays on (saved): a hub outage closes the app.
- Secret and switch files are written 0600 from the start (umask 077). The update script is 0700 and carries no token: it reads one from a 0600 env file at run time (below).

## No token in an installed script (Dec 1 2026)

An installed script never carries a token in its own text. The console's auto-update script
(`/usr/local/bin/axf-console-update`) used to have `GITHUB_TOKEN="ghp_…"` on its command line. Now:

- `deploy/install-console.sh` writes the token to `/etc/axf/console-update.env` (0600, root) with
  `axf_token_env_file`: from the command line, else the hub's `.env` (`~/hub/.env`), else what an older install saved.
- The update script reads it from that file when it runs (`axf_update_env_prelude`) and hands it to the installer
  through the environment. A file that others can read is not read, and the run says so.
- Nothing prints it: the installer reports only where the token came from.
- `bash framework/deploy/test.sh` greps everything the helpers install (scripts, cron files, units) for tokens, and
  proves the scan finds the old plain-text form.

## A whole installer

```bash
. "$DIR/src/axf/deploy/axf-deploy.sh"           # or framework/deploy/axf-deploy.sh inside this repo
axf_stop_container "$NAME"
COMMON=(-d --name "$NAME" --restart unless-stopped -e APP_TOKEN="$APP_TOKEN" -e PORT="$PORT")
if axf_coolify_proxy_running; then
  NET="$(axf_coolify_network)"; R=myapp; WALL_ARGS=()
  axf_save_choice "$STATE/wall" "${APP_WALL:-}"
  if [ "$(axf_wall_mode "$STATE/wall" "$HUB")" = on ]; then
    axf_wall_secret "$STATE/wall-secret" >/dev/null
    WALL_ARGS=(-e APP_TRUST_WALL=1 -e "APP_WALL_SECRET=$(cat "$STATE/wall-secret")")
    axf_wall_labels WALL_ARGS "$R" "$(axf_wall_verify_url "$HUB")"
  fi
  axf_coolify_run "$R" "$DOMAIN" "$PORT" "$NET" "$NAME:latest" "${COMMON[@]}" --network "$NET" "${WALL_ARGS[@]}"
fi
axf_update_script "/usr/local/bin/$NAME-update" "$DIR" main "/var/log/$NAME-update.log" "bash \"$DIR/deploy/install.sh\""
axf_cron_file "$NAME" "*/5 * * * * root /usr/local/bin/$NAME-update"
```

The full example is `framework/templates/web-fastapi-wall/deploy/install.sh`.

## Tests

- `bash framework/deploy/test.sh` — self-test (exact labels, wall modes, secret, update script run against a scratch
  git repo); `shellcheck -x framework/deploy/*.sh` (`pip install shellcheck-py`). Both run in CI (android.yml, engine job).
- `sudo bash deploy/dryrun/compare.sh [ref]` — runs `deploy/install-console.sh` at `ref` and as it is now against fake
  docker/git/curl in a private mount namespace (11 scenarios) and diffs every `docker` argument, the output and the
  files under `.axf-console`. Run it before changing the console installer or these helpers.
