#!/usr/bin/env bash
# iOS App Store archive + upload script
# Run this directly on the Mac Mini (not via SSH).
#
# Usage: ./scripts/ios-appstore.sh
#
# Required env vars (or set in scripts/.env) - one of these auth methods:
#
#   Preferred (API key via asc CLI):
#     ASC_KEY_ID           - App Store Connect API key ID
#     ASC_ISSUER_ID        - App Store Connect API issuer ID
#     ASC_APP_ID           - Numeric App Store app ID (from `asc apps list`)
#     ASC_PRIVATE_KEY_PATH - Path to .p8 key (default: ~/.appstoreconnect/AuthKey_<KEY_ID>.p8)
#
#   Legacy (app-specific password via altool):
#     ASC_APPLE_ID         - Apple ID email
#     ASC_APP_PASSWORD     - App-specific password (appleid.apple.com → App-Specific Passwords)
#
# Optional env vars:
#   ASC_TEAM_ID        - Team ID (default: G79ALD29NA)
#   ARCHIVE_PATH       - Path to existing .xcarchive to skip rebuild (default: builds fresh)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Load app config and env
if [ -f "$SCRIPT_DIR/app.conf" ]; then
  set -a; source "$SCRIPT_DIR/app.conf"; set +a
fi
if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a; source "$SCRIPT_DIR/.env"; set +a
fi

# ── Determine upload method ─────────────────────────────────────────────────
# Prefer asc CLI (API key auth), fall back to altool (app-specific password)
USE_ASC=false
if command -v asc &>/dev/null \
   && [ -n "${ASC_KEY_ID:-}" ] \
   && [ -n "${ASC_ISSUER_ID:-}" ] \
   && [ -n "${ASC_APP_ID:-}" ]; then
  USE_ASC=true
  echo "Upload method: asc CLI (API key auth)"
elif [ -n "${ASC_APPLE_ID:-}" ] && [ -n "${ASC_APP_PASSWORD:-}" ]; then
  echo "Upload method: altool (app-specific password, legacy)"
else
  echo "Error: No upload credentials configured."
  echo "  Option A (preferred): Install 'asc' and set ASC_KEY_ID, ASC_ISSUER_ID, ASC_APP_ID"
  echo "  Option B (legacy):    Set ASC_APPLE_ID and ASC_APP_PASSWORD"
  exit 1
fi

TEAM_ID="${ASC_TEAM_ID:-G79ALD29NA}"
ARCHIVE_PATH="${ARCHIVE_PATH:-/tmp/${APP_NAME}.xcarchive}"
EXPORT_PATH="/tmp/${APP_NAME}-appstore"
EXPORT_OPTIONS="/tmp/ExportOptions.plist"

# ── Write ExportOptions.plist ───────────────────────────────────────────────
cat > "$EXPORT_OPTIONS" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>teamID</key>
  <string>${TEAM_ID}</string>
  <key>provisioningProfiles</key>
  <dict>
    <key>${BUNDLE_ID}</key>
    <string>${IOS_PROVISIONING_PROFILE}</string>
  </dict>
  <key>signingCertificate</key>
  <string>Apple Distribution</string>
  <key>signingStyle</key>
  <string>manual</string>
  <key>uploadSymbols</key>
  <false/>
</dict>
</plist>
EOF

# ── Unlock signing keychain and grant codesign access ───────────────────────
# unlock-keychain: allows access in this session
# list-keychains -s: makes it visible to all child processes
# set-key-partition-list: grants apple-tool/codesign access to private keys,
#   fixing errSecInternalComponent when the distribution pipeline re-signs
#   embedded frameworks like BareKit.framework over SSH
security unlock-keychain -p "" ~/Library/Keychains/buildkey.keychain
security list-keychains -s \
  ~/Library/Keychains/buildkey.keychain \
  ~/Library/Keychains/login.keychain-db \
  /Library/Keychains/System.keychain
security set-key-partition-list \
  -S apple-tool:,apple:,codesign: \
  -s -k "" \
  ~/Library/Keychains/buildkey.keychain

# ── Xcode PATH ─────────────────────────────────────────────────────────────
# Xcode's distribution pipeline invokes rsync internally.  If Homebrew's GNU
# rsync (3.4.x) is on PATH it conflicts with Apple's built-in openrsync,
# causing "Copy failed" during IPA packaging.  Strip /opt/homebrew/bin from
# PATH for xcodebuild invocations so the system rsync is found instead.
XCODE_PATH=$(printf '%s' "$PATH" | sed 's|/opt/homebrew/bin:||g; s|:/opt/homebrew/bin||g')

