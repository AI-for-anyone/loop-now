#!/usr/bin/env bash
# Builds a standalone Android debug APK (JS bundle embedded, signed with Android's debug keystore)
# using local Java 17 and Android SDK toolchains. Never contacts Expo/EAS.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ -z "${JAVA_HOME:-}" && -d "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home" ]]; then
  export JAVA_HOME="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
fi
if [[ -z "${ANDROID_HOME:-}" && -d "$HOME/Library/Android/sdk" ]]; then
  export ANDROID_HOME="$HOME/Library/Android/sdk"
fi
if [[ -n "${ANDROID_HOME:-}" ]]; then
  export ANDROID_SDK_ROOT="$ANDROID_HOME"
  export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
fi
if [[ -n "${JAVA_HOME:-}" ]]; then
  export PATH="$JAVA_HOME/bin:$PATH"
fi

export EXPO_STANDALONE_DEBUG=1
export EXPO_NO_TELEMETRY=1

DEFAULT_GOOGLE_SERVICES_FILE="$HOME/.config/loop-now/firebase/google-services.json"
if [[ -z "${GOOGLE_SERVICES_JSON:-}" && -f "$DEFAULT_GOOGLE_SERVICES_FILE" ]]; then
  export GOOGLE_SERVICES_JSON="$DEFAULT_GOOGLE_SERVICES_FILE"
fi
if [[ -z "${GOOGLE_SERVICES_JSON:-}" ]]; then
  echo "warning: GOOGLE_SERVICES_JSON is not set and $DEFAULT_GOOGLE_SERVICES_FILE was not found; FCM push notifications will be disabled in this APK" >&2
elif [[ ! -f "$GOOGLE_SERVICES_JSON" ]]; then
  echo "error: GOOGLE_SERVICES_JSON points to a missing file: $GOOGLE_SERVICES_JSON" >&2
  exit 1
fi

cd "$MOBILE_DIR"

"$SCRIPT_DIR/with-clerk-env.sh" npx expo prebuild --platform android --clean --no-install

cd "$MOBILE_DIR/android"
ARCHS="${ANDROID_ARCHS:-arm64-v8a}"
"$SCRIPT_DIR/with-clerk-env.sh" ./gradlew assembleDebug "-PreactNativeArchitectures=$ARCHS"

APK_PATH="$MOBILE_DIR/android/app/build/outputs/apk/debug/app-debug.apk"
if [[ ! -f "$APK_PATH" ]]; then
  echo "error: expected APK not found at $APK_PATH" >&2
  exit 1
fi

echo "Built debug APK: $APK_PATH"
