import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExpoConfig } from 'expo/config'
import { appVersion } from './scripts/app-version.js'

// The Loop Now release version in a release build (LOOP_NOW_APP_VERSION, from scripts/build-android-release.sh), else
// 0.1.0; the Android versionCode is made from it and grows with it (scripts/app-version.js).
const { versionName: APP_VERSION, versionCode: ANDROID_VERSION_CODE } = appVersion(process.env.LOOP_NOW_APP_VERSION)

// CFBundleVersion of the iOS build. App Store Connect needs a higher one for every upload;
// scripts/build-ios-testflight.sh sets it from the builds already there.
const IOS_BUILD_NUMBER_ENV = 'LOOP_NOW_IOS_BUILD_NUMBER'

function resolveIosBuildNumber(): string {
  const configured = (process.env[IOS_BUILD_NUMBER_ENV] ?? '').trim()
  if (!configured) return '1'
  if (!/^[1-9][0-9]*$/.test(configured)) {
    throw new Error(`${IOS_BUILD_NUMBER_ENV} must be a positive whole number, got "${configured}"`)
  }
  return configured
}

function resolveGoogleServicesFile(): string | undefined {
  const configured = (process.env.GOOGLE_SERVICES_JSON ?? '').trim()
  if (configured) {
    const expanded = configured.startsWith('~/')
      ? path.join(os.homedir(), configured.slice(2))
      : configured
    return path.resolve(expanded)
  }
  const defaultPath = path.join(os.homedir(), '.config', 'loop-now', 'firebase', 'google-services.json')
  return fs.existsSync(defaultPath) ? defaultPath : undefined
}

const googleServicesFile = resolveGoogleServicesFile()

// Apple Developer team of the Loop Now app; Xcode signs automatically with it (no profiles by hand).
const APPLE_TEAM_ID = 'JNDYTJC597'

const config: ExpoConfig = {
  name: 'Loop Now',
  slug: 'loop-now',
  version: APP_VERSION,
  orientation: 'portrait',
  scheme: 'loopnow',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  ios: {
    bundleIdentifier: 'app.loopnow.mobile',
    buildNumber: resolveIosBuildNumber(),
    appleTeamId: APPLE_TEAM_ID,
    supportsTablet: false,
    config: {
      // Only standard HTTPS: no export compliance documents for TestFlight and the App Store.
      usesNonExemptEncryption: false,
    },
  },
  android: {
    package: 'app.loopnow.mobile',
    versionCode: ANDROID_VERSION_CODE,
    ...(googleServicesFile ? { googleServicesFile } : {}),
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundColor: '#111317',
    },
    softwareKeyboardLayoutMode: 'resize',
  },
  plugins: [
    'expo-secure-store',
    'expo-localization',
    'expo-status-bar',
    [
      'expo-notifications',
      {
        color: '#0066DB',
        defaultChannel: 'approvals',
        // aps-environment in the entitlements; Xcode switches it to production when it exports
        // an archive for TestFlight or the App Store.
        mode: 'development',
      },
    ],
    [
      'expo-splash-screen',
      {
        image: './assets/splash-icon.png',
        backgroundColor: '#111317',
        imageWidth: 200,
      },
    ],
    'expo-web-browser',
    // Sign in with Apple goes through Clerk's browser hand-off like Google and GitHub (shown only when
    // the Clerk instance has Apple on): no native Sign in with Apple entitlement, which the App ID does
    // not have.
    ['@clerk/expo', { appleSignIn: false }],
    './plugins/withStandaloneDebugApk',
    './plugins/withAutomaticSigning',
  ],
  extra: {
    appVersion: APP_VERSION,
  },
}

export default config
