#!/bin/bash
# Install Hydra daemon as a macOS LaunchAgent (auto-start on login)

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SKILL_DIR="$(dirname "$SCRIPT_DIR")"
PLIST_NAME="ai.openclaw.hydra"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_NAME}.plist"
NODE_PATH="$(which node)"

if [ -z "$NODE_PATH" ]; then
  echo "ERROR: node not found in PATH"
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${PLIST_NAME}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${NODE_PATH}</string>
        <string>${SKILL_DIR}/scripts/connect.mjs</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>ThrottleInterval</key>
    <integer>10</integer>
    <key>StandardOutPath</key>
    <string>${SKILL_DIR}/launchd.log</string>
    <key>StandardErrorPath</key>
    <string>${SKILL_DIR}/launchd-error.log</string>
    <key>WorkingDirectory</key>
    <string>${SKILL_DIR}</string>
</dict>
</plist>
EOF

launchctl load "$PLIST_PATH" 2>/dev/null
echo "Hydra LaunchAgent installed: $PLIST_PATH"
echo "Node: $NODE_PATH"
echo "The daemon will auto-start on login and restart on crash."
echo "To uninstall: bash $SCRIPT_DIR/uninstall-launchagent.sh"
