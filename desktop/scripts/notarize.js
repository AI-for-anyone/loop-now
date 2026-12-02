// Notarization of a Developer ID build, in two places:
//   - electron-builder's afterSign hook (the default export): sends the signed app to Apple and staples the ticket to it, before the app
//     goes into the DMG and the zip;
//   - node scripts/notarize.js <dmg>...: signs, notarizes and staples the DMG, then makes the DMG's blockmap and its entry in
//     latest-mac.yml (size, SHA-512) again, since signing and stapling change the file electron-builder wrote them for.
// Apple can take an hour or more to answer (longest for a new team's first submissions). notarytool's own --wait gives up on the first
// network error, and so does electron-builder's notarization, which uses it; so the submission is made without waiting and its status is
// asked again every 30 seconds, through network errors.
// Needs LOOP_NOW_CODESIGN_IDENTITY and CSC_KEYCHAIN (the identity and the keychain it is in), APPLE_API_KEY (the path of the .p8 file),
// APPLE_API_KEY_ID and APPLE_API_ISSUER; release.yml sets them with scripts/release/macos-signing.sh.
// LOOP_NOW_NOTARIZE=false (release.yml's notarize input, off only for trial builds; a tag push always notarizes) leaves notarization out:
// the DMG is signed and its update info rewritten all the same, and electron-builder.config.js sets no afterSign hook, so the app is
// signed exactly as in a release but carries no ticket. Gatekeeper refuses a downloaded copy of such a build.
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { basename, dirname, join } = require('node:path')

// Whether a Developer ID build is notarized: yes unless LOOP_NOW_NOTARIZE is false. Any value other than true or false is an error
// rather than a guess.
function notarizing(env) {
  const value = env.LOOP_NOW_NOTARIZE ?? ''
  if (value === '' || value === 'true') return true
  if (value === 'false') return false
  throw new Error(`LOOP_NOW_NOTARIZE must be true or false, not ${JSON.stringify(value)}`)
}

