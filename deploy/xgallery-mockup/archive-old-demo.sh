#!/usr/bin/env bash
# Archives the old AmberX demo (everything demo.amberxai.com serves from /opt/axp-demo/html)
# into the private GitHub repo MossesX/axp-demo-archive before the X Gallery mockup replaces it.
#
#   bash deploy/xgallery-mockup/archive-old-demo.sh            (root on the VPS; safe to run again)
#
# Steps: make sure the repo exists and is private (broker `repo create`; if the GitHub App has no
# user authorization yet, the broker's fallback token creates it through the API), mirror the source
# into a clone, commit and push when anything changed, then clone the pushed branch fresh and check
# the file count and every SHA-256 against the source. Exits non-zero on any mismatch.
#
# No secrets here: tokens come from framework/cli/github-token.mjs at run time, reach curl on stdin
# and git through its configured credential helper, and never land in argv, files or output.
#
# Env overrides: SRC (default /opt/axp-demo/html), REPO_NAME (axp-demo-archive), OWNER (MossesX), BRANCH (main).
set -euo pipefail

SRC="${SRC:-/opt/axp-demo/html}"
REPO_NAME="${REPO_NAME:-axp-demo-archive}"
OWNER="${OWNER:-MossesX}"
BRANCH="${BRANCH:-main}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BROKER="$ROOT/framework/cli/github-token.mjs"
REMOTE="https://github.com/$OWNER/$REPO_NAME.git"
API="https://api.github.com"
DESC="Archive of the old AmberX demo served at demo.amberxai.com (/opt/axp-demo/html), kept before the X Gallery mockup replaced it."

log() { printf '[archive-old-demo] %s\n' "$*"; }
die() { printf '[archive-old-demo] ERROR: %s\n' "$*" >&2; exit 1; }

[ -d "$SRC" ] || die "source folder $SRC not found"
[ -f "$BROKER" ] || die "token broker $BROKER not found"
for t in git node curl rsync sha256sum; do command -v "$t" >/dev/null || die "$t is missing"; done
[ -z "$(find "$SRC" -type l -print -quit)" ] || die "$SRC contains symlinks; archive them by hand"

# curl against the GitHub API with the broker token passed on stdin (never in argv).
gh_api() { # method path [json-body-file]
  local method="$1" path="$2" body="${3:-}"
  local args=(-sS -X "$method" -H @- -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" -o "$WORK/api.json" -w '%{http_code}')
  [ -n "$body" ] && args+=(-H "Content-Type: application/json" --data-binary "@$body")
  node "$BROKER" token | sed 's/^/Authorization: Bearer /' | curl "${args[@]}" "$API$path"
}

WORK="$(mktemp -d /tmp/axp-demo-archive.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

# 1. The repo: create it private, or confirm the existing one is private.
log "ensuring $OWNER/$REPO_NAME exists (private)"
if out="$(node "$BROKER" repo create "$REPO_NAME" --description "$DESC" 2>&1)"; then
  log "broker: $out"
else
  log "broker repo create unavailable (${out}); using the broker's fallback token"
  code="$(gh_api GET "/repos/$OWNER/$REPO_NAME")"
  if [ "$code" = 404 ]; then
    node -e 'process.stdout.write(JSON.stringify({ name: process.argv[1], description: process.argv[2], private: true, auto_init: false }))' "$REPO_NAME" "$DESC" > "$WORK/create.json"
    code="$(gh_api POST /user/repos "$WORK/create.json")"
    [ "$code" = 201 ] || die "repo create failed (HTTP $code): $(node -e 'try{console.log(require(process.argv[1]).message)}catch{}' "$WORK/api.json"). Either authorize the GitHub App (console: Settings > Plugins > GitHub > Authorize) or create the empty private repo $OWNER/$REPO_NAME by hand, then run this again."
    log "created $OWNER/$REPO_NAME"
  elif [ "$code" != 200 ]; then
    die "repo lookup failed (HTTP $code)"
  fi
fi
code="$(gh_api GET "/repos/$OWNER/$REPO_NAME")"
[ "$code" = 200 ] || die "repo $OWNER/$REPO_NAME not reachable (HTTP $code)"
priv="$(node -e 'console.log(require(process.argv[1]).private === true)' "$WORK/api.json")"
[ "$priv" = true ] || die "$OWNER/$REPO_NAME is NOT private; refusing to push"
log "repo is private"

# 2. Mirror the source into a clone of the repo (empty on the first run).
CLONE="$WORK/clone"
if git ls-remote --exit-code --heads "$REMOTE" "$BRANCH" >/dev/null 2>&1; then
  git clone -q --branch "$BRANCH" "$REMOTE" "$CLONE"
else
  git init -q -b "$BRANCH" "$CLONE"
  git -C "$CLONE" remote add origin "$REMOTE"
fi
git -C "$CLONE" config user.name >/dev/null || git -C "$CLONE" config user.name "AXF archive"
git -C "$CLONE" config user.email >/dev/null || git -C "$CLONE" config user.email "archive@localhost"
git -C "$CLONE" config core.autocrlf false
rsync -a --delete --exclude '/.git' --exclude '/.gitattributes' "$SRC/" "$CLONE/"
# Store every byte as-is (no eol or filter rewriting).
printf '* -text -diff\n' > "$CLONE/.gitattributes"
git -C "$CLONE" add -A
if git -C "$CLONE" diff --cached --quiet && git -C "$CLONE" rev-parse -q --verify HEAD >/dev/null; then
  log "no changes since the last archive"
else
  n="$(find "$SRC" -type f | wc -l)"
  git -C "$CLONE" commit -q -m "Archive $SRC ($n files) from $(hostname) on $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  log "committed $(git -C "$CLONE" rev-parse --short HEAD)"
fi
git -C "$CLONE" push -q origin "HEAD:refs/heads/$BRANCH"
local_head="$(git -C "$CLONE" rev-parse HEAD)"
remote_head="$(git ls-remote "$REMOTE" "refs/heads/$BRANCH" | cut -f1)"
[ "$local_head" = "$remote_head" ] || die "remote $BRANCH is $remote_head, expected $local_head"
log "pushed $BRANCH at ${local_head:0:12}"

# 3. Verify: fresh clone of what GitHub has vs the source, file count and SHA-256 per file.
VERIFY="$WORK/verify"
git clone -q --branch "$BRANCH" "$REMOTE" "$VERIFY"
manifest() { (cd "$1" && find . -path ./.git -prune -o -path ./.gitattributes -prune -o -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum); }
manifest "$SRC" > "$WORK/src.sha"
manifest "$VERIFY" > "$WORK/pushed.sha"
src_n="$(wc -l < "$WORK/src.sha")"; pushed_n="$(wc -l < "$WORK/pushed.sha")"
if ! diff -u "$WORK/src.sha" "$WORK/pushed.sha" >&2; then
  die "pushed archive differs from $SRC (source $src_n files, pushed $pushed_n)"
fi
[ "$src_n" -gt 0 ] || die "source has no files"
log "verified: $pushed_n files, all SHA-256 match $SRC"
log "done: https://github.com/$OWNER/$REPO_NAME (private)"
