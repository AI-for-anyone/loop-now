#!/usr/bin/env bash
# Builds the Android release APK of the Loop Now app with local Java 17 and Android SDK toolchains (JS bundle embedded,
# never contacts Expo/EAS), then signs and checks it with the Loop Now release key (scripts/sign-android-release.sh).
#
#   scripts/build-android-release.sh [--unsigned] [<version>]
#
# <version> (or LOOP_NOW_APP_VERSION) is the Loop Now release version without the v, e.g. 0.4.70 or 0.5.0-beta.1: the
# APK's versionName, and its versionCode is made from it (scripts/app-version.js). Without one it is 0.1.0.
# Inputs as for the debug APK: the Clerk publishable key (scripts/with-clerk-env.sh) and the Firebase file
# (GOOGLE_SERVICES_JSON, default ~/.config/loop-now/firebase/google-services.json), which a release build must have.
# ANDROID_ARCHS picks the native code in the APK (default arm64-v8a,armeabi-v7a: phones).
#
# Output in ANDROID_RELEASE_OUTPUT_DIR (default build/android-release/): LoopNow-android.apk, the signed APK.
# --unsigned stops after Gradle, whose APK carries Android's debug signature, and prints its path; the release workflow
# signs it in a separate step, the only one that sees the key.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

SIGN=1
VERSION="${LOOP_NOW_APP_VERSION:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --unsigned) SIGN=0 ;;
    -h|--help) sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "error: unknown option $1" >&2; exit 2 ;;
    *) VERSION="$1" ;;
  esac
  shift
done

# The version is checked before anything is built.
read -r VERSION_NAME VERSION_CODE < <(node "$SCRIPT_DIR/app-version.js" "$VERSION")
export LOOP_NOW_APP_VERSION="$VERSION_NAME"

if [[ -z "${JAVA_HOME:-}" && -d "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home" ]]; then
  export JAVA_HOME="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
fi
if [[ -z "${ANDROID_HOME:-}" && -d "$HOME/Library/Android/sdk" ]]; then
  export ANDROID_HOME="$HOME/Library/Android/sdk"
fi
if [[ -n "${ANDROID_HOME:-}" ]]; then
  export ANDROID_SDK_ROOT="$ANDROID_HOME"
  export PATH="$ANDROID_HOME/platform-tools:$PATH"
fi
if [[ -n "${JAVA_HOME:-}" ]]; then
  export PATH="$JAVA_HOME/bin:$PATH"
fi
export EXPO_NO_TELEMETRY=1

DEFAULT_GOOGLE_SERVICES_FILE="$HOME/.config/loop-now/firebase/google-services.json"
if [[ -z "${GOOGLE_SERVICES_JSON:-}" && -f "$DEFAULT_GOOGLE_SERVICES_FILE" ]]; then
  export GOOGLE_SERVICES_JSON="$DEFAULT_GOOGLE_SERVICES_FILE"
fi
if [[ -z "${GOOGLE_SERVICES_JSON:-}" || ! -f "$GOOGLE_SERVICES_JSON" ]]; then
  echo "error: a release APK needs the Firebase file for push notifications: set GOOGLE_SERVICES_JSON or put it at $DEFAULT_GOOGLE_SERVICES_FILE" >&2
  exit 1
fi

OUTPUT_DIR="${ANDROID_RELEASE_OUTPUT_DIR:-$MOBILE_DIR/build/android-release}"
mkdir -p "$OUTPUT_DIR"
OUTPUT_DIR="$(cd "$OUTPUT_DIR" && pwd)"
rm -f "$OUTPUT_DIR/LoopNow-android.apk"

echo "Building the Android release APK $VERSION_NAME (versionCode $VERSION_CODE)"
cd "$MOBILE_DIR"
"$SCRIPT_DIR/with-clerk-env.sh" npx expo prebuild --platform android --clean --no-install

cd "$MOBILE_DIR/android"
ARCHS="${ANDROID_ARCHS:-arm64-v8a,armeabi-v7a}"
"$SCRIPT_DIR/with-clerk-env.sh" ./gradlew assembleRelease "-PreactNativeArchitectures=$ARCHS"

GRADLE_APK="$MOBILE_DIR/android/app/build/outputs/apk/release/app-release.apk"
if [[ ! -f "$GRADLE_APK" ]]; then
  echo "error: expected APK not found at $GRADLE_APK" >&2
  exit 1
fi

if [[ "$SIGN" == 0 ]]; then
  echo "Built the release APK (Android debug signature, not for users): $GRADLE_APK"
  exit 0
fi
"$SCRIPT_DIR/sign-android-release.sh" "$GRADLE_APK" "$OUTPUT_DIR/LoopNow-android.apk" "$VERSION_NAME"
