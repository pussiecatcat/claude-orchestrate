#!/bin/sh
# Schedule the daily dispatch log at 07:00 local time with a macOS LaunchAgent.
# It writes <report_dir>/<yesterday>.md and shows a notification. If the Mac is asleep at 07:00,
# launchd runs it on wake. Uses no model tokens.
# Usage: install-daily-report.sh [report_dir]      (uninstall: install-daily-report.sh --uninstall)
set -eu

LABEL=com.orchestrate.daily-report
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_=$(id -u)

if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "gui/$UID_" "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "removed $LABEL"
  exit 0
fi

SKILL_DIR=$(cd "$(dirname "$0")/.." && pwd)
NODE=$(command -v node) || { echo "node not found" >&2; exit 1; }
ORCH_HOME=${ORCH_HOME:-"$HOME/.claude/orchestrator"}
REPORT_DIR=${1:-${ORCH_REPORT_DIR:-"$ORCH_HOME/reports"}}
ORCH_HOME=$("$NODE" -e 'process.stdout.write(require("node:path").resolve(process.argv[1]))' "$ORCH_HOME")
REPORT_DIR=$("$NODE" -e 'process.stdout.write(require("node:path").resolve(process.argv[1]))' "$REPORT_DIR")
NODE_DIR=$(cd "$(dirname "$NODE")" && pwd)
NODE="$NODE_DIR/$(basename "$NODE")"
mkdir -p "$REPORT_DIR" "$ORCH_HOME/reports" "$HOME/Library/LaunchAgents"

esc() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(esc "$NODE")</string>
    <string>$(esc "$SKILL_DIR/scripts/daily-report.mjs")</string>
    <string>--notify</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ORCH_HOME</key><string>$(esc "$ORCH_HOME")</string>
    <key>ORCH_REPORT_DIR</key><string>$(esc "$REPORT_DIR")</string>
    <key>PATH</key><string>$(esc "$NODE_DIR"):/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>7</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$(esc "$ORCH_HOME/reports/launchd.log")</string>
  <key>StandardErrorPath</key><string>$(esc "$ORCH_HOME/reports/launchd.log")</string>
</dict>
</plist>
EOF

plutil -lint "$PLIST" >/dev/null
launchctl bootout "gui/$UID_" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$UID_" "$PLIST"
echo "scheduled $LABEL at 07:00 local time ($(date +%Z)); reports -> $REPORT_DIR"