function need(env, name) {
  const value = env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

// Runs a command with its errors shown and returns its standard output.
function run(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}

const defaults = {
  run,
  env: process.env,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: (line) => console.log(line),
  now: () => Date.now(),
  pollMs: 30_000,
  // Network errors in a row before giving up (10 minutes at the default interval), and the longest wait for Apple (the job may run 6 hours).
  maxErrors: 20,
  deadlineMs: 4 * 60 * 60_000,
}

async function retry(what, attempts, options, action) {
  for (let attempt = 1; ; attempt++) {
    try {
      return action()
    } catch (error) {
      if (attempt >= attempts) throw error
      options.log(`${what} failed (${error.message.split('\n')[0]}); trying again`)
      await options.sleep(options.pollMs)
    }
  }
}

// Sends a .dmg, .zip or .pkg to Apple, waits until it is accepted and staples the ticket to staple (the file itself by default).
// Returns the submission id.
async function notarize(file, overrides = {}, staple = file) {
  const options = { ...defaults, ...overrides }
  const key = ['--key', need(options.env, 'APPLE_API_KEY'), '--key-id', need(options.env, 'APPLE_API_KEY_ID'), '--issuer', need(options.env, 'APPLE_API_ISSUER')]
  const submitted = await retry(`Uploading ${basename(file)}`, 3, options, () =>
    JSON.parse(options.run('xcrun', ['notarytool', 'submit', file, ...key, '--output-format', 'json', '--no-wait'])),
  )
  const id = submitted.id
  if (!id) throw new Error(`notarytool submit gave no submission id: ${JSON.stringify(submitted)}`)
  options.log(`Notarizing ${basename(file)}: submission ${id}; waiting for Apple`)
  const started = options.now()
  let errors = 0
  let status
  for (;;) {
    try {
      status = JSON.parse(options.run('xcrun', ['notarytool', 'info', id, ...key, '--output-format', 'json']))
      errors = 0
    } catch (error) {
      errors++
      if (errors >= options.maxErrors) throw new Error(`Could not reach Apple ${errors} times in a row while waiting for submission ${id}: ${error.message}`)
      options.log(`Asking Apple about submission ${id} failed (${error.message.split('\n')[0]}); asking again`)
    }
    if (status && status.status !== 'In Progress') break
    const waited = options.now() - started
    if (waited >= options.deadlineMs) throw new Error(`Submission ${id} is still In Progress after ${Math.round(waited / 60_000)} minutes`)
    await options.sleep(options.pollMs)
  }
  if (status.status !== 'Accepted') {
    // The log names each file Apple refused and why.
    try {
      options.log(options.run('xcrun', ['notarytool', 'log', id, ...key]))
    } catch {
      // The status below is reported either way.
    }
    throw new Error(`Notarization of ${basename(file)} ended with status ${status.status} (submission ${id}): ${status.message || ''}`)
  }
  options.log(`Accepted: submission ${id} after ${Math.round((options.now() - started) / 60_000)} minutes`)
  // Stapling fetches the ticket from Apple too.
  await retry(`Stapling ${basename(staple)}`, 5, options, () => options.run('xcrun', ['stapler', 'staple', staple]))
  return id
}

// Notarizes an app: notarytool takes a zip of it (made the way Apple documents), and the ticket is stapled to the app.
async function notarizeApp(app, overrides = {}) {
  const options = { ...defaults, ...overrides }
  const dir = mkdtempSync(join(tmpdir(), 'loop-now-notarize-'))
  try {
    const zip = join(dir, basename(app).replace(/\.app$/, '.zip'))
    options.run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip])
    return await notarize(zip, options, app)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Makes the DMG's blockmap again and updates its size and SHA-512 in latest-mac.yml next to it, written the way electron-builder writes it.
async function refreshUpdateInfo(dmg) {
  const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap')
  const { serializeToYaml } = require('builder-util')
  const { load } = require('js-yaml')
  const updateInfoFile = join(dirname(dmg), 'latest-mac.yml')
  const info = load(readFileSync(updateInfoFile, 'utf8'))
  const entry = (info.files || []).find((file) => file.url === basename(dmg))
  if (!entry) throw new Error(`latest-mac.yml has no entry for ${basename(dmg)}`)
  const { size, sha512 } = await buildBlockMap(dmg, 'gzip', `${dmg}.blockmap`)
  entry.sha512 = sha512
  entry.size = size
  writeFileSync(updateInfoFile, serializeToYaml(info, false, true))
}

// Signs the DMG with the Developer ID, notarizes and staples it unless LOOP_NOW_NOTARIZE is false, then rewrites its blockmap and its
// entry in latest-mac.yml: signing and stapling both change its bytes.
async function signDmg(dmg, overrides = {}) {
  const options = { ...defaults, ...overrides }
  const identity = need(options.env, 'LOOP_NOW_CODESIGN_IDENTITY')
  options.run('codesign', ['--force', '--sign', identity, '--keychain', need(options.env, 'CSC_KEYCHAIN'), '--timestamp', dmg])
  if (notarizing(options.env)) {
    await notarize(dmg, options)
    options.run('xcrun', ['stapler', 'validate', dmg])
  } else {
    options.log(`${basename(dmg)}: signed with the Developer ID, not notarized (LOOP_NOW_NOTARIZE=false)`)
  }
  await refreshUpdateInfo(dmg)
}

// electron-builder's afterSign hook; electron-builder.config.js sets it only for Developer ID builds.
exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  await notarizeApp(app)
  run('xcrun', ['stapler', 'validate', app])
}
exports.notarizing = notarizing
exports.notarize = notarize
exports.notarizeApp = notarizeApp
exports.refreshUpdateInfo = refreshUpdateInfo
exports.signDmg = signDmg

if (require.main === module) {
  const dmgs = process.argv.slice(2)
  if (dmgs.length === 0 || !dmgs.every((file) => file.endsWith('.dmg'))) {
    console.error('Usage: node scripts/notarize.js <dmg>...')
    process.exit(2)
  }
  ;(async () => {
    for (const dmg of dmgs) await signDmg(dmg)
  })().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
