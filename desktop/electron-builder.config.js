// Packages macOS arm64 (a DMG plus the zip used for updates; signed with Developer ID and notarized in release builds, ad-hoc signed
// otherwise) and Windows x64 (an NSIS installer, unsigned).
// LOOP_NOW_DESKTOP_BUNDLE points at the platform directory of the server release bundle (the output of scripts/release/build.sh; on Windows
// the set built around loop-server.exe), and the whole directory goes into Resources/server (resources\server on Windows).
// JS rather than YAML: in YAML, ${env.…} is expanded only after paths are resolved, so an absolute path would get appended to the project directory.
const { execFileSync } = require('node:child_process')
const { notarizing } = require('./scripts/notarize.js')

const bundle = process.env.LOOP_NOW_DESKTOP_BUNDLE
if (!bundle) throw new Error('LOOP_NOW_DESKTOP_BUNDLE is not set: point it at the platform directory of the server release bundle')

// macOS signing. With the signing secrets, release.yml imports the Developer ID Application certificate into a temporary keychain and sets
// LOOP_NOW_CODESIGN_IDENTITY (its SHA-1) and CSC_KEYCHAIN (scripts/release/macos-signing.sh): the app is then signed with the hardened
// runtime and a secure timestamp, notarized with the App Store Connect API key in APPLE_API_KEY (the .p8 file), APPLE_API_KEY_ID and
// APPLE_API_ISSUER, and stapled by the afterSign hook (scripts/notarize.js), so it opens without "Open Anyway"; release.yml then has
// scripts/notarize.js do the same for the DMG. Without an identity (local builds, forks) the app is ad-hoc signed and not notarized, as
// before. LOOP_NOW_NOTARIZE=false (release.yml's notarize input, off only for trial builds) keeps the Developer ID signature, hardened
// runtime and entitlements but leaves out notarization, which can take Apple hours; Gatekeeper refuses a downloaded copy of such a build.
const codesignIdentity = process.env.LOOP_NOW_CODESIGN_IDENTITY || '-'
const developerId = codesignIdentity !== '-'
const notarize = notarizing(process.env) && developerId
if (notarize) {
  const missing = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'].filter((name) => !process.env[name])
  if (missing.length > 0) throw new Error(`LOOP_NOW_CODESIGN_IDENTITY is set, but a Developer ID build must also be notarized: set ${missing.join(', ')}`)
}

