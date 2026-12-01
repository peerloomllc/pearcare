#!/usr/bin/env bash
# Store screenshots on an Android emulator, from screenshot mode
# (src/ui/screenshot-fixtures.js): each scene is opened fresh with canned data,
# a tidy status bar (9:41, full battery and signal, no notification icons) and
# captured with screencap.
#
# Usage: scripts/android-screenshots.sh [serial]
#   serial      an emulator (default: the first one adb lists)
#   SKIP_BUILD=1  use the debug build already installed
#
# Needs a debug build (com.peerloom.pearcare.debug), because the scene is
# chosen through `adb shell run-as`, which only works on debug builds. The
# person's own data in that install is not touched or shown.
#
# Output: metadata/android/screenshots/<avd>/light/scene-N.png, plus 2:1 copies
# for Google Play in metadata/android/screenshots/<avd>_Play/

set -euo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SERIAL="${1:-$(adb devices | awk '/^emulator-[0-9]+\tdevice$/ {print $1; exit}')}"
[ -n "$SERIAL" ] || { echo "error: no emulator found; boot one with ../pearlist/scripts/emu.sh Pixel_9a" >&2; exit 1; }
PKG=com.peerloom.pearcare.debug
SCENES=(1 2 3 4 5 6)
ADB=(adb -s "$SERIAL")

if [ "${SKIP_BUILD:-0}" != "1" ]; then
  ABIS=x86_64 "$REPO_ROOT/scripts/android-debug-install.sh" "$SERIAL"
fi
"${ADB[@]}" shell pm path "$PKG" >/dev/null || { echo "error: $PKG is not installed on $SERIAL" >&2; exit 1; }

AVD=$("${ADB[@]}" emu avd name 2>/dev/null | head -1 | tr -d '\r')
OUT="$REPO_ROOT/metadata/android/screenshots/${AVD:-$SERIAL}/light"
mkdir -p "$OUT"

demo () { "${ADB[@]}" shell am broadcast -a com.android.systemui.demo -e command "$@" >/dev/null; }
cleanup () {
  "${ADB[@]}" shell "run-as $PKG rm -f files/screenshot-scene" >/dev/null 2>&1 || true
  "${ADB[@]}" shell am force-stop "$PKG" >/dev/null 2>&1 || true
  demo exit >/dev/null 2>&1 || true
}
trap cleanup EXIT

"${ADB[@]}" shell settings put global sysui_demo_allowed 1 >/dev/null
demo enter
demo clock -e hhmm 0941
demo battery -e level 100 -e plugged false
demo network -e wifi show -e level 4
demo network -e mobile hide
demo notifications -e visible false

for n in "${SCENES[@]}"; do
  echo "==> scene $n"
  "${ADB[@]}" shell "run-as $PKG sh -c 'echo $n > files/screenshot-scene'"
  "${ADB[@]}" shell am force-stop "$PKG"
  "${ADB[@]}" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  sleep "${SCENE_WAIT:-7}"
  "${ADB[@]}" exec-out screencap -p > "$OUT/scene-$n.png"
done

# Google Play refuses screenshots more than twice as tall as wide, and phone
# screens are taller than that, so Play gets a copy widened to exactly 2:1 with
# the page color at the sides: metadata/android/screenshots/<avd>_Play/.
PLAY="${OUT%/light}_Play"
mkdir -p "$PLAY"
for f in "$OUT"/scene-*.png; do
  h=$(magick identify -format %h "$f")
  w=$(magick identify -format %w "$f")
  [ $((h)) -gt $((2 * w)) ] && w=$(( (h + 1) / 2 ))
  magick "$f" -background '#f4efe4' -gravity center -extent "${w}x${h}" "$PLAY/$(basename "$f")"
done

echo "==> Done: $OUT (Play copies in $PLAY)"
ls "$OUT"
