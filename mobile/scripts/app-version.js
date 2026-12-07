#!/usr/bin/env node
// The version of an app build. A release build carries the Loop Now release version (LOOP_NOW_APP_VERSION, set by
// scripts/build-android-release.sh); a build without one is 0.1.0.
//
// Android installs an APK over the installed app only when its versionCode is not lower, so the versionCode grows with
// the version, a beta below its release:
//   versionCode = ((major × 1000 + minor) × 1000 + patch) × 100 + (N for -beta.N, 99 for a release)
//   0.1.0 → 100099, 0.4.70 → 407099, 0.5.0-beta.1 → 500001, 0.5.0 → 500099
// Minor and patch go up to 999, N from 1 to 98, and major up to 20 (Android's limit is 2 100 000 000).
//
//   node scripts/app-version.js [<version>]   prints "<versionName> <versionCode>"

const APP_VERSION_ENV = 'LOOP_NOW_APP_VERSION'
const DEFAULT_VERSION = '0.1.0'
const MAX_VERSION_CODE = 2_100_000_000

/**
 * @param {string | undefined} raw a Loop Now version without the v, e.g. 0.4.70 or 0.5.0-beta.1; empty means 0.1.0
 * @returns {{ versionName: string, versionCode: number }}
 */
function appVersion(raw) {
  const versionName = (raw ?? '').trim() || DEFAULT_VERSION
  const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-beta\.([1-9][0-9]*))?$/.exec(versionName)
  if (!match) {
    throw new Error(`${APP_VERSION_ENV} must look like 1.2.3 or 1.2.3-beta.4, got "${versionName}"`)
  }
  const [major, minor, patch] = [match[1], match[2], match[3]].map(Number)
  const beta = match[4] === undefined ? undefined : Number(match[4])
  if (minor > 999 || patch > 999) {
    throw new Error(`${APP_VERSION_ENV} "${versionName}": minor and patch must be at most 999`)
  }
  if (beta !== undefined && beta > 98) {
    throw new Error(`${APP_VERSION_ENV} "${versionName}": the beta number must be at most 98`)
  }
  const versionCode = ((major * 1000 + minor) * 1000 + patch) * 100 + (beta ?? 99)
  if (versionCode > MAX_VERSION_CODE) {
    throw new Error(`${APP_VERSION_ENV} "${versionName}": major must be at most 20`)
  }
  return { versionName, versionCode }
}

if (require.main === module) {
  try {
    const { versionName, versionCode } = appVersion(process.argv[2] ?? process.env[APP_VERSION_ENV])
    process.stdout.write(`${versionName} ${versionCode}\n`)
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(2)
  }
}

module.exports = { APP_VERSION_ENV, DEFAULT_VERSION, appVersion }
