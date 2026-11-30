# Loop Now Mobile App

Android-first mobile shell for Loop Now built with Expo SDK 58, React Native, and TypeScript.
The code is cross-platform (`app.loopnow.mobile`); Android is the active build and verification target for M1.

## Features (M1)

- Sign in or create an account with Loop Now (Clerk native Expo SDK: Google and GitHub OAuth via system browser / Chrome Custom Tabs returning to `loopnow://sso-callback`, plus email verification code). Native OAuth requires `loopnow://sso-callback` in Clerk Dashboard under **Configure › Native applications › Allowlist for mobile SSO redirect**.
- List your computers from `https://relay.loop-now.app/v1/app/hosts` with online/offline state, last-seen timestamps, pull-to-refresh, foreground refresh, and 30-second refresh while visible.
- Open an online computer in a sandboxed WebView through `POST /v1/app/open/{hostId}` (sending `<model> · Loop Now app` as `deviceName`), reusing the host's device session cookie on subsequent launches and re-pairing automatically if the host answers 401 / not paired.
- Keep one mounted WebView per opened computer, switch computers from the top header, and map Android Back to WebView history back before returning to the computers list.
- Enforce a strict WebView URL allowlist (`https://<host>` and the Loop Now relay only; `file://` and script schemes are blocked; other links open in the system browser).
- Settings screen with signed-in account info, sign-out (clearing session and paired-host state), app version, and navigation back to the computers list.
- Light/dark appearance from the system theme and English/Chinese copy from the device language.

## Environment variables and keys

No credentials or populated `.env` files are committed to this repository. See [`.env.example`](.env.example).

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` | Yes (at build time) | — | Public Clerk publishable key (`pk_...`) for the Loop Now Clerk instance. |
| `EXPO_PUBLIC_RELAY_URL` | No | `https://relay.loop-now.app` | Override only for local relay testing. |

On a local build machine, place the Clerk key in `~/.config/loop-now/clerk.env` (`0600`):

```sh
CLERK_PUBLISHABLE_KEY=pk_test_...
```

The wrapper script [`scripts/with-clerk-env.sh`](scripts/with-clerk-env.sh) reads `CLERK_PUBLISHABLE_KEY` (or `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`) from `~/.config/loop-now/clerk.env` into `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` without printing key values.

## Continuous Native Generation (CNG)

Generated `mobile/android/` and `mobile/ios/` folders are gitignored and reproduced from [`app.config.ts`](app.config.ts) via `npx expo prebuild`. Keeping native folders out of git avoids committing large generated build trees while preserving clean cross-platform native configuration.

All builds are local; do not run `npx expo login` or EAS.

## Checks

```sh
cd mobile
npm ci
npm run typecheck
npm run lint
npm test
```

## Building a standalone Android debug APK

Prerequisites on macOS:

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=$HOME/Library/Android/sdk
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
```

Build the standalone debug APK (embeds the JS bundle and assets so it launches on an emulator or phone without a running Metro server, signed with Android's debug keystore):

```sh
cd mobile
npm run android:apk
```

By default this builds for `arm64-v8a` (Apple Silicon emulators and modern Android phones); pass `ANDROID_ARCHS=armeabi-v7a,arm64-v8a,x86_64` for a multi-ABI APK.
On the first local build, Gradle automatically downloads the NDK and Android SDK platform/build-tools versions required by Expo SDK 58 (as long as SDK licenses are accepted in `$ANDROID_HOME/licenses`).

The output APK is written to:

```text
mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

## Running on the Android emulator

Create an AVD once (using the installed Android 36 arm64 system image):

```sh
echo "no" | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd \
  -n loopnow-api36 \
  -k "system-images;android-36;google_apis;arm64-v8a"
```

Start the emulator, install the debug APK, and launch the app:

```sh
"$ANDROID_HOME/emulator/emulator" -avd loopnow-api36 -no-snapshot-save -gpu swiftshader_indirect &
adb wait-for-device
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n app.loopnow.mobile/.MainActivity
```

For interactive development with Metro fast refresh instead of a standalone APK:

```sh
cd mobile
npm run android
```
