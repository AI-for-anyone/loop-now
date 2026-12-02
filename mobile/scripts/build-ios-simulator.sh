#!/usr/bin/env bash
# Builds a standalone iOS Simulator app (Release configuration: JS bundle embedded, no Metro server,
# no Expo dev menu) with local Xcode and CocoaPods. Never contacts Expo/EAS and needs no Apple account:
# simulator builds are signed to run locally. Install the result with `xcrun simctl install`.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: iOS builds need macOS with Xcode" >&2
  exit 1
fi
if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "error: xcodebuild not found; install Xcode and run 'sudo xcode-select -s /Applications/Xcode.app'" >&2
  exit 1
fi
if ! command -v pod >/dev/null 2>&1; then
  echo "error: CocoaPods ('pod') not found; install it with 'brew install cocoapods'" >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "error: node not found on PATH; Xcode's JS bundling step needs it" >&2
  exit 1
fi

export EXPO_NO_TELEMETRY=1
# CocoaPods needs a UTF-8 locale.
export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

cd "$MOBILE_DIR"

"$SCRIPT_DIR/with-clerk-env.sh" npx expo prebuild --platform ios --clean

WORKSPACE="$(find "$MOBILE_DIR/ios" -maxdepth 1 -name '*.xcworkspace' | head -n 1)"
if [[ -z "$WORKSPACE" ]]; then
  echo "error: no .xcworkspace in $MOBILE_DIR/ios after prebuild" >&2
  exit 1
fi
SCHEME="$(basename "$WORKSPACE" .xcworkspace)"
DERIVED_DATA="$MOBILE_DIR/ios/build"
ARCHS="${IOS_SIMULATOR_ARCHS:-arm64}"

# The JS bundle is built inside xcodebuild, so the Clerk key must be in its environment too.
"$SCRIPT_DIR/with-clerk-env.sh" xcodebuild \
  -workspace "$WORKSPACE" \
  -scheme "$SCHEME" \
  -configuration Release \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$DERIVED_DATA" \
  "ARCHS=$ARCHS" \
  ONLY_ACTIVE_ARCH=NO \
  build

APP_PATH="$(find "$DERIVED_DATA/Build/Products/Release-iphonesimulator" -maxdepth 1 -name '*.app' | head -n 1)"
if [[ -z "$APP_PATH" ]]; then
  echo "error: expected a .app in $DERIVED_DATA/Build/Products/Release-iphonesimulator" >&2
  exit 1
fi

echo "Built iOS Simulator app: $APP_PATH"