# ── Packages ────────────────────────────────────────────────────────────────
# The release rsync leaves out node_modules, so without this the app links the addons
# of an older package-lock.json and not those the bundle expects. Old addon frameworks
# go too: they are kept between builds with the label they got back then, and Apple
# rejects a wrong one (ITMS-90208, PearCal 1.0.66).
echo "Installing packages..."
( cd "$REPO_ROOT" && npm install --no-audit --no-fund --loglevel=error \
  && cd node_modules/react-native-bare-kit/ios && rm -rf addons && node link.mjs >/dev/null )

# ── Regenerate ios/ ──────────────────────────────────────────────────────────
# PearCare gitignores ios/ and regenerates it from app.json + config plugins, so
# archive from a fresh prebuild rather than a possibly stale ios/. app.conf exports
# PEARCARE_ASSOCIATED_DOMAINS=1, which keeps the Universal Links entitlement
# (applinks:peerloomllc.com) in the build (the with-ios-no-associated-domains
# plugin strips it otherwise). Set SKIP_PREBUILD=1 if ios/ is already correct.
if [ "${SKIP_PREBUILD:-0}" != "1" ]; then
  echo "Regenerating ios/ (expo prebuild; Universal Links kept via PEARCARE_ASSOCIATED_DOMAINS)..."
  ( cd "$REPO_ROOT" && rm -rf ios && CI=1 npx expo prebuild -p ios --no-install )
fi

# ── Universal Links preflight ───────────────────────────────────────────────
# Without the entitlement the archive still builds and uploads fine, and only
# later do invite links (https://peerloomllc.com/care/see|help) open Safari
# instead of PearCare. Check the generated entitlements before the archive.
_ent="$REPO_ROOT/ios/$XCODE_SCHEME/$XCODE_SCHEME.entitlements"
if ! /usr/libexec/PlistBuddy -c "Print :com.apple.developer.associated-domains" "$_ent" 2>/dev/null | grep -q "applinks:peerloomllc.com"; then
  echo "Error: $_ent has no applinks:peerloomllc.com." >&2
  echo "  Invite links would open Safari instead of PearCare." >&2
  echo "  Cause: PEARCARE_ASSOCIATED_DOMAINS was not set when \`expo prebuild\` ran." >&2
  echo "  Fix:   scripts/app.conf must \`export PEARCARE_ASSOCIATED_DOMAINS=1\`; then re-run." >&2
  exit 1
fi
echo "    Preflight OK: Universal Links entitlement present"

# ── Disk space preflight ────────────────────────────────────────────────────
# pod install runs bare-link, which ad-hoc-signs each Bare addon framework. A
# full disk makes codesign fail to write its staging file and report only
# "internal error in Code Signing subsystem", which points nowhere near the real
# cause. Fail early with something actionable instead.
#
# 5GB is a hard floor, not a comfortable margin: below it the build cannot
# succeed, so aborting costs nothing. A full archive regenerates several GB of
# DerivedData and can still run out above the floor — hence the warn band.
_free_mb=$(df -m "$REPO_ROOT" | awk 'NR==2 {print $4}')
if [ "$_free_mb" -lt 5120 ]; then
  echo "Error: only ${_free_mb}MB free on $(hostname) — need at least 5GB."
  echo "  pod install (codesign) and xcodebuild archive both fail in confusing"
  echo "  ways when the disk is full. Free space and re-run. Usual suspects:"
  echo "    rm -rf ~/Library/Developer/Xcode/DerivedData"
  echo "    xcrun simctl delete unavailable"
  exit 1
elif [ "$_free_mb" -lt 15360 ]; then
  echo "Warning: only ${_free_mb}MB free on $(hostname) — the archive may still"
  echo "  exhaust it. If it fails, clear DerivedData and retry."
fi

# ── Pods ────────────────────────────────────────────────────────────────────
# Resync Pods to the current Podfile. The release rsync copies the repo over and
# can leave the CocoaPods sandbox out of sync with Podfile.lock, which fails the
# "Check Pods Manifest.lock" build phase during archive. UTF-8 env is required:
# CocoaPods' UnicodeNormalize crashes without it.
#
# Output goes to a log rather than `| tail -3`: on success the tail is all you
# want, but on failure the tail lands mid-stacktrace and hides the error.
echo "Running pod install..."
_pod_log="$REPO_ROOT/ios/pod-install.log"
if ( cd "$REPO_ROOT/ios" && LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 pod install ) > "$_pod_log" 2>&1; then
  tail -3 "$_pod_log"
else
  echo "Error: pod install failed. Full output:"
  cat "$_pod_log"
  exit 1
fi

