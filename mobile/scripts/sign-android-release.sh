#!/usr/bin/env bash
# Signs an Android APK of the Loop Now app with the Loop Now release key and checks the result.
#
#   scripts/sign-android-release.sh <input.apk> <output.apk> [<version>]
#
# The key: ANDROID_KEYSTORE (the PKCS12 keystore file), ANDROID_KEYSTORE_PASSWORD (also the key's password) and
# ANDROID_KEY_ALIAS (default loopnow). What is not set comes from ~/.config/loop-now/android/: loopnow-release.p12 and
# release.env (ANDROID_KEYSTORE_PASSWORD=…, ANDROID_KEY_ALIAS=…). Nothing here prints them; apksigner reads the
# password from the environment, not the command line.
#
# Signed with APK Signature Scheme v2 and v3 (v1 only if the APK still runs on Android before 7.0), with Android's own
# signature in the input replaced. Then checked: the signatures verify, one signer, whose certificate's SHA-256 is the
# Loop Now release certificate (ANDROID_RELEASE_CERT_SHA256 to check another key), package app.loopnow.mobile, the
# versionName and versionCode of <version> (scripts/app-version.js; default 0.1.0), and the zip alignment (native
# libraries on 16 KB pages).
set -euo pipefail

# The Loop Now release certificate (CN=Loop Now, OU=Android, O=Loop Now; valid until 2056). Also in mobile/README.md.
RELEASE_CERT_SHA256="dce9e84a7b176ed0ee67843b0c72935575aedee88204b6b7394b2780bcd4bd03"
PACKAGE="app.loopnow.mobile"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "usage: $0 <input.apk> <output.apk> [<version>]" >&2
  exit 2
fi
INPUT="$1"
OUTPUT="$2"
read -r VERSION_NAME VERSION_CODE < <(node "$SCRIPT_DIR/app-version.js" "${3:-}")
if [[ ! -f "$INPUT" ]]; then
  echo "error: no APK at $INPUT" >&2
  exit 1
fi

if [[ -z "${JAVA_HOME:-}" && -d "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home" ]]; then
  export JAVA_HOME="/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"
fi
if [[ -n "${JAVA_HOME:-}" ]]; then
  export PATH="$JAVA_HOME/bin:$PATH"
fi
if [[ -z "${ANDROID_HOME:-}" && -d "$HOME/Library/Android/sdk" ]]; then
  export ANDROID_HOME="$HOME/Library/Android/sdk"
fi
BUILD_TOOLS_VERSION="$(ls "${ANDROID_HOME:?ANDROID_HOME is not set}/build-tools" 2>/dev/null | sort -V | tail -n 1)"
if [[ -z "$BUILD_TOOLS_VERSION" ]]; then
  echo "error: no Android build-tools in $ANDROID_HOME/build-tools" >&2
  exit 1
fi
BUILD_TOOLS="$ANDROID_HOME/build-tools/$BUILD_TOOLS_VERSION"

KEY_DIR="$HOME/.config/loop-now/android"
if [[ -z "${ANDROID_KEYSTORE:-}" ]]; then
  ANDROID_KEYSTORE="$KEY_DIR/loopnow-release.p12"
fi
if [[ ! -f "$ANDROID_KEYSTORE" ]]; then
  echo "error: the release keystore is missing: set ANDROID_KEYSTORE or put it at $KEY_DIR/loopnow-release.p12" >&2
  exit 1
fi
# Only the two settings are read from release.env, and only those not already set.
if [[ -f "$KEY_DIR/release.env" ]]; then
  while IFS='=' read -r name value || [[ -n "$name" ]]; do
    value="${value%$'\r'}"
    case "$name" in
      ANDROID_KEYSTORE_PASSWORD) [[ -n "${ANDROID_KEYSTORE_PASSWORD:-}" ]] || ANDROID_KEYSTORE_PASSWORD="$value" ;;
      ANDROID_KEY_ALIAS) [[ -n "${ANDROID_KEY_ALIAS:-}" ]] || ANDROID_KEY_ALIAS="$value" ;;
    esac
  done < "$KEY_DIR/release.env"
fi
if [[ -z "${ANDROID_KEYSTORE_PASSWORD:-}" ]]; then
  echo "error: ANDROID_KEYSTORE_PASSWORD is not set and not in $KEY_DIR/release.env" >&2
  exit 1
fi
export ANDROID_KEYSTORE_PASSWORD
ANDROID_KEY_ALIAS="${ANDROID_KEY_ALIAS:-loopnow}"

# JAR signing (v1) only for an APK that still installs on Android before 7.0 (API level 24), which ignores v2 and v3.
min_sdk="$("$BUILD_TOOLS/aapt2" dump badging "$INPUT" | sed -n "s/^minSdkVersion:'\([0-9]*\)'$/\1/p")"
v1=false
if [[ -z "$min_sdk" || "$min_sdk" -lt 24 ]]; then v1=true; fi

mkdir -p "$(dirname "$OUTPUT")"
rm -f "$OUTPUT"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$ANDROID_KEYSTORE" --ks-type PKCS12 --ks-key-alias "$ANDROID_KEY_ALIAS" \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD --key-pass env:ANDROID_KEYSTORE_PASSWORD \
  --v1-signing-enabled "$v1" --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false \
  --out "$OUTPUT" "$INPUT"
unset ANDROID_KEYSTORE_PASSWORD

fail() {
  echo "error: $OUTPUT: $1" >&2
  rm -f "$OUTPUT"
  exit 1
}

verified="$("$BUILD_TOOLS/apksigner" verify --verbose --print-certs "$OUTPUT")" || fail "the signature does not verify"
grep -qx 'Verified using v2 scheme (APK Signature Scheme v2): true' <<<"$verified" || fail "not signed with APK Signature Scheme v2"
grep -qx 'Verified using v3 scheme (APK Signature Scheme v3): true' <<<"$verified" || fail "not signed with APK Signature Scheme v3"
grep -qx 'Number of signers: 1' <<<"$verified" || fail "not exactly one signer"
# Older apksigner prints "Signer #1 certificate SHA-256 digest: …", newer ones name the scheme ("V3.0 Signer: certificate …").
cert="$(sed -n -E 's/^(Signer #1|V[0-9.]+ Signer:) certificate SHA-256 digest: //p' <<<"$verified" | sort -u)"
expected_cert="$(tr -d ':' <<<"${ANDROID_RELEASE_CERT_SHA256:-$RELEASE_CERT_SHA256}" | tr 'A-F' 'a-f')"
[[ "$cert" == "$expected_cert" ]] || fail "signed by certificate ${cert:-(none found)}, not the release certificate $expected_cert"

badging="$("$BUILD_TOOLS/aapt2" dump badging "$OUTPUT" | sed -n 's/^package: //p')"
grep -qF "name='$PACKAGE'" <<<"$badging" || fail "the package is not $PACKAGE ($badging)"
grep -qF "versionCode='$VERSION_CODE'" <<<"$badging" || fail "the versionCode is not $VERSION_CODE ($badging)"
grep -qF "versionName='$VERSION_NAME'" <<<"$badging" || fail "the versionName is not $VERSION_NAME ($badging)"

"$BUILD_TOOLS/zipalign" -c -P 16 4 "$OUTPUT" || fail "not zip-aligned (native libraries on 16 KB pages)"

echo "Signed the Android release APK $VERSION_NAME (versionCode $VERSION_CODE) with the release certificate $cert:"
echo "$OUTPUT"
