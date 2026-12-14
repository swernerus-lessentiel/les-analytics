#!/bin/bash
# Run `asc-sync sync` (with the Sales and Reports key: ~/.appstoreconnect/reports.env, or the file
# named by ASC_KEY_FILE). Used by the daily launchd job (scripts/schedule.sh), and can be run by
# hand: sync/appstore-connect/scripts/sync.sh [sync options]
set -euo pipefail
cd "$(dirname "$0")/.."
# Node 22 or later. launchd starts jobs with a minimal PATH: use nvm's default Node if nvm is
# installed, else Node from Homebrew or /usr/local (searched last, so an old Node there doesn't win).
if [ -s "$HOME/.nvm/nvm.sh" ]; then set +u; source "$HOME/.nvm/nvm.sh"; set -u; fi
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
exec node_modules/.bin/tsx src/cli.ts sync "$@"
