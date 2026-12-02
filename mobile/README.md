# Loop Now Mobile App

Mobile shell for Loop Now on Android and iOS, built with Expo SDK 58, React Native, and TypeScript.
Both platforms use the bundle / application id `app.loopnow.mobile`.

## Features

- Sign in or create an account with Loop Now (Clerk native Expo SDK: Google and GitHub OAuth via the system browser (Chrome Custom Tabs on Android, an authentication session on iOS) returning to `loopnow://sso-callback`, plus email verification code). Native OAuth requires `loopnow://sso-callback` in Clerk Dashboard under **Configure › Native applications › Allowlist for mobile SSO redirect**.
- List your computers from `https://relay.loop-now.app/v1/app/hosts` with online/offline state, last-seen timestamps, pull-to-refresh, foreground refresh, and 30-second refresh while visible.
- Open an online computer in a sandboxed WebView through `POST /v1/app/open/{hostId}` (sending `<model> · Loop Now app` as `deviceName`), reusing the host's device session cookie on subsequent launches and re-pairing automatically if the host answers 401 / not paired.
- Keep one mounted WebView per opened computer, switch computers from the top header, and map Android Back (an edge swipe on iOS) to WebView history back before returning to the computers list.
- Enforce a strict WebView URL allowlist (`https://<host>` and the Loop Now relay only; `file://` and script schemes are blocked; other links open in the system browser; frames inside the console load in place).
- Push notifications through Firebase Cloud Messaging on Android and APNs on iOS (`expo-notifications`): asks for the notification permission after sign-in, registers the FCM token or the APNs device token with `POST /v1/app/push-tokens` (including device name, app version, locale, selected event kinds, and on iOS the APNs `environment`: `sandbox` for development and simulator builds, `production` for TestFlight and App Store builds), creates localized Android notification channels and iOS notification categories (`approvals`, `questions`, `tasks`, `replies`), re-registers on token/language/switch changes, shows an in-app banner while in the foreground, routes notification taps (from killed, background, or foreground states) directly to the computer and console path in its WebView, and unregisters (deleting the FCM token, or unregistering from APNs) before signing out of Clerk. While the relay does not accept iOS tokens yet (`400`), Settings says notifications start once it is updated.
- Settings screen with signed-in account info, master and per-kind notification switches, link to the system notification settings, sign-out (unregistering push and clearing session, paired-host state, and WebView cookies), app version, and navigation back to the computers list.
- Light/dark appearance from the system theme and English/Chinese copy from the device language.

## Environment variables and keys

No credentials, `google-services.json`, or populated `.env` files are committed to this repository. See [`.env.example`](.env.example).

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` | Yes (at build time) | — | Public Clerk publishable key (`pk_...`) for the Loop Now Clerk instance. |
| `EXPO_PUBLIC_RELAY_URL` | No | `https://relay.loop-now.app` | Override only for local relay testing. |
| `GOOGLE_SERVICES_JSON` | For FCM Android builds | `~/.config/loop-now/firebase/google-services.json` | Path to the Firebase `google-services.json` file for `app.loopnow.mobile`. Read by `app.config.ts` during `expo prebuild` and never committed. |

On a local build machine, place the Clerk key in `~/.config/loop-now/clerk.env` (`0600`) and the Firebase Android config at `~/.config/loop-now/firebase/google-services.json` (`0600`):

```sh
CLERK_PUBLISHABLE_KEY=pk_test_...
```

The wrapper script [`scripts/with-clerk-env.sh`](scripts/with-clerk-env.sh) reads `CLERK_PUBLISHABLE_KEY` (or `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`) from `~/.config/loop-now/clerk.env` into `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` without printing key values, and exports `GOOGLE_SERVICES_JSON` from `~/.config/loop-now/firebase/google-services.json` when present.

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

## Building for the iOS Simulator

Prerequisites on macOS: Xcode (with an iOS Simulator runtime) and CocoaPods (`brew install cocoapods`), plus Node 24 on `PATH`.

```sh
cd mobile
npm run ios:sim
```

This runs `expo prebuild --platform ios --clean` (CocoaPods install included) and builds the Release configuration for the simulator: the JS bundle is embedded, so the app runs without Metro, and simulator builds are signed to run locally without an Apple account. Set `IOS_SIMULATOR_ARCHS` to change the architecture (default `arm64`). The app is written to:

```text
mobile/ios/build/Build/Products/Release-iphonesimulator/LoopNow.app
```

Install and launch it on a booted simulator:

```sh
xcrun simctl install booted mobile/ios/build/Build/Products/Release-iphonesimulator/LoopNow.app
xcrun simctl launch booted app.loopnow.mobile
```

For interactive development with Metro fast refresh, run `npm run ios` (`expo run:ios`).

### Signing and push on iOS

- Signing is Xcode automatic signing for team `JNDYTJC597` (`ios.appleTeamId` in [`app.config.ts`](app.config.ts); [`plugins/withAutomaticSigning.js`](plugins/withAutomaticSigning.js) sets `CODE_SIGN_STYLE = Automatic`). Xcode makes and renews certificates and provisioning profiles itself; none are made by hand or committed.
- The push entitlement `aps-environment` is `development` in the generated entitlements; Xcode switches it to `production` when it exports an archive for TestFlight or the App Store. The app tells the relay which APNs environment its token belongs to.
- No Sign in with Apple entitlement: the app signs in with email, Google, and GitHub.
- `ITSAppUsesNonExemptEncryption` is `false` (standard HTTPS only).
- APNs keys stay on the relay. Nothing in this folder needs or reads an Apple key file.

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
