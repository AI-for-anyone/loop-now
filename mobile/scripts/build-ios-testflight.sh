#!/usr/bin/env bash
# Builds the iOS app for TestFlight and uploads it: archives the Release configuration for devices, exports an
# App Store Connect IPA and uploads it with Apple's altool. The archive is not signed: development signing needs
# a registered device, and the export signs everything for distribution anyway (the archived app only gets an
# ad-hoc signature that carries its entitlements). At the export Xcode automatic
# signing makes or reuses the distribution certificate (cloud-managed) and the App Store profile through the Apple
# ID signed in to Xcode (Settings > Accounts): App Store Connect does not let App Manager API keys use
# cloud-managed distribution certificates. The App Store Connect API key is used for the build number and the
# upload; its file is only passed to Apple's tools by path. Never contacts Expo/EAS. Run it through
# scripts/with-app-store-connect-env.sh (npm run ios:testflight).
#
#   --no-upload   build and check the IPA, but do not upload it
#
# Environment: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH (default ~/.config/loop-now/apple/AuthKey_<ASC_KEY_ID>.p8);
# IOS_BUILD_NUMBER (default: one above the highest build in App Store Connect);
# IOS_TESTFLIGHT_OUTPUT_DIR (default mobile/build/ios-testflight/<build number>).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

UPLOAD=1
for arg in "$@"; do
  case "$arg" in
    --no-upload) UPLOAD=0 ;;
    *)
      echo "error: unknown argument $arg (only --no-upload)" >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: iOS builds need macOS with Xcode" >&2
  exit 1
fi
for tool in xcodebuild pod node; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "error: $tool not found on PATH (Xcode, CocoaPods and Node 24 are needed)" >&2
    exit 1
  fi
done
if [[ -z "${ASC_KEY_ID:-}" || -z "${ASC_ISSUER_ID:-}" ]]; then
  echo "error: ASC_KEY_ID and ASC_ISSUER_ID are not set; run this through scripts/with-app-store-connect-env.sh" >&2
  exit 1
fi
ASC_KEY_PATH="${ASC_KEY_PATH:-$HOME/.config/loop-now/apple/AuthKey_${ASC_KEY_ID}.p8}"
ASC_KEY_PATH="${ASC_KEY_PATH/#\~\//$HOME/}"
if [[ ! -f "$ASC_KEY_PATH" ]]; then
  echo "error: App Store Connect API key file not found: $ASC_KEY_PATH" >&2
  exit 1
fi
# altool finds the key by its file name in API_PRIVATE_KEYS_DIR.
if [[ "$(basename "$ASC_KEY_PATH")" != "AuthKey_${ASC_KEY_ID}.p8" ]]; then
  echo "error: the API key file must be named AuthKey_${ASC_KEY_ID}.p8 (altool looks it up by that name)" >&2
  exit 1
fi
ASC_KEY_DIR="$(cd "$(dirname "$ASC_KEY_PATH")" && pwd)"

export EXPO_NO_TELEMETRY=1
# CocoaPods needs a UTF-8 locale.
export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

cd "$MOBILE_DIR"

BUILD_NUMBER="${IOS_BUILD_NUMBER:-}"
if [[ -z "$BUILD_NUMBER" ]]; then
  BUILD_NUMBER="$(node "$SCRIPT_DIR/app-store-connect.js" next-build-number)"
fi
if [[ ! "$BUILD_NUMBER" =~ ^[1-9][0-9]*$ ]]; then
  echo "error: build number must be a positive whole number, got \"$BUILD_NUMBER\"" >&2
  exit 1
fi
export LOOP_NOW_IOS_BUILD_NUMBER="$BUILD_NUMBER"

OUTPUT_DIR="${IOS_TESTFLIGHT_OUTPUT_DIR:-$MOBILE_DIR/build/ios-testflight/$BUILD_NUMBER}"
mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd "$OUTPUT_DIR" && pwd)"
ARCHIVE_PATH="$OUTPUT_DIR/LoopNow.xcarchive"
EXPORT_DIR="$OUTPUT_DIR/export"
rm -rf "$ARCHIVE_PATH" "$EXPORT_DIR"

