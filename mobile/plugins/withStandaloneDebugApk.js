// Expo config plugin: when EXPO_STANDALONE_DEBUG=1 is set (used by scripts/build-android-debug.sh),
// clear React Native's debuggableVariants in android/app/build.gradle so the debug APK bundles JS and
// assets directly and can run on an emulator or phone without a live Metro server.
const { withAppBuildGradle } = require('expo/config-plugins')

function withStandaloneDebugApk(config) {
  if (process.env.EXPO_STANDALONE_DEBUG !== '1') {
    return config
  }
  return withAppBuildGradle(config, (modConfig) => {
    const contents = modConfig.modResults.contents
    if (contents.includes('debuggableVariants = []')) {
      return modConfig
    }
    const updated = contents.replace(
      /react\s*\{/,
      'react {\n    debuggableVariants = []',
    )
    modConfig.modResults.contents = updated
    return modConfig
  })
}

module.exports = withStandaloneDebugApk