// Use the macOS 26+ Icon Composer bundle (.icon) when Xcode 26+ actool is available so macOS Tahoe
// renders native Liquid Glass (Assets.car + CFBundleIconName), and fall back to build/icon.icns on
// older build hosts.
function resolveMacIcon() {
  if (process.platform !== 'darwin') return 'build/icon.icns'
  try {
    const out = execFileSync('xcrun', ['actool', '--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const match = out.match(/<key>short-bundle-version<\/key>\s*<string>(\d+)/)
    if (match && Number(match[1]) >= 26) return 'build/icon.icon'
  } catch {
    // Fall back to precompiled .icns when Xcode 26+ actool is unavailable.
  }
  return 'build/icon.icns'
}

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'io.github.ai-for-anyone.loop-now',
  productName: 'Loop Now',
  copyright: 'Copyright © 2026 Loop Now contributors',
  directories: { output: '../.local-build/desktop', buildResources: 'build' },
  files: ['package.json', 'dist/**/*.js', '!dist/**/*.test.js', 'static/**', 'assets/**'],
  extraResources: [{ from: bundle, to: 'server' }],
  // macOS: loop-now-desktop-<version>-mac-arm64.dmg/.zip; Windows: loop-now-desktop-<version>-win-x64.exe.
  artifactName: 'loop-now-desktop-${version}-${os}-${arch}.${ext}',
  mac: {
    target: [
      { target: 'dmg', arch: 'arm64' },
      { target: 'zip', arch: 'arm64' },
    ],
    category: 'public.app-category.developer-tools',
    icon: resolveMacIcon(),
    minimumSystemVersion: '12.0',
    // Ad-hoc builds keep the hardened runtime off: under ad-hoc signing it would refuse to load the frameworks Electron ships with their own
    // signatures.
    identity: codesignIdentity,
    hardenedRuntime: developerId,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    // The binaries in loopctl-dist are payloads the server checks against its manifest (size, SHA-256) before handing them to Agents. Signing
    // them here would change their contents and the server would then refuse to start: the macOS ones are signed before the manifest is
    // written (with the same Developer ID in release builds, see LOOP_NOW_CODESIGN_IDENTITY in scripts/release/build.sh; otherwise only by
    // the Go linker). Resources/bin/loopctl is a link to one of them, and signing it would follow the link and modify the original file.
    signIgnore: ['/Contents/Resources/server/loopctl-dist/', '/Contents/Resources/bin/'],
    // Checked after the DMG is notarized too (release.yml), rather than here before notarization.
    gatekeeperAssess: false,
    // electron-builder's own notarization gives up on the first network error during Apple's wait, which can last an hour; the afterSign
    // hook below asks again instead.
    notarize: false,
  },
  dmg: { title: 'Loop Now' },
  // Windows x64: NSIS installer. Unsigned (no certificate): SmartScreen shows "Windows protected your PC" and the user has to click
  // "More info → Run anyway"; that is the only way until signing is in place. The signtool settings (certificateFile etc.) go here then.
  win: {
    target: [{ target: 'nsis', arch: 'x64' }],
    icon: 'build/icon.ico',
    // Without a certificate, electron-builder skips signing. publisherName is not set: electron-updater verifies the update package's
    // signature only when it is set (and it only notifies anyway, it never installs automatically; see src/updates.ts).
  },
  nsis: {
    // Wizard-style install (not one-click), installed for the current user (%LOCALAPPDATA%\Programs\Loop Now, no administrator needed),
    // and the install directory can be changed.
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    allowElevation: false,
    // Run right after installing. Uninstalling deletes no data: neither the shell's own data (%APPDATA%\Loop Now) nor the profile
    // directories (%LOCALAPPDATA%\Loop Now).
    runAfterFinish: true,
    deleteAppDataOnUninstall: false,
    shortcutName: 'Loop Now',
    uninstallDisplayName: 'Loop Now',
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
    // Upgrading does not require quitting the old version first: the installer itself ends the running app (electron-builder's default
    // behavior), and the shell stops the server.
    artifactName: 'loop-now-desktop-${version}-${os}-${arch}.${ext}',
  },
  // The shell uses Electron only to run its own main process; the server's own Node work (the plugin host) uses the bundled official Node, so Electron
  // is never needed as Node.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
    resetAdHocDarwinSignature: true,
  },
  // macOS gets a fixed link at Resources/bin/loopctl pointing to the current version's loopctl; Windows gets loopctl-windows-amd64.exe copied
  // to resources\bin\loopctl.exe (used by the tray item "安装命令行工具" (Install Command Line Tool…): macOS links /usr/local/bin/loopctl to
  // the former, Windows adds the latter's directory to the user PATH).
  afterPack: './scripts/after-pack.js',
  // Developer ID builds: notarize the signed app and staple the ticket to it before it goes into the DMG and the zip.
  afterSign: notarize ? './scripts/notarize.js' : undefined,
  // electron-updater reads Resources/app-update.yml to find updates: GitHub Releases, stable releases and pre-releases alike (for the channel
  // trade-offs see src/updates.ts).
  // With no channel set, the update info files are latest-mac.yml (macOS) and latest.yml (Windows), in pre-releases too:
  // electron-updater looks for rc-mac.yml/rc.yml first and falls back to the latest ones.
  // This only packages and does not upload (--publish never); the Release is created by release.yml, and the tag decides whether it is a pre-release.
  publish: { provider: 'github', owner: 'AI-for-anyone', repo: 'loop-now' },
}