echo "Building iOS build $BUILD_NUMBER into $OUTPUT_DIR"

"$SCRIPT_DIR/with-clerk-env.sh" npx expo prebuild --platform ios --clean

WORKSPACE="$(find "$MOBILE_DIR/ios" -maxdepth 1 -name '*.xcworkspace' | head -n 1)"
if [[ -z "$WORKSPACE" ]]; then
  echo "error: no .xcworkspace in $MOBILE_DIR/ios after prebuild" >&2
  exit 1
fi
SCHEME="$(basename "$WORKSPACE" .xcworkspace)"
# The team of ios.appleTeamId, which prebuild writes into the Xcode project.
TEAM_ID="$(grep -m 1 -Eo 'DEVELOPMENT_TEAM = [A-Z0-9]+;' "$MOBILE_DIR/ios/$SCHEME.xcodeproj/project.pbxproj" | sed -E 's/.* = ([A-Z0-9]+);/\1/' || true)"
if [[ -z "$TEAM_ID" ]]; then
  echo "error: no DEVELOPMENT_TEAM in the generated Xcode project; set ios.appleTeamId in app.config.ts" >&2
  exit 1
fi
# The app's entitlements file (aps-environment and the like), as prebuild wrote it.
ENTITLEMENTS_REL="$(grep -m 1 -Eo 'CODE_SIGN_ENTITLEMENTS = [^;]+;' "$MOBILE_DIR/ios/$SCHEME.xcodeproj/project.pbxproj" | sed -E 's/.* = "?([^";]+)"?;/\1/' || true)"
ENTITLEMENTS_FILE="$MOBILE_DIR/ios/$ENTITLEMENTS_REL"
if [[ -z "$ENTITLEMENTS_REL" || ! -f "$ENTITLEMENTS_FILE" ]]; then
  echo "error: no entitlements file in the generated Xcode project (CODE_SIGN_ENTITLEMENTS)" >&2
  exit 1
fi

# Runs xcodebuild with its long output in a log file; shows the end of the log when it fails.
run_logged() {
  local log="$1"
  shift
  if ! "$@" >"$log" 2>&1; then
    echo "error: $(basename "$log" .log) failed; the end of $log:" >&2
    tail -n 60 "$log" >&2
    exit 1
  fi
}

echo "Archiving (log: $OUTPUT_DIR/archive.log)"
# The JS bundle is built inside xcodebuild, so the Clerk key must be in its environment too.
run_logged "$OUTPUT_DIR/archive.log" "$SCRIPT_DIR/with-clerk-env.sh" xcodebuild \
  -workspace "$WORKSPACE" \
  -scheme "$SCHEME" \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$MOBILE_DIR/ios/build" \
  -archivePath "$ARCHIVE_PATH" \
  CODE_SIGNING_ALLOWED=NO \
  archive

# The export keeps the entitlements it finds in the app's signature (switching aps-environment to production) and
# an unsigned app has none, so the archived app gets an ad-hoc signature (no Apple identity) that carries the
# entitlements file. Its frameworks are signed first, without entitlements. The export replaces all of it.
ARCHIVED_APP="$(find "$ARCHIVE_PATH/Products/Applications" -maxdepth 1 -name '*.app' | head -n 1)"
if [[ -z "$ARCHIVED_APP" ]]; then
  echo "error: no .app in $ARCHIVE_PATH" >&2
  exit 1
fi
if [[ -d "$ARCHIVED_APP/PlugIns" ]]; then
  echo "error: the app has extensions (PlugIns); this script does not sign their entitlements yet" >&2
  exit 1
fi
if [[ -d "$ARCHIVED_APP/Frameworks" ]]; then
  for nested in "$ARCHIVED_APP"/Frameworks/*.framework "$ARCHIVED_APP"/Frameworks/*.dylib; do
    [[ -e "$nested" ]] || continue
    codesign --force --sign - --timestamp=none "$nested"
  done
fi
codesign --force --sign - --timestamp=none --entitlements "$ENTITLEMENTS_FILE" "$ARCHIVED_APP"

EXPORT_OPTIONS="$OUTPUT_DIR/ExportOptions.plist"
cat >"$EXPORT_OPTIONS" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>destination</key>
  <string>export</string>
  <key>teamID</key>
  <string>$TEAM_ID</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>uploadSymbols</key>
  <true/>
  <key>manageAppVersionAndBuildNumber</key>
  <false/>
</dict>
</plist>
PLIST

echo "Exporting for App Store Connect, signed through the Apple ID in Xcode (log: $OUTPUT_DIR/export.log)"
run_logged "$OUTPUT_DIR/export.log" xcodebuild \
  -exportArchive \
  -archivePath "$ARCHIVE_PATH" \
  -exportPath "$EXPORT_DIR" \
  -exportOptionsPlist "$EXPORT_OPTIONS" \
  -allowProvisioningUpdates

IPA_PATH="$(find "$EXPORT_DIR" -maxdepth 1 -name '*.ipa' | head -n 1)"
if [[ -z "$IPA_PATH" ]]; then
  echo "error: no .ipa in $EXPORT_DIR" >&2
  exit 1
fi

# Checks the exported app before anything goes to Apple.
CHECK_DIR="$(mktemp -d)"
trap 'rm -rf "$CHECK_DIR"' EXIT
ditto -x -k "$IPA_PATH" "$CHECK_DIR"
APP_PATH="$(find "$CHECK_DIR/Payload" -maxdepth 1 -name '*.app' | head -n 1)"
INFO_PLIST="$APP_PATH/Info.plist"
APP_VERSION="$(plutil -extract CFBundleShortVersionString raw "$INFO_PLIST")"
APP_BUILD="$(plutil -extract CFBundleVersion raw "$INFO_PLIST")"
ENCRYPTION="$(plutil -extract ITSAppUsesNonExemptEncryption raw "$INFO_PLIST" 2>/dev/null || echo missing)"
codesign -d --entitlements "$CHECK_DIR/entitlements.plist" --xml "$APP_PATH" 2>/dev/null
APS_ENVIRONMENT="$(plutil -extract aps-environment raw "$CHECK_DIR/entitlements.plist" 2>/dev/null || echo missing)"
if [[ "$APP_BUILD" != "$BUILD_NUMBER" ]]; then
  echo "error: the IPA has build $APP_BUILD, expected $BUILD_NUMBER" >&2
  exit 1
fi
if [[ "$APS_ENVIRONMENT" != "production" ]]; then
  echo "error: the IPA's aps-environment is $APS_ENVIRONMENT, expected production" >&2
  exit 1
fi
if [[ "$ENCRYPTION" != "false" ]]; then
  echo "error: the IPA's ITSAppUsesNonExemptEncryption is $ENCRYPTION, expected false" >&2
  exit 1
fi
echo "Exported $IPA_PATH (version $APP_VERSION, build $APP_BUILD, aps-environment $APS_ENVIRONMENT)"

if [[ "$UPLOAD" != "1" ]]; then
  echo "Not uploaded (--no-upload)."
  exit 0
fi

echo "Uploading to App Store Connect (log: $OUTPUT_DIR/upload.log)"
if ! API_PRIVATE_KEYS_DIR="$ASC_KEY_DIR" xcrun altool --upload-package "$IPA_PATH" \
  --api-key "$ASC_KEY_ID" --api-issuer "$ASC_ISSUER_ID" >"$OUTPUT_DIR/upload.log" 2>&1; then
  echo "error: upload failed; the end of $OUTPUT_DIR/upload.log:" >&2
  tail -n 40 "$OUTPUT_DIR/upload.log" >&2
  exit 1
fi
tail -n 5 "$OUTPUT_DIR/upload.log"
echo "Uploaded version $APP_VERSION build $APP_BUILD. Apple processes it for a few minutes; check it with:"
echo "  npm run app-store-connect -- build $APP_BUILD"
