# Loop Now Mobile App

Mobile shell for Loop Now on Android and iOS, built with Expo SDK 58, React Native, and TypeScript.
Both platforms use the bundle / application id `app.loopnow.mobile`.

## Features

- Sign in or create an account with Loop Now (Clerk native Expo SDK: Google and GitHub OAuth via the system browser (Chrome Custom Tabs on Android, an authentication session on iOS) returning to `loopnow://sso-callback`, plus email verification code). Native OAuth requires `loopnow://sso-callback` in Clerk Dashboard under **Configure › Native applications › Allowlist for mobile SSO redirect**.
- Sign in with Apple (`oauth_apple`) the same way as Google and GitHub, through the browser hand-off. The button shows only when the Clerk instance has Apple turned on (the app reads the instance settings Clerk loads at start), so nothing changes until Apple is set up there. There is no native Sign in with Apple entitlement (`appleSignIn: false` in [`app.config.ts`](app.config.ts)).
- “Look around first” on the sign-in screen opens the hosted demo of the console, `https://loop-now.app/demo/`, in the app's browser view (Safari View Controller on iOS, Custom Tabs on Android): sample data and canned replies, no account needed.
- List your computers from `https://relay.loop-now.app/v1/app/hosts` with online/offline state, last-seen timestamps, pull-to-refresh, foreground refresh, and 30-second refresh while visible.
- Open an online computer in a sandboxed WebView through `POST /v1/app/open/{hostId}` (sending `<model> · Loop Now app` as `deviceName`), reusing the host's device session cookie on subsequent launches and re-pairing automatically if the host answers 401 / not paired.
- Keep one mounted WebView per opened computer and map Android Back (an edge swipe on iOS) to WebView history back before returning to the computers list. When the console draws its own phone top bar (it says so over the bridge), the app hides its header and the console's drawer switches computers, goes back to all computers, reloads and opens the app settings; for an older console the app keeps its header with the switcher.
- Enforce a strict WebView URL allowlist (`https://<host>` and the Loop Now relay only; `file://` and script schemes are blocked; other links open in the system browser; frames inside the console load in place).
- Push notifications through Firebase Cloud Messaging on Android and APNs on iOS (`expo-notifications`): asks for the notification permission after sign-in, registers the FCM token or the APNs device token with `POST /v1/app/push-tokens` (including device name, app version, locale, selected event kinds, and on iOS the APNs `environment`: `sandbox` for development and simulator builds, `production` for TestFlight and App Store builds), creates localized Android notification channels and iOS notification categories (`approvals`, `questions`, `tasks`, `replies`), re-registers on token/language/switch changes, shows an in-app banner while in the foreground, routes notification taps (from killed, background, or foreground states) directly to the computer and console path in its WebView, and unregisters (deleting the FCM token, or unregistering from APNs) before signing out of Clerk. While the relay does not accept iOS tokens yet (`400`), Settings says notifications start once it is updated.
- Settings screen with signed-in account info, master and per-kind notification switches, link to the system notification settings, sign-out (unregistering push and clearing session, paired-host state, and WebView cookies), app version, and navigation back to the computers list.
- Delete the account in Settings › Account › Delete account (App Store guideline 5.1.1(v)). After two confirmations (the second names what goes: this Loop Now account, the computers' registrations, this phone's notifications), the app calls the relay's `DELETE /v1/app/account` with a freshly fetched session token (retrying a busy computer as `Retry-After` says, and a `502 upstream_error` with backoff), and only after `204` deletes the Clerk user with Clerk's own client call (`user.delete()`), then clears the phone's session state and signs out. It never unregisters or registers the phone with the relay afterwards: the relay already forgot it, and a call would make a new, empty account. On any error the Clerk user stays and Settings says the account was kept; trying again is safe. It needs “users can delete their own account” on in the Clerk instance (on in both instances, see below).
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

## Production sign-in (Clerk production instance)

The app signs in against the Clerk instance whose publishable key it was built with (`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`, baked in at build time). Today every build uses the development instance. The relay accepts session tokens of both instances (relay `docs/api.md`, “Which Clerk instances”), and a person's relay account, computers and notifications stay the same across the switch. Switching the app is a release decision: the steps below are written down here but not done.

