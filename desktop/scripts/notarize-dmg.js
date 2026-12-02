// Signs, notarizes and staples the DMG of a Developer ID build; electron-builder does this only for the app inside it. Stapling appends
// the ticket to the DMG, so the DMG's blockmap and its entry in latest-mac.yml (size, SHA-512), which electron-builder wrote for the
// unstapled file, are then made again from the stapled one.
//   node scripts/notarize-dmg.js <dmg>...
// Needs LOOP_NOW_CODESIGN_IDENTITY and CSC_KEYCHAIN (the identity and the keychain it is in), APPLE_API_KEY (the path of the .p8 file),
// APPLE_API_KEY_ID and APPLE_API_ISSUER; release.yml sets them with scripts/release/macos-signing.sh.
const { execFileSync } = require('node:child_process')
const { readFileSync, writeFileSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')

function need(name) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

// Runs a command with its errors shown and returns its standard output.
function run(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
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

async function notarizeDmg(dmg) {
  run('codesign', ['--force', '--sign', need('LOOP_NOW_CODESIGN_IDENTITY'), '--keychain', need('CSC_KEYCHAIN'), '--timestamp', dmg])
  const key = ['--key', need('APPLE_API_KEY'), '--key-id', need('APPLE_API_KEY_ID'), '--issuer', need('APPLE_API_ISSUER')]
  console.log(`Notarizing ${basename(dmg)} (this waits for Apple, usually a few minutes)`)
  let output
  try {
    output = run('xcrun', ['notarytool', 'submit', dmg, ...key, '--wait', '--output-format', 'json'])
  } catch (error) {
    // notarytool exits with an error when the submission is refused too; its JSON still says which submission it was.
    if (!error.stdout) throw error
    output = error.stdout
  }
  const result = JSON.parse(output)
  if (result.status !== 'Accepted') {
    // The log names each file Apple refused and why.
    if (result.id) {
      try {
        console.error(run('xcrun', ['notarytool', 'log', result.id, ...key]))
      } catch {
        // The status below is reported either way.
      }
    }
    throw new Error(`Notarization of ${basename(dmg)} ended with status ${result.status} (submission ${result.id}): ${result.message}`)
  }
  console.log(`Notarized: submission ${result.id}`)
  run('xcrun', ['stapler', 'staple', dmg])
  run('xcrun', ['stapler', 'validate', dmg])
  await refreshUpdateInfo(dmg)
}

module.exports = { refreshUpdateInfo }

if (require.main === module) {
  const dmgs = process.argv.slice(2)
  if (dmgs.length === 0 || !dmgs.every((file) => file.endsWith('.dmg'))) {
    console.error('Usage: node scripts/notarize-dmg.js <dmg>...')
    process.exit(2)
  }
  ;(async () => {
    for (const dmg of dmgs) await notarizeDmg(dmg)
  })().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
