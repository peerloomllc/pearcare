#!/usr/bin/env bash
# Store screenshots on the iPhone Simulator, from screenshot mode
# (src/ui/screenshot-fixtures.js). Run from Linux: builds and installs with
# `SIM=1 scripts/ios-dev-install.sh`, then on the Mac Mini writes each scene
# number to the app's Documents/screenshot-scene, launches the app and captures
# it with `xcrun simctl io screenshot`, and copies the PNGs back here.
#
# Usage: scripts/ios-screenshots.sh
#   SKIP_BUILD=1   use the build already on the Simulator
#   SIM_NAME=...   Simulator to use (default PearCare-iOS27, an iPhone 17 Pro
#                  Max, the 6.9" size the App Store asks for)
#
# Output: metadata/ios/screenshots/iPhone-17-Pro-Max/scene-N.png
# Afterwards reset the Simulator if nothing else needs it:
#   ssh tims-mac-mini.local xcrun simctl erase PearCare-iOS27

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MAC_MINI="${MAC_MINI:-Tims-Mac-mini.local}"
SIM_NAME="${SIM_NAME:-PearCare-iOS27}"
BUNDLE_ID=com.peerloom.pearcare
OUT="$REPO_ROOT/metadata/ios/screenshots/iPhone-17-Pro-Max"
REMOTE_OUT=/tmp/pearcare-screenshots

if [ "${SKIP_BUILD:-0}" != "1" ]; then
  SIM=1 SIM_NAME="$SIM_NAME" "$REPO_ROOT/scripts/ios-dev-install.sh"
fi

ssh "$MAC_MINI" "bash -lc '
  set -euo pipefail
  SIM=\"$SIM_NAME\"
  xcrun simctl boot \"\$SIM\" 2>/dev/null || true
  xcrun simctl bootstatus \"\$SIM\" -b >/dev/null
  DATA=\$(xcrun simctl get_app_container \"\$SIM\" $BUNDLE_ID data)
  mkdir -p \"\$DATA/Documents\"
  # If a step fails, do not leave the Simulator in screenshot mode.
  trap \"rm -f \\\"\$DATA/Documents/screenshot-scene\\\"; xcrun simctl status_bar \\\"\$SIM\\\" clear\" EXIT
  rm -rf $REMOTE_OUT && mkdir -p $REMOTE_OUT
  xcrun simctl ui \"\$SIM\" appearance light
  xcrun simctl status_bar \"\$SIM\" override --time 9:41 --dataNetwork wifi --wifiMode active --wifiBars 3 --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100
  for n in 1 2 3 4 5 6; do
    echo \"==> scene \$n\"
    xcrun simctl terminate \"\$SIM\" $BUNDLE_ID 2>/dev/null || true
    printf %s \$n > \"\$DATA/Documents/screenshot-scene\"
    xcrun simctl launch \"\$SIM\" $BUNDLE_ID >/dev/null
    sleep ${SCENE_WAIT:-7}
    xcrun simctl io \"\$SIM\" screenshot $REMOTE_OUT/scene-\$n.png >/dev/null 2>&1
  done
  xcrun simctl terminate \"\$SIM\" $BUNDLE_ID 2>/dev/null || true
  rm -f \"\$DATA/Documents/screenshot-scene\"
  xcrun simctl status_bar \"\$SIM\" clear
'"

mkdir -p "$OUT"
scp -q "$MAC_MINI:$REMOTE_OUT/scene-*.png" "$OUT/"
echo "==> Done: $OUT"
ls "$OUT"
