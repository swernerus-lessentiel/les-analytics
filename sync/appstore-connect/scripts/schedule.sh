#!/bin/bash
# Install, check or remove the daily job (launchd, macOS) that runs sync/appstore-connect/scripts/sync.sh.
#
#   sync/appstore-connect/scripts/schedule.sh install [HH:MM]   install it, daily at HH:MM (default 07:30)
#   sync/appstore-connect/scripts/schedule.sh run               run it now, as the schedule would
#   sync/appstore-connect/scripts/schedule.sh status            is it installed, last exit code, end of the log
#   sync/appstore-connect/scripts/schedule.sh uninstall         remove it
#
# If the Mac is asleep at that time, the job runs when it wakes; if it is off, that day is
# skipped (the next run catches up, as long as it is within Apple's 35 days).
set -euo pipefail
LABEL="local.les-analytics.asc-sync"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/les-analytics-asc-sync.log"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DOMAIN="gui/$(id -u)"

case "${1:-status}" in
  install)
    time="${2:-07:30}"
    [[ "$time" =~ ^([01]?[0-9]|2[0-3]):[0-5][0-9]$ ]] || { echo "time must be HH:MM" >&2; exit 2; }
    hour=$((10#${time%%:*})); minute=$((10#${time##*:}))
    mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
    cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$REPO/scripts/sync.sh</string></array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>$hour</integer><key>Minute</key><integer>$minute</integer></dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    printf 'Installed: daily at %02d:%02d. Log: %s\n' "$hour" "$minute" "$LOG"
    echo "Try it now with: sync/appstore-connect/scripts/schedule.sh run"
    ;;
  run)
    launchctl kickstart -p "$DOMAIN/$LABEL"
    echo "Started; follow it with: tail -f \"$LOG\""
    ;;
  status)
    if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
      launchctl print "$DOMAIN/$LABEL" | grep -E '^\s*(state|runs|last exit code) =' || true
    else
      echo "Not installed."
    fi
    [ -f "$LOG" ] && { echo "--- end of $LOG"; tail -n 15 "$LOG"; }
    ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Removed."
    ;;
  *)
    sed -n '2,10p' "$0"; exit 2
    ;;
esac