1. **Clerk production, Configure › Native applications** (instance `clerk.loop-now.app`):
   - Native API on.
   - Allowlist for mobile SSO redirect: `loopnow://sso-callback` (the app's `scheme` plus the callback path in [`src/auth/sso.ts`](src/auth/sso.ts)).
   - Android: package `app.loopnow.mobile` with the release certificate's SHA-256 (see [The Android release APK](#the-android-release-apk)): `DC:E9:E8:4A:7B:17:6E:D0:EE:67:84:3B:0C:72:93:55:75:AE:DE:E8:82:04:B6:B7:39:4B:27:80:BC:D4:BD:03`.
   - iOS: App ID prefix (team) `JNDYTJC597` and bundle id `app.loopnow.mobile`.
2. **Clerk production, sign-in methods**: email code, Google, GitHub, and Apple (Sign in with Apple needs an Apple Services ID and key in the Apple Developer account; until Apple is on, the app hides its button). **Restrictions**: users can delete their own account (needed by Settings › Delete account).
3. **The key**: the production publishable key is public (it names the instance's Frontend API): `pk_live_Y2xlcmsubG9vcC1ub3cuYXBwJA`.
   - Android release APK: set the repository secret `CLERK_PUBLISHABLE_KEY` to it (the release workflow passes that secret to the build as `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`). The next release builds the app against production.
   - iOS (TestFlight and App Store builds are made on the build Mac): run the upload with the key in the environment, which [`scripts/with-clerk-env.sh`](scripts/with-clerk-env.sh) keeps instead of reading `~/.config/loop-now/clerk.env`: `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_live_Y2xlcmsubG9vcC1ub3cuYXBwJA npm run ios:testflight`. Leave `clerk.env` on the development key for local builds and the emulator.
4. **Check after the switch**: sign in with each method on a release build, and delete a test account end to end. People signed in to an older build stay signed in to the development instance until they sign out; their relay account is the same.

What each instance allows can be read without a key from its public environment, for example:

```sh
curl -s https://clerk.loop-now.app/v1/environment \
  | jq '{deleteSelf: .user_settings.actions.delete_self, apple: .user_settings.social.oauth_apple.enabled}'
```

On 2026-12-08 both instances (production `clerk.loop-now.app` and development) answered `delete_self: true` with Apple not set up.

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

Build the standalone debug APK (embeds the JS bundle and assets so it launches on an emulator or phone without a running Metro server, signed with Android's debug keystore; for testing, not for users, see [the release APK](#the-android-release-apk)):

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

## The Android release APK

Every Loop Now release carries the Android app as `LoopNow-android.apk`; `https://github.com/AI-for-anyone/loop-now/releases/latest/download/LoopNow-android.apk` is always the newest. The `android` job of [`.github/workflows/release.yml`](../.github/workflows/release.yml) builds it for the release version, on tag pushes and manual runs alike. To build it on a Mac (prerequisites as for the debug APK, plus the release key below):

```sh
cd mobile
npm run android:release -- 0.4.70   # the Loop Now version; without one the app is 0.1.0
```

[`scripts/build-android-release.sh`](scripts/build-android-release.sh) runs `expo prebuild --platform android --clean` and a Gradle release build (JS bundle embedded, no Expo or EAS servers) with the same inputs as the debug APK, then [`scripts/sign-android-release.sh`](scripts/sign-android-release.sh) signs it with the release key (APK Signature Scheme v2 and v3) using `apksigner` and checks the signature, the certificate, the package and the version. The APK is written to `mobile/build/android-release/LoopNow-android.apk` (git-ignored; set `ANDROID_RELEASE_OUTPUT_DIR` to change it). It holds native code for `arm64-v8a` and `armeabi-v7a` (phones); set `ANDROID_ARCHS` to change that. A release build needs the Firebase file: without it there would be no push.

- **Version.** `versionName` is the Loop Now version (`LOOP_NOW_APP_VERSION`, which the script sets). Android installs an APK over the installed app only when its `versionCode` is not lower, so it grows with the version, a beta below its release: `((major × 1000 + minor) × 1000 + patch) × 100`, plus `N` for `-beta.N` or `99` for a release (0.4.70 → 407099, 0.5.0-beta.1 → 500001, 0.5.0 → 500099; [`scripts/app-version.js`](scripts/app-version.js)). Builds without a version are 0.1.0 (100099).
- **The release key.** On the build Mac it lives outside the repository in `~/.config/loop-now/android/` (folder `0700`, files `0600`): `loopnow-release.p12` (PKCS12 keystore, alias `loopnow`, RSA 4096, valid until 2056) and `release.env` (`ANDROID_KEYSTORE_PASSWORD=…`, also the key's password, and `ANDROID_KEY_ALIAS=loopnow`). The environment variables `ANDROID_KEYSTORE` (the file), `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_ALIAS` take precedence. The release workflow has them as the repository secrets `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD`, next to `ANDROID_GOOGLE_SERVICES_JSON_BASE64` (the Firebase file) and `CLERK_PUBLISHABLE_KEY`. GitHub never shows a secret again, so the Mac's folder is the only copy that can be read: keep a backup of both files somewhere safe.
- **The release certificate** (public; the signing script checks it):

  ```text
  SHA-256  DC:E9:E8:4A:7B:17:6E:D0:EE:67:84:3B:0C:72:93:55:75:AE:DE:E8:82:04:B6:B7:39:4B:27:80:BC:D4:BD:03
  SHA-1    E4:88:87:9C:2F:9E:37:8C:CE:28:9F:35:78:63:6A:34:AE:F4:5D:6E
  ```

- **Losing the key means no updates.** Android installs an update only when it is signed with the same key as the installed app. With a lost or new key, no release could update the app again: every phone would have to uninstall it (losing its sign-in and settings) and install it anew. Never replace or commit the key.
- **Debug builds.** `npm run android:apk` signs with the Android debug key of whoever builds it. A phone with such a build must uninstall it once before it installs a release APK (Android refuses an update signed with another key), and the other way round.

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
- No Sign in with Apple entitlement: Sign in with Apple goes through Clerk's browser hand-off like Google and GitHub, so the App ID needs no Sign in with Apple capability.
- `ITSAppUsesNonExemptEncryption` is `false` (standard HTTPS only).
- APNs keys stay on the relay. The app build needs no APNs key.

## Uploading an iOS build to TestFlight

Prerequisites on macOS: Xcode, CocoaPods, Node 24 on `PATH`, the Clerk key as above, and:

- In Xcode › Settings › Accounts, an Apple ID that is a member of team `JNDYTJC597` (its Teams list shows that team). The export signs through it: Xcode uses a cloud-managed distribution certificate, which App Store Connect does not let App Manager API keys use (the export fails with “Cloud signing permission error”).
- An App Store Connect **team API key** (the App Manager role is enough) for the build number, the upload and the status calls. The key file and its IDs stay outside the repository, in `~/.config/loop-now/apple/` (folder `0700`, files `0600`):

```text
~/.config/loop-now/apple/AuthKey_<KEY_ID>.p8          the API key as downloaded from App Store Connect
~/.config/loop-now/apple/app-store-connect.env        ASC_KEY_ID=<KEY_ID>
                                                      ASC_ISSUER_ID=<issuer ID>
```

[`scripts/with-app-store-connect-env.sh`](scripts/with-app-store-connect-env.sh) reads only these settings (plus optional `ASC_KEY_PATH`, `ASC_BUNDLE_ID`, `ASC_INTERNAL_GROUP`); variables already set in the environment win. Nothing in this folder reads the key file: it is passed by path to Apple's `altool`, which uploads the IPA and makes the short-lived token for App Store Connect API calls (`altool --generate-jwt`).

```sh
cd mobile
npm run ios:testflight               # build, check and upload the next build
npm run ios:testflight -- --no-upload  # build and check only
```

[`scripts/build-ios-testflight.sh`](scripts/build-ios-testflight.sh):

1. Takes the build number (`CFBundleVersion`) from `IOS_BUILD_NUMBER`, or asks App Store Connect for the highest uploaded build of the app and adds one (`1` for the first). The version (`CFBundleShortVersionString`) is `version` in [`app.config.ts`](app.config.ts).
2. Runs `expo prebuild --platform ios --clean` with that build number (`LOOP_NOW_IOS_BUILD_NUMBER`).
3. Archives the Release configuration for devices without signing it: development signing would need a device registered on the team, and the export signs everything for distribution anyway. The archived app then gets an ad-hoc signature (no Apple identity) carrying its entitlements file, because the export keeps only the entitlements it finds in the app's signature.
4. Exports an IPA for App Store Connect (`method` `app-store-connect`, team `ios.appleTeamId`) with Xcode automatic signing (`-allowProvisioningUpdates`, through the Apple ID in Xcode): Xcode makes or reuses the distribution certificate and the App Store profile, and the distribution signature sets `aps-environment` to `production`.
5. Checks the IPA: the build number, `aps-environment` `production`, `ITSAppUsesNonExemptEncryption` `false`.
6. Uploads it with `altool --upload-package` (skipped with `--no-upload`).

The archive, the IPA and the logs go to `mobile/build/ios-testflight/<build number>/` (git-ignored; set `IOS_TESTFLIGHT_OUTPUT_DIR` to change it). The release build has no dev menu and no dev client, embeds the JS bundle, and registers its push token for the APNs `production` environment. CI does not build iOS releases.

After an upload, Apple processes the build for a few minutes. Follow it, and make it available to internal testers, with:

```sh
npm run app-store-connect -- build <build number>   # processing state, encryption answer, TestFlight state, groups
npm run app-store-connect -- internal-group         # once per app: internal group "Loop Now team" with access to
                                                    # every build, holding the team's account holder
```

`internal-group` reads the team's account holder from App Store Connect and adds that user to the group; it prints no names or email addresses. Members of the group install builds with the TestFlight app on their iPhone. Nothing here submits the app for App Store review or adds external testers.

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