# ── Archive ─────────────────────────────────────────────────────────────────
# $HOME, not ~: inside the quotes ~ is never expanded, and codesign then fails with
# "no identity found" (it did on Xcode 27, 2026-09-28).
rm -rf "$ARCHIVE_PATH"
echo "Archiving..."
PATH="$XCODE_PATH" xcodebuild \
  -workspace "$REPO_ROOT/${XCODE_WORKSPACE}" \
  -scheme "$XCODE_SCHEME" \
  -configuration Release \
  -destination "generic/platform=iOS" \
  -archivePath "$ARCHIVE_PATH" \
  DEVELOPMENT_TEAM="$TEAM_ID" \
  OTHER_CODE_SIGN_FLAGS="--keychain $HOME/Library/Keychains/buildkey.keychain" \
  archive 2>&1 | tee /tmp/${APP_NAME}-archive.log | grep -E "^(error:|warning:|note:|.*ARCHIVE)|: error:" || true
# xcodebuild's failure is masked by the grep pipe above, so verify the archive
# actually exists rather than pressing on to a confusing "archive not found".
if [ ! -d "$ARCHIVE_PATH" ]; then
  echo "Error: archive was not created at $ARCHIVE_PATH. Errors from the full log (/tmp/${APP_NAME}-archive.log):"
  grep -E "error:" "/tmp/${APP_NAME}-archive.log" | head -10
  exit 1
fi
echo "Archive complete: $ARCHIVE_PATH"

# ── Export ──────────────────────────────────────────────────────────────────
echo "Exporting..."
rm -rf "$EXPORT_PATH"
PATH="$XCODE_PATH" xcodebuild \
  -exportArchive \
  -archivePath "$ARCHIVE_PATH" \
  -exportPath "$EXPORT_PATH" \
  -exportOptionsPlist "$EXPORT_OPTIONS" \
  2>&1 | grep -v "^2[0-9][0-9][0-9]-" || true  # suppress timestamp lines

IPA_PATH=$(find "$EXPORT_PATH" -name "*.ipa" | head -1)
if [ -z "$IPA_PATH" ]; then
  echo "Error: export failed — no .ipa found in $EXPORT_PATH"
  exit 1
fi
echo "Export complete: $IPA_PATH"

# ── Validate before uploading ───────────────────────────────────────────────
# `--validate-app` asks Apple's asset pipeline the SAME questions the upload does
# and answers in about two minutes. Without it, a rejection costs a full archive,
# an upload, and then a wait for an email a human has to read - which is how
# PearPetal 1.0.4 burned two rounds in a row on ITMS-90683.
#
# Skipped on the legacy altool-password path only because this gate needs the API
# key. Set SKIP_VALIDATE=1 to bypass deliberately.
if [ "${SKIP_VALIDATE:-0}" != "1" ] && [ -n "${ASC_KEY_ID:-}" ] && [ -n "${ASC_ISSUER_ID:-}" ]; then
  # altool resolves --apiKey by SEARCHING fixed directories; it will not take a
  # path. ~/.appstoreconnect/private_keys is one of them, and where the repo's
  # key already lives one level up.
  _alt_keys="$HOME/.appstoreconnect/private_keys"
  mkdir -p "$_alt_keys"
  cp -n "${ASC_PRIVATE_KEY_PATH:-$HOME/.appstoreconnect/AuthKey_${ASC_KEY_ID}.p8}" "$_alt_keys/" 2>/dev/null || true

  echo "Validating with App Store Connect before upload..."
  if ! xcrun altool --validate-app -f "$IPA_PATH" -t ios \
        --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID" 2>&1 | tee /tmp/${APP_NAME}-validate.log; then
    echo "" >&2
    echo "Error: App Store Connect validation FAILED - not uploading." >&2
    echo "  Full output: /tmp/${APP_NAME}-validate.log" >&2
    grep -E 'code.*[0-9]{5}|ERROR|should contain' "/tmp/${APP_NAME}-validate.log" | head -5 >&2 || true
    exit 1
  fi
  echo "    Validation passed."
fi

# ── Upload ──────────────────────────────────────────────────────────────────
echo "Uploading to App Store Connect..."
if $USE_ASC; then
  ASC_KEY_FILE="${ASC_PRIVATE_KEY_PATH:-$HOME/.appstoreconnect/AuthKey_${ASC_KEY_ID}.p8}"
  asc auth login \
    --bypass-keychain \
    --name "${APP_NAME}-CI" \
    --key-id "$ASC_KEY_ID" \
    --issuer-id "$ASC_ISSUER_ID" \
    --private-key "$ASC_KEY_FILE"

  # The default timeout cut a ~190 MB PearCinema upload off partway on 2026-09-28.
  ASC_UPLOAD_TIMEOUT="${ASC_UPLOAD_TIMEOUT:-1200s}" asc builds upload --app "$ASC_APP_ID" --ipa "$IPA_PATH"
else
  xcrun altool \
    --upload-app \
    --type ios \
    --file "$IPA_PATH" \
    --username "$ASC_APPLE_ID" \
    --password "$ASC_APP_PASSWORD" \
    --show-progress
fi

echo ""
echo "Upload complete. Build is processing on App Store Connect."
