import type { ExpoConfig } from 'expo/config'

const APP_VERSION = '0.1.0'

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
