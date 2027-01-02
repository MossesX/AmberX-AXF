#!/usr/bin/env bash
# The build pod's start (runpod-step-runner@1): a quick repo fetch, then the runner.
#
# The image is the tools and this runner only; the repo is fetched here when the pod starts. AXF_REPO_URL (set on the
# pod by the pipeline, no sign-in in it) is fetched into the pod's mirror with no key at all, so a public repo is ready
# before the first step comes. A private one answers "no" at once (git never prompts here) and is fetched by the first
# step, with that step's own key. Every step after that only fetches what changed.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${AXF_POD_WORK:=/work}"
export AXF_POD_WORK
mkdir -p "$AXF_POD_WORK/steps" "$AXF_POD_WORK/mirrors"
if getent group axf-steps >/dev/null 2>&1; then
  chgrp axf-steps "$AXF_POD_WORK/mirrors" && chmod 2775 "$AXF_POD_WORK/mirrors"
  chmod 711 "$AXF_POD_WORK/steps"
fi
if [[ -n "${AXF_REPO_URL:-}" ]]; then
  timeout 300 node "$HERE/runner.mjs" warm "$AXF_REPO_URL" \
    && echo "start: the repo's mirror is ready" \
    || echo "start: the repo needs a key to fetch; the first step fetches it with its own"
fi
exec node "$HERE/runner.mjs" serve
