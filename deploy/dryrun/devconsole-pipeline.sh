#!/usr/bin/env bash
# The new console's pipeline (apps/devconsole/plugins/pipeline): its plugin's own tests and its host's end-to-end
# test, in one run. Nothing on this machine is changed: the console is in memory, the repo a scratch one, the
# launcher and gh are stand-ins, and no run of this host is touched.
#
#   bash deploy/dryrun/devconsole-pipeline.sh
#
# 1. the plugin, on the Dev Console's own host parts with the real Build Studio beside it (pipeline.test.ts)
# 2. the host: the real passes (drive.py, host/) against that same Build Studio through `POST /api/shell/run`,
#    a scratch git repo with its own origin, the rules door's reader (test.py)
#
# Why it is here: the installer puts the pipeline's driver on the host (its cron line, deploy/install-devconsole.sh),
# so the installer's dry run (deploy/dryrun/devconsole.sh, which CI runs) ends by proving that what the line runs
# works. framework/cli/ci-checks.mjs does not list these two tests by themselves yet.
# DEVCONSOLE_DRYRUN_PIPELINE=off skips it there.
set -euo pipefail
DIR="$(cd "$(dirname "$0")/../.." && pwd)"
P="$DIR/apps/devconsole/plugins/pipeline"
for tool in node npx python3 git; do
  command -v "$tool" >/dev/null 2>&1 || { echo "  ✗ the pipeline's tests need $tool, which is not here" >&2; exit 1; }
done
[ -f "$P/drive.py" ] && [ -f "$P/plugin.json" ] || { echo "  ✗ the Pipeline plugin is not in this checkout ($P)" >&2; exit 1; }
cd "$DIR"
npx -y tsx "$P/pipeline.test.ts"
python3 "$P/test.py"
echo "✓ the new console's pipeline: its plugin and its host, end to end"
