import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ExpoConfig } from 'expo/config'

const APP_VERSION = '0.1.0'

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
    supportsTablet: false,
  },
  android: {
    package: 'app.loopnow.mobile',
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
    '@clerk/expo',
    './plugins/withStandaloneDebugApk',
  ],
  extra: {
    appVersion: APP_VERSION,
  },
}

export default config
