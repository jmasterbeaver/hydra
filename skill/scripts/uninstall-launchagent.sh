#!/bin/bash
# Remove Hydra LaunchAgent

PLIST_NAME="ai.openclaw.hydra"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_NAME}.plist"

if [ -f "$PLIST_PATH" ]; then
  launchctl unload "$PLIST_PATH" 2>/dev/null
  rm "$PLIST_PATH"
  echo "Hydra LaunchAgent removed"
else
  echo "Hydra LaunchAgent not installed"
fi
