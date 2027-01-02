#!/usr/bin/env bash
# One build step on a pod (runpod-step-runner@1). runner.mjs starts this script as the leader of a process group of
# its own and ends the whole group (and anything that left it) when the step ends, fails, is stopped or times out.
#
# It does what a step does on the VPS, in the same order:
#   fetch    bring the pod's mirror of the repo up to date (one lock per mirror, so steps side by side share it),
#            then a clone of the step's own from the mirror, on the step's branch (made off its base when new)
#   running  headless Claude Code with the brief on stdin, the same arguments the VPS launcher gives
#            (apps/devconsole/plugins/pipeline/host/launcher.py CLAUDE_ARGS), or AXF_STEP_CMD when the runner was
#            started with one (tests)
#   pushing  commit what is left uncommitted and push the step's branch back, as on the VPS
#
# Lines starting `::axf-` tell the runner where the step is; everything else is the step's log. No key is ever on a
# command line or in git's config: git asks askpass.sh, which reads the step's own environment.
set -euo pipefail
umask 002 # the mirror and its lock are shared by the slot users (group axf-steps); the step's own folder is 0700

say() { printf '::axf-%s\n' "$*"; }
: "${AXF_POD_STEP:?}" "${AXF_STEP_DIR:?}" "${AXF_REPO_URL:?}" "${AXF_MIRROR:?}" "${AXF_BRANCH:?}" "${AXF_BASE:?}" "${AXF_BRIEF_FILE:?}"

say phase fetch
mkdir -p "$(dirname "$AXF_MIRROR")"
(
  flock -w 600 9
  if [[ -d "$AXF_MIRROR/refs" ]]; then
    git -C "$AXF_MIRROR" fetch -q --prune origin
  else
    rm -rf "$AXF_MIRROR"
    git -c core.sharedRepository=group clone -q --mirror "$AXF_REPO_URL" "$AXF_MIRROR"
  fi
) 9>"$AXF_MIRROR.lock"

repo="$AXF_STEP_DIR/repo"
git clone -q --no-checkout "$AXF_MIRROR" "$repo"
cd "$repo"
git remote set-url origin "$AXF_REPO_URL"
git config user.name "${AXF_GIT_NAME:-AXF pod runner}"
git config user.email "${AXF_GIT_EMAIL:-axf-pod-runner@users.noreply.github.com}"
if git rev-parse -q --verify "refs/remotes/origin/$AXF_BRANCH" >/dev/null; then
  git checkout -q -B "$AXF_BRANCH" "refs/remotes/origin/$AXF_BRANCH"
  say branch existing
else
  git checkout -q -B "$AXF_BRANCH" "refs/remotes/origin/$AXF_BASE"
  say branch new
fi
start="$(git rev-parse HEAD)"
say start "$start"

say phase running
set +e
if [[ -n "${AXF_STEP_CMD:-}" ]]; then
  bash -c "$AXF_STEP_CMD" < "$AXF_BRIEF_FILE"
else
  claude -p --model "${AXF_MODEL_ID:?}" \
    --permission-mode acceptEdits --allowedTools Bash Edit Write MultiEdit Read Grep Glob \
    --settings '{"disableAllHooks":true}' \
    --output-format stream-json --verbose < "$AXF_BRIEF_FILE"
fi
code=$?
set -e
say exit "$code"
if [[ "$code" != 0 ]]; then exit "$code"; fi

say phase pushing
cd "$repo"
git add -A
if ! git diff --cached --quiet; then git commit -q -m "${AXF_COMMIT_MSG:-Step $AXF_POD_STEP}"; fi
head="$(git rev-parse HEAD)"
if [[ "$head" != "$start" ]] || ! git rev-parse -q --verify "refs/remotes/origin/$AXF_BRANCH" >/dev/null; then
  git push -q origin "HEAD:refs/heads/$AXF_BRANCH"
  say pushed yes
else
  say pushed no
fi
say commit "$head"
