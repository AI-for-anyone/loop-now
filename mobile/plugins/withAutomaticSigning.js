// Expo config plugin: sets CODE_SIGN_STYLE = Automatic on the app target, so Xcode makes and renews
// the certificates and provisioning profiles itself for the team in ios.appleTeamId (development
// builds, and archives for TestFlight). Nothing is signed by hand and no profile lives in the repo.
const { withXcodeProject } = require('expo/config-plugins')

function withAutomaticSigning(config) {
  return withXcodeProject(config, (modConfig) => {
    const project = modConfig.modResults
    const bundleId = modConfig.ios?.bundleIdentifier
    const configurations = project.pbxXCBuildConfigurationSection()
    for (const key of Object.keys(configurations)) {
      const buildSettings = configurations[key]?.buildSettings
      if (!buildSettings || !buildSettings.PRODUCT_BUNDLE_IDENTIFIER) continue
      const identifier = String(buildSettings.PRODUCT_BUNDLE_IDENTIFIER).replace(/^"|"$/g, '')
      if (bundleId && identifier !== bundleId) continue
      buildSettings.CODE_SIGN_STYLE = 'Automatic'
    }
    return modConfig
  })
}

module.exports = withAutomaticSigning
