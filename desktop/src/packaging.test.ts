// The macOS packaging switch (electron-builder.config.js: Developer ID with the hardened runtime when release.yml provides an identity,
// ad-hoc otherwise) and what scripts/notarize.js does around it for release.yml: the signed app goes to Apple once; a run Apple does not
// answer in time ends waiting, with what it signed and the submission ids saved; a later pick-up goes on from there without signing or
// sending anything again; and the update info describes the final, stapled files.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { after, describe, test } from 'node:test'

const configPath = require.resolve('../electron-builder.config.js')
const signingNames = ['LOOP_NOW_CODESIGN_IDENTITY', 'LOOP_NOW_NOTARIZE', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'LOOP_NOW_DESKTOP_BUNDLE']

// Loads the packaging config afresh with exactly these signing variables set.
function loadConfig(env: Record<string, string>) {
  const saved = Object.fromEntries(signingNames.map((name) => [name, process.env[name]]))
  for (const name of signingNames) delete process.env[name]
  Object.assign(process.env, { LOOP_NOW_DESKTOP_BUNDLE: tmpdir() }, env)
  delete require.cache[configPath]
  try {
    return require(configPath)
  } finally {
    delete require.cache[configPath]
    for (const name of signingNames) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  }
}

describe('macOS signing', () => {
  const identity = '0123456789ABCDEF0123456789ABCDEF01234567'

  test('Without an identity the app is ad-hoc signed as before: no hardened runtime, no notarization', () => {
    const { mac, dmg, afterSign } = loadConfig({})
    assert.deepEqual([mac.identity, mac.hardenedRuntime, mac.notarize, dmg.sign, afterSign], ['-', false, false, undefined, undefined])
    assert.deepEqual(mac.signIgnore, ['/Contents/Resources/server/loopctl-dist/', '/Contents/Resources/bin/', '\\.pak$'])
    assert.deepEqual(loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: '-' }).mac.identity, '-')
  })

  test('With a Developer ID identity the app is signed with the hardened runtime and electron-builder sends nothing to Apple', () => {
    const { mac, dmg, afterSign } = loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: identity })
    assert.deepEqual([mac.identity, mac.hardenedRuntime], [identity, true])
    // scripts/notarize.js sends the app electron-builder packed and signed, and has the DMG and the zip made from the stapled app.
    assert.deepEqual([mac.notarize, afterSign], [false, undefined])
    // The DMG is signed after it is built, by scripts/notarize.js.
    assert.equal(dmg.sign, undefined)
    assert.deepEqual(mac.signIgnore, ['/Contents/Resources/server/loopctl-dist/', '/Contents/Resources/bin/', '\\.pak$'])
  })

  // Trial builds (release.yml's notarize input off) are signed exactly as a release is.
  test('LOOP_NOW_NOTARIZE does not change how the app is signed; it is true or false, anything else fails rather than guessing', () => {
    const { notarizing } = require('../scripts/notarize.js')
    assert.deepEqual({ ...loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: identity, LOOP_NOW_NOTARIZE: 'false' }).mac }, { ...loadConfig({ LOOP_NOW_CODESIGN_IDENTITY: identity }).mac })
    assert.deepEqual([notarizing({}), notarizing({ LOOP_NOW_NOTARIZE: 'true' }), notarizing({ LOOP_NOW_NOTARIZE: 'false' })], [true, true, false])
    assert.throws(() => notarizing({ LOOP_NOW_NOTARIZE: 'no' }), /LOOP_NOW_NOTARIZE must be true or false, not "no"/)
    assert.throws(() => notarizing({ LOOP_NOW_NOTARIZE: '0' }), /LOOP_NOW_NOTARIZE must be true or false/)
  })

  // Under the hardened runtime V8 needs these, in the app and in the bundled Node (signed with the inherited entitlements); without them
  // Node stops at start with "Failed to reserve virtual memory for CodeRange". get-task-allow would fail notarization.
  test('The app and every program inside it get the JIT entitlements and nothing notarization refuses', () => {
    const { mac } = loadConfig({})
    assert.equal(mac.entitlements, 'build/entitlements.mac.plist')
    assert.equal(mac.entitlementsInherit, 'build/entitlements.mac.plist')
    const plist = readFileSync(join(__dirname, '..', mac.entitlements), 'utf8')
    const keys = [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1])
    assert.deepEqual(keys, [
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
    ])
  })
})

describe('Update info after the DMG is stapled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-now-dmg-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap')
  const { refreshUpdateInfo } = require('../scripts/notarize.js')
  const sha512 = (file: string) => createHash('sha512').update(readFileSync(file)).digest('base64')

  test('The DMG entry of latest-mac.yml and the DMG blockmap describe the stapled file; the zip entries stay as they were', async () => {
    const dmg = join(dir, 'loop-now-desktop-1.2.3-mac-arm64.dmg')
    const zip = join(dir, 'loop-now-desktop-1.2.3-mac-arm64.zip')
    writeFileSync(dmg, randomBytes(300_000))
    writeFileSync(zip, randomBytes(1000))
    const before = await buildBlockMap(dmg, 'gzip', `${dmg}.blockmap`)
    const yml = (dmgSha: string, dmgSize: number) =>
      [
        'version: 1.2.3',
        'files:',
        '  - url: loop-now-desktop-1.2.3-mac-arm64.zip',
        `    sha512: ${sha512(zip)}`,
        '    size: 1000',
        '  - url: loop-now-desktop-1.2.3-mac-arm64.dmg',
        `    sha512: ${dmgSha}`,
        `    size: ${dmgSize}`,
        'path: loop-now-desktop-1.2.3-mac-arm64.zip',
        `sha512: ${sha512(zip)}`,
        "releaseDate: '2026-12-01T00:00:00.000Z'",
        '',
      ].join('\n')
    writeFileSync(join(dir, 'latest-mac.yml'), yml(before.sha512, before.size))
    // Stapling appends the notarization ticket to the DMG.
    appendFileSync(dmg, randomBytes(9000))

    await refreshUpdateInfo(dmg)

    assert.equal(readFileSync(join(dir, 'latest-mac.yml'), 'utf8'), yml(sha512(dmg), 309_000))
    const blockmap = JSON.parse(gunzipSync(readFileSync(`${dmg}.blockmap`)).toString())
    assert.equal(
      blockmap.files[0].sizes.reduce((sum: number, size: number) => sum + size, 0),
      309_000,
    )
  })

  test('A DMG that latest-mac.yml does not list is an error', async () => {
    const other = join(dir, 'other.dmg')
    writeFileSync(other, 'x')
    await assert.rejects(refreshUpdateInfo(other), /latest-mac\.yml has no entry for other\.dmg/)
  })
})

const notarize = require('../scripts/notarize.js')
const repo = 'AI-for-anyone/loop-now'
const T0 = Date.parse('2026-12-03T10:00:00Z')
const minutes = (n: number) => n * 60_000
const json = (value: object) => JSON.stringify(value)
const sha512 = (file: string) => createHash('sha512').update(readFileSync(file)).digest('base64')
const offline = (): never => {
  throw new Error('Command failed: xcrun notarytool (The Internet connection appears to be offline.)')
}
const inProgress = json({ status: 'In Progress' })
const accepted = json({ status: 'Accepted', message: 'Processing complete' })
const invalid = json({ status: 'Invalid', message: 'Processing complete' })
type Answer = string | (() => never)
type State = Record<string, any>

// The environment release.yml gives the scripts: the signing identity and its keychain, the notary key, and the run.
const env = {
  LOOP_NOW_CODESIGN_IDENTITY: 'ABCDEF',
  CSC_KEYCHAIN: '/tmp/signing.keychain-db',
  APPLE_API_KEY: '/tmp/AuthKey_TEST.p8',
  APPLE_API_KEY_ID: 'TEST',
  APPLE_API_ISSUER: 'ISSUER',
  GITHUB_REPOSITORY: repo,
  GITHUB_RUN_ID: '200',
}
const build = { version: '1.2.3', tag: 'v1.2.3', run: '100', source: 'abc123' }
const dmgName = 'loop-now-desktop-1.2.3-mac-arm64.dmg'
const zipName = 'loop-now-desktop-1.2.3-mac-arm64.zip'
const releaseRun = (event = 'workflow_dispatch') => ({ path: '.github/workflows/release.yml', event, repository: { full_name: repo }, head_repository: { full_name: repo } })

// A machine with fake tools. notarytool gives each submission the answers in `answers` in turn (the last one repeats; a function throws,
// as a network error does); electron-builder makes the DMG, the zip, their blockmaps and latest-mac.yml in the output folder; codesign
// and stapling add bytes to a file as the real tools do; ditto zips and unzips; gh serves `artifacts`, `runs` and `files` (the content
// of an artifact by "<run>/<name>"). The clock moves only when the script sleeps.
const machineDirs: string[] = []
after(() => {
  for (const dir of machineDirs) rmSync(dir, { recursive: true, force: true })
})

class Machine {
  readonly dir = mkdtempSync(join(tmpdir(), 'loop-now-notarize-'))
  readonly out = join(this.dir, 'out')
  readonly state = join(this.dir, 'state')
  readonly saved = join(this.dir, 'saved')
  readonly calls: string[][] = []
  readonly logged: string[] = []
  readonly outputs: Record<string, string> = {}
  readonly submitted: string[] = []
  readonly answers: Record<string, Answer[]> = {}
  staples: Answer[] = []
  uploads: Answer[] = []
  summary = ''
  clock = T0
  appStapled = false
  packagedStapledApp: boolean | undefined
  // electron-builder makes no zip that it does not have to (see the fake below).
  brokenZip = false
  // Whether the app in a zip, and in a folder it was unpacked to, carries its ticket.
  readonly zipStapled = new Map<string, boolean>()
  readonly appTicket = new Map<string, boolean>()
  readonly artifacts: Array<Record<string, any>> = []
  readonly runs: Record<string, object> = {}
  readonly files: Record<string, Record<string, string | Buffer>> = {}

  constructor() {
    machineDirs.push(this.dir)
  }

  options(extra: Record<string, unknown> = {}) {
    return {
      run: this.run,
      env: { ...env },
      sleep: async (ms: number) => {
        this.clock += ms
      },
      now: () => this.clock,
      log: (line: string) => this.logged.push(line),
      output: (name: string, value: unknown) => {
        this.outputs[name] = String(value)
      },
      summary: (markdown: string) => {
        this.summary += markdown
      },
      pollMs: 30_000,
      waitMs: minutes(20),
      retryMs: minutes(5),
      ...extra,
    }
  }

  // What release.yml's packing with the zip target leaves in the output folder: the signed app, with the update feed electron-builder
  // writes for a dmg or zip target, and a zip of the app before notarization with its update info, which the DMG and zip made later replace.
  signedApp({ feed = true } = {}) {
    const resources = join(this.out, 'mac-arm64', 'Loop Now.app', 'Contents', 'Resources')
    mkdirSync(resources, { recursive: true })
    writeFileSync(join(resources, '..', 'Info.plist'), 'plist')
    if (feed) writeFileSync(join(resources, 'app-update.yml'), 'owner: AI-for-anyone\nrepo: loop-now\nprovider: github\n')
    writeFileSync(join(this.out, zipName), 'zip made before notarization')
    this.zipStapled.set(join(this.out, zipName), false)
    writeFileSync(join(this.out, `${zipName}.blockmap`), 'its blockmap')
    writeFileSync(join(this.out, 'latest-mac.yml'), `version: 1.2.3\nfiles:\n  - url: ${zipName}\n    sha512: before\n    size: 28\n`)
  }

  // A state saved on GitHub by run `run` (state.json, and the files artifact when files are given), `daysAgo` days ago.
  saveOnGitHub(run: string, state: State, files?: Record<string, string | Buffer>, { daysAgo = 0, event = 'workflow_dispatch', expired = false } = {}) {
    const created = new Date(T0 - daysAgo * 24 * 60 * 60_000).toISOString()
    const id = this.artifacts.length + 1
    this.artifacts.push({ id, name: `mac-notarization-${state.version}`, expired, created_at: created, workflow_run: { id: Number(run) } })
    this.runs[run] = releaseRun(event)
    this.files[`${run}/mac-notarization-${state.version}`] = { 'state.json': json(state) }
    if (files) this.files[`${run}/mac-notarization-files-${state.version}`] = files
  }

  // What the release run saved in the state folder.
  stateJson(): State {
    return JSON.parse(readFileSync(join(this.state, 'state.json'), 'utf8'))
  }
  savedFiles() {
    return existsSync(join(this.state, 'files')) ? readdirSync(join(this.state, 'files')).sort() : []
  }
  // The tools in the order they ran ("notarytool info", "stapler staple", "codesign", "electron-builder", "gh run", ...).
  tools() {
    return this.calls.map((call) => (call[0] === 'xcrun' || call[0] === 'gh' || call[0] === 'ditto' ? `${call[0] === 'xcrun' ? '' : `${call[0]} `}${call[1]}${call[0] === 'xcrun' ? ` ${call[2]}` : ''}` : call[0]))
  }

  readonly run = (command: string, args: string[]): string => {
    const tool = basename(command)
    this.calls.push([tool, ...args])
    const last = args[args.length - 1]
    const answer = (queue: Answer[] | undefined, fallback: string) => {
      const next = queue && queue.length > 0 ? (queue.length > 1 ? queue.shift()! : queue[0]) : fallback
      return typeof next === 'function' ? next() : next
    }
    switch (tool === 'xcrun' ? `${args[0]} ${args[1]}` : tool) {
      case 'ditto':
        if (args[0] === '-c') writeFileSync(last, `zip of ${basename(args[args.length - 2])}`)
        else {
          mkdirSync(join(last, 'Loop Now.app', 'Contents'), { recursive: true })
          this.appTicket.set(join(last, 'Loop Now.app'), this.zipStapled.get(args[2]) ?? true)
        }
        return ''
      case 'codesign':
        appendFileSync(last, randomBytes(5000))
        return ''
      case 'notarytool submit': {
        const queue = this.uploads.length > 0 ? this.uploads.splice(0, 1) : undefined
        if (queue) answer(queue, '')
        this.submitted.push(basename(args[2]))
        return json({ id: `sub-${this.submitted.length}`, message: 'Successfully uploaded file' })
      }
      case 'notarytool info':
        return answer(this.answers[args[2]], accepted)
      case 'notarytool log':
        return json({ issues: [{ path: 'Loop Now.app/Contents/MacOS/Loop Now', message: 'The binary is not signed.' }] })
      case 'stapler staple':
        answer(this.staples.length > 0 ? this.staples.splice(0, 1) : undefined, '')
        if (last.endsWith('.app')) {
          this.appStapled = true
          this.appTicket.set(last, true)
        } else appendFileSync(last, randomBytes(3000))
        return 'The staple and validate action worked!'
      case 'stapler validate':
        if (this.appTicket.get(last) === false) throw new Error(`Command failed: xcrun stapler validate (${basename(last)} does not have a ticket stapled to it.)`)
        return 'The validate action worked!'
      // Like electron-builder, it keeps a zip that is newer than the app folder ("Archive file is up to date"), which a zip made before
      // stapling always is: stapling does not touch the app folder itself.
      case 'electron-builder': {
        this.packagedStapledApp = this.appStapled
        mkdirSync(this.out, { recursive: true })
        const zip = join(this.out, zipName)
        writeFileSync(join(this.out, dmgName), randomBytes(200_000))
        writeFileSync(join(this.out, `${dmgName}.blockmap`), 'made before signing')
        if (!existsSync(zip)) {
          writeFileSync(zip, randomBytes(100_000))
          this.zipStapled.set(zip, this.appStapled && !this.brokenZip)
        }
        writeFileSync(join(this.out, `${zipName}.blockmap`), 'zip blockmap')
        writeFileSync(
          join(this.out, 'latest-mac.yml'),
          ['version: 1.2.3', 'files:', `  - url: ${zipName}`, `    sha512: ${sha512(zip)}`, `    size: ${readFileSync(zip).length}`, `  - url: ${dmgName}`, '    sha512: made-before-signing', '    size: 200000', `path: ${zipName}`, ''].join('\n'),
        )
        return ''
      }
      case 'gh':
        return this.gh(args)
    }
    throw new Error(`unexpected command: ${command} ${args.join(' ')}`)
  }

  gh(args: string[]): string {
    if (args[0] === 'api') {
      const url = new URL(args[1], 'https://api.github.com/')
      if (url.pathname === `/repos/${repo}/actions/artifacts`) {
        const name = url.searchParams.get('name')
        const page = Number(url.searchParams.get('page') ?? '1')
        const list = this.artifacts.filter((artifact) => !name || artifact.name === name).sort((a, b) => b.id - a.id)
        return json({ total_count: list.length, artifacts: list.slice((page - 1) * 100, page * 100) })
      }
      const run = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)$/.exec(url.pathname)?.[1]
      if (run && this.runs[run]) return json(this.runs[run])
      throw new Error(`gh: HTTP 404: Not Found (${args[1]})`)
    }
    if (args[0] === 'run' && args[1] === 'download') {
      const name = args[args.indexOf('--name') + 1]
      const dir = args[args.indexOf('--dir') + 1]
      assert.equal(args[args.indexOf('--repo') + 1], repo)
      const files = this.files[`${args[2]}/${name}`]
      if (!files) throw new Error('gh: no artifact matches any of the names or patterns provided')
      mkdirSync(dir, { recursive: true })
      for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, file), content)
      return ''
    }
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
}

// The update info names the DMG with the size and SHA-512 of the file as it is now.
function assertUpdateInfoDescribes(dmg: string) {
  const info = readFileSync(join(dmg, '..', 'latest-mac.yml'), 'utf8')
  assert.ok(info.includes(`  - url: ${basename(dmg)}\n    sha512: ${sha512(dmg)}\n    size: ${readFileSync(dmg).length}\n`), info)
  const blockmap = JSON.parse(gunzipSync(readFileSync(`${dmg}.blockmap`)).toString())
  assert.equal(
    blockmap.files[0].sizes.reduce((sum: number, size: number) => sum + size, 0),
    readFileSync(dmg).length,
  )
}

describe('Notarization in a release run', () => {
  test('When Apple answers in time the app is stapled before the DMG and the zip are made from it, the DMG is notarized too, and nothing is left to pick up', async () => {
    const m = new Machine()
    m.signedApp()
    m.answers['sub-1'] = [inProgress, offline, inProgress, accepted]
    m.answers['sub-2'] = [inProgress, accepted]
    assert.equal(await notarize.release(m.out, m.state, build, m.options()), 'done')

    assert.deepEqual(m.submitted, ['Loop Now.zip', dmgName])
    assert.deepEqual(m.tools(), [
      'ditto -c',
      'notarytool submit',
      ...Array(4).fill('notarytool info'),
      'stapler staple',
      'stapler validate',
      'electron-builder',
      'ditto -x',
      'stapler validate',
      'codesign',
      'notarytool submit',
      'notarytool info',
      'notarytool info',
      'stapler staple',
      'stapler validate',
    ])
    assert.deepEqual(m.calls[1], ['xcrun', 'notarytool', 'submit', join(m.state, 'files', 'Loop Now.zip'), '--key', '/tmp/AuthKey_TEST.p8', '--key-id', 'TEST', '--issuer', 'ISSUER', '--output-format', 'json', '--no-wait'])
    assert.equal(m.packagedStapledApp, true)
    const builder = m.calls.find((call) => call[0] === 'electron-builder')!
    assert.deepEqual(builder.slice(builder.indexOf('--prepackaged'), builder.indexOf('--prepackaged') + 2), ['--prepackaged', join(m.out, 'mac-arm64', 'Loop Now.app')])
    assert.deepEqual(m.calls.find((call) => call[0] === 'codesign'), ['codesign', '--force', '--sign', 'ABCDEF', '--keychain', '/tmp/signing.keychain-db', '--timestamp', join(m.out, dmgName)])
    assertUpdateInfoDescribes(join(m.out, dmgName))
    const state = m.stateJson()
    assert.deepEqual([state.stage, state.app.status, state.dmg.status, m.savedFiles()], ['done', 'Accepted', 'Accepted', []])
    assert.equal(m.outputs.result, undefined, 'the command line writes the result, not release()')
  })

  // Found by the trial of 0.4.63: the zip release.yml's packing left behind was newer than the app folder, so electron-builder kept it,
  // and the update zip held the app without its ticket.
  test('The update zip is made again from the stapled app, never kept from before, and its app is checked for the ticket before the DMG is sent', async () => {
    const m = new Machine()
    m.signedApp()
    assert.equal(await notarize.release(m.out, m.state, build, m.options()), 'done')
    const zip = join(m.out, zipName)
    assert.notEqual(readFileSync(zip, 'utf8'), 'zip made before notarization')
    assert.equal(m.zipStapled.get(zip), true)
    const unpack = m.calls.find((call) => call[0] === 'ditto' && call[1] === '-x')!
    assert.equal(unpack[3], zip)
    assert.deepEqual(m.calls[m.calls.indexOf(unpack) + 1], ['xcrun', 'stapler', 'validate', join(unpack[4], 'Loop Now.app')])
    assert.equal(existsSync(unpack[4]), false, 'the unpacked copy is removed')

    const broken = new Machine()
    broken.signedApp()
    broken.brokenZip = true
    await assert.rejects(notarize.release(broken.out, broken.state, build, broken.options()), /The app in loop-now-desktop-1\.2\.3-mac-arm64\.zip has no stapled ticket/)
    assert.deepEqual(broken.submitted, ['Loop Now.zip'], 'the DMG is not sent')
    assert.equal(broken.stateJson().stage, 'app', 'a pick-up makes the files again')
  })

  test('When Apple does not answer in time the run ends waiting, with the zip it sent and the submission saved; the app is sent once', async () => {
    const m = new Machine()
    m.signedApp()
    m.answers['sub-1'] = [inProgress]
    assert.equal(await notarize.release(m.out, m.state, build, m.options()), 'waiting')

    assert.deepEqual(m.submitted, ['Loop Now.zip'])
    assert.equal(m.clock - T0, minutes(20))
    assert.equal(m.tools().filter((tool) => tool === 'notarytool info').length, 41)
    assert.ok(!m.tools().includes('electron-builder') && !m.tools().includes('codesign'))
    assert.deepEqual(m.stateJson(), {
      format: 1,
      version: '1.2.3',
      tag: 'v1.2.3',
      buildRun: '100',
      source: 'abc123',
      run: '100',
      stage: 'app',
      app: { file: 'Loop Now.zip', submission: 'sub-1', submitted: '2026-12-03T10:00:00.000Z' },
      files: ['Loop Now.zip'],
    })
    assert.deepEqual(m.savedFiles(), ['Loop Now.zip'])
    assert.match(m.summary, /Waiting for Apple/)
    assert.match(m.summary, /The notarization check this run started \(`notarization-check\.yml`\) asks Apple every hour/)
    assert.match(m.summary, /gh workflow run release\.yml --repo AI-for-anyone\/loop-now --ref main -f version=1\.2\.3 -f pick_up=true/)
    assert.match(m.summary, /xcrun notarytool info sub-1 /)
    assert.match(m.logged.join('\n'), /Waiting for Apple.*submission sub-1/)
  })

  test('When the app is accepted but the DMG is not answered in time, the files made from the stapled app and both submissions are saved', async () => {
    const m = new Machine()
    m.signedApp()
    m.answers['sub-2'] = [inProgress]
    assert.equal(await notarize.release(m.out, m.state, build, m.options()), 'waiting')

    assert.deepEqual(m.submitted, ['Loop Now.zip', dmgName])
    const state = m.stateJson()
    assert.deepEqual([state.stage, state.run, state.app.submission, state.app.status, state.dmg.submission, state.dmg.file], ['dmg', '100', 'sub-1', 'Accepted', 'sub-2', dmgName])
    assert.deepEqual(m.savedFiles(), [dmgName, zipName, `${zipName}.blockmap`, 'latest-mac.yml'].sort())
    assert.deepEqual(state.files, m.savedFiles())
    assert.deepEqual(readFileSync(join(m.state, 'files', dmgName)), readFileSync(join(m.out, dmgName)), 'the DMG is saved as it was signed and sent')
    assert.match(m.summary, /the DMG of 1\.2\.3 \(submission `sub-2`/)
  })

  test('Network errors are retried; when Apple stays unreachable after the upload the run still ends waiting with the submission saved', async () => {
    const m = new Machine()
    m.signedApp()
    m.uploads = [offline]
    m.answers['sub-1'] = [offline]
    assert.equal(await notarize.release(m.out, m.state, build, m.options()), 'waiting')
    assert.deepEqual(m.tools().slice(0, 3), ['ditto -c', 'notarytool submit', 'notarytool submit'])
    assert.deepEqual(m.submitted, ['Loop Now.zip'], 'the failed upload reached nobody')
    assert.deepEqual([m.stateJson().stage, m.stateJson().app.submission], ['app', 'sub-1'])
    assert.match(m.summary, /could not be reached/)

    const staple = new Machine()
    staple.signedApp()
    staple.staples = [offline, offline]
    assert.equal(await notarize.release(staple.out, staple.state, build, staple.options()), 'done')
    assert.equal(staple.tools().filter((tool) => tool === 'stapler staple').length, 4)
  })

  test('When stapling keeps failing after Apple accepted, the run ends waiting rather than failing, and nothing is sent again', async () => {
    const m = new Machine()
    m.signedApp()
    m.staples = Array(5).fill(offline)
    assert.equal(await notarize.release(m.out, m.state, build, m.options()), 'waiting')
    assert.deepEqual(m.submitted, ['Loop Now.zip'])
    assert.deepEqual([m.stateJson().stage, m.savedFiles()], ['app', ['Loop Now.zip']])
    assert.ok(!m.tools().includes('electron-builder'))
    assert.match(m.summary, /accepted .*but stapling/i)
  })

  test("A refused app fails with Apple's log, and the saved state says so, so nobody picks it up", async () => {
    const m = new Machine()
    m.signedApp()
    m.answers['sub-1'] = [inProgress, invalid]
    await assert.rejects(notarize.release(m.out, m.state, build, m.options()), /Apple refused the app of 1\.2\.3: submission sub-1 ended Invalid/)
    assert.match(m.logged.join('\n'), /The binary is not signed/)
    const state = m.stateJson()
    assert.deepEqual([state.stage, state.app.status, m.savedFiles()], ['failed', 'Invalid', []])
  })

  // electron-builder writes Resources/app-update.yml only when it packs for a dmg or zip target (not for --dir); without it the app
  // could never find an update.
  test('An app without its update feed is refused before anything is sent, notarized or not', async () => {
    for (const env of [{}, { LOOP_NOW_NOTARIZE: 'false' }]) {
      const m = new Machine()
      m.signedApp({ feed: false })
      const options = m.options()
      Object.assign(options.env, env)
      await assert.rejects(notarize.release(m.out, m.state, build, options), /Loop Now\.app has no Contents\/Resources\/app-update\.yml/)
      assert.deepEqual(m.calls, [])
    }
  })

  test('Without the notary key nothing is zipped or sent', async () => {
    const m = new Machine()
    m.signedApp()
    const options = m.options()
    delete (options.env as Record<string, string>).APPLE_API_ISSUER
    await assert.rejects(notarize.release(m.out, m.state, build, options), /APPLE_API_ISSUER is not set/)
    assert.deepEqual(m.calls, [])
  })

  test('With LOOP_NOW_NOTARIZE=false the DMG and the zip are made, the DMG is only signed, nothing goes to Apple and nothing is saved', async () => {
    const m = new Machine()
    m.signedApp()
    const options = m.options({ env: { LOOP_NOW_CODESIGN_IDENTITY: 'ABCDEF', CSC_KEYCHAIN: '/tmp/signing.keychain-db', LOOP_NOW_NOTARIZE: 'false' } })
    assert.equal(await notarize.release(m.out, m.state, build, options), 'done')
    assert.deepEqual(m.tools(), ['electron-builder', 'codesign'])
    assert.deepEqual(m.logged, [`${dmgName}: signed with the Developer ID, not notarized (LOOP_NOW_NOTARIZE=false)`])
    assertUpdateInfoDescribes(join(m.out, dmgName))
    assert.equal(existsSync(m.state), false)
  })
})

describe('Picking up a notarization', () => {
  const waitingApp = (): State => ({ format: 1, version: '1.2.3', tag: 'v1.2.3', buildRun: '100', source: 'abc123', run: '100', stage: 'app', app: { file: 'Loop Now.zip', submission: 'app-sub', submitted: '2026-12-02T10:00:00.000Z' }, files: ['Loop Now.zip'] })
  // As the release run above left it when only the DMG was still waiting, in run 150.
  function waitingDmg(m: Machine) {
    const dmg = randomBytes(150_000)
    const zip = randomBytes(1000)
    const state = { ...waitingApp(), run: '150', stage: 'dmg', app: { ...waitingApp().app, status: 'Accepted' }, dmg: { file: dmgName, submission: 'dmg-sub', submitted: '2026-12-02T12:00:00.000Z' }, files: [dmgName, zipName, `${zipName}.blockmap`, 'latest-mac.yml'] }
    const yml = ['version: 1.2.3', 'files:', `  - url: ${zipName}`, `    sha512: ${createHash('sha512').update(zip).digest('base64')}`, '    size: 1000', `  - url: ${dmgName}`, `    sha512: ${createHash('sha512').update(dmg).digest('base64')}`, '    size: 150000', `path: ${zipName}`, ''].join('\n')
    m.files[`150/mac-notarization-files-1.2.3`] = { [dmgName]: dmg, [zipName]: zip, [`${zipName}.blockmap`]: 'zip blockmap', 'latest-mac.yml': yml }
    return state
  }
  // find() put the state it found here.
  function found(m: Machine, state: State) {
    mkdirSync(m.saved, { recursive: true })
    writeFileSync(join(m.saved, 'state.json'), json(state))
  }

  test('While Apple has not answered, a pick-up asks once and changes nothing: no download, no signing, no submission, no new state', async () => {
    const m = new Machine()
    found(m, waitingApp())
    m.answers['app-sub'] = [inProgress]
    assert.equal(await notarize.resume(m.saved, m.out, m.state, m.options()), 'waiting')
    assert.deepEqual(m.tools(), ['notarytool info'])
    assert.equal(existsSync(m.state), false)
    assert.equal(existsSync(m.out), false)
    assert.match(m.summary, /Apple has not answered yet about the app of 1\.2\.3 \(submission `app-sub`, sent 2026-12-02T10:00:00\.000Z\)/)
  })

  test('Once the app is accepted, a pick-up restores the saved app, staples it and goes on with the DMG; the app is never sent again', async () => {
    const m = new Machine()
    found(m, waitingApp())
    m.files['100/mac-notarization-files-1.2.3'] = { 'Loop Now.zip': 'zip of Loop Now.app' }
    m.answers['app-sub'] = [accepted]
    assert.equal(await notarize.resume(m.saved, m.out, m.state, m.options()), 'done')

    assert.deepEqual(m.submitted, [dmgName])
    assert.deepEqual(m.tools(), [
      'notarytool info',
      'gh run',
      'ditto -x',
      'stapler staple',
      'stapler validate',
      'electron-builder',
      'ditto -x',
      'stapler validate',
      'codesign',
      'notarytool submit',
      'notarytool info',
      'stapler staple',
      'stapler validate',
    ])
    assert.deepEqual(m.calls[2], ['ditto', '-x', '-k', join(m.saved, 'files', 'Loop Now.zip'), join(m.out, 'mac-arm64')])
    assert.equal(m.packagedStapledApp, true)
    assertUpdateInfoDescribes(join(m.out, dmgName))
    const state = m.stateJson()
    assert.deepEqual([state.stage, state.run, state.buildRun, state.app.submission, state.dmg.submission], ['done', '200', '100', 'app-sub', 'sub-1'])
  })

  test('A pick-up that sends the DMG and gets no answer in time saves the new state in its own run', async () => {
    const m = new Machine()
    found(m, waitingApp())
    m.files['100/mac-notarization-files-1.2.3'] = { 'Loop Now.zip': 'zip of Loop Now.app' }
    m.answers['sub-1'] = [inProgress]
    assert.equal(await notarize.resume(m.saved, m.out, m.state, m.options()), 'waiting')
    const state = m.stateJson()
    assert.deepEqual([state.stage, state.run, state.dmg.submission], ['dmg', '200', 'sub-1'])
    assert.deepEqual(m.savedFiles(), [dmgName, zipName, `${zipName}.blockmap`, 'latest-mac.yml'].sort())
    assert.equal(m.clock - T0, minutes(20))
  })

  test('Once the DMG is accepted, a pick-up staples it and rewrites its update info; nothing is signed or sent', async () => {
    const m = new Machine()
    found(m, waitingDmg(m))
    assert.equal(await notarize.resume(m.saved, m.out, m.state, m.options()), 'done')

    assert.deepEqual(m.tools(), ['notarytool info', 'gh run', 'ditto -x', 'stapler staple', 'stapler validate'])
    assert.deepEqual(m.calls[1].slice(0, 3), ['gh', 'run', 'download'])
    assert.equal(m.calls[1][3], '150')
    // The app the check step looks at comes out of the update zip.
    assert.deepEqual(m.calls[2], ['ditto', '-x', '-k', join(m.out, zipName), join(m.out, 'mac-arm64')])
    assert.deepEqual(m.submitted, [])
    assert.deepEqual(readdirSync(m.out).sort(), [dmgName, `${dmgName}.blockmap`, zipName, `${zipName}.blockmap`, 'latest-mac.yml', 'mac-arm64'].sort())
    assert.equal(readFileSync(join(m.out, dmgName)).length, 153_000)
    assertUpdateInfoDescribes(join(m.out, dmgName))
    assert.deepEqual([m.stateJson().stage, m.stateJson().run, m.savedFiles()], ['done', '200', []])
  })

  test("A refused submission found by a pick-up fails with Apple's log and is saved as refused", async () => {
    const m = new Machine()
    found(m, waitingDmg(m))
    m.answers['dmg-sub'] = [invalid]
    await assert.rejects(notarize.resume(m.saved, m.out, m.state, m.options()), /Apple refused the DMG of 1\.2\.3: submission dmg-sub ended Invalid/)
    assert.match(m.logged.join('\n'), /The binary is not signed/)
    assert.deepEqual([m.stateJson().stage, m.stateJson().dmg.status, m.stateJson().run], ['failed', 'Invalid', '200'])
    assert.deepEqual(m.tools(), ['notarytool info', 'notarytool log'])
  })

  test('When Apple cannot be reached, a pick-up fails after asking for a while and changes nothing', async () => {
    const m = new Machine()
    found(m, waitingApp())
    m.answers['app-sub'] = [offline]
    await assert.rejects(notarize.resume(m.saved, m.out, m.state, m.options()), /Could not reach Apple about submission app-sub/)
    assert.equal(m.clock - T0, minutes(5))
    assert.equal(existsSync(m.state), false)
  })
})

describe('Saved notarizations on GitHub', () => {
  const state = (stage: string, run: string, version = '1.2.3'): State => ({
    format: 1,
    version,
    tag: '',
    buildRun: '100',
    source: 'abc123',
    run,
    stage,
    app: { file: 'Loop Now.zip', submission: `app-${run}`, submitted: '2026-12-03T09:00:00.000Z' },
    ...(stage === 'dmg' ? { dmg: { file: dmgName, submission: `dmg-${run}`, submitted: '2026-12-03T09:30:00.000Z' } } : {}),
  })

  test('find takes the newest state saved by release.yml on a tag push or a manual run; other workflows, pull requests and expired artifacts are skipped', async () => {
    const m = new Machine()
    m.saveOnGitHub('100', state('app', '100'), undefined, { event: 'push' })
    m.saveOnGitHub('110', state('dmg', '110'))
    m.saveOnGitHub('120', state('dmg', '120'), undefined, { event: 'pull_request' })
    m.saveOnGitHub('130', state('done', '130'))
    m.runs['130'] = { ...releaseRun(), path: '.github/workflows/ci.yml' }
    m.saveOnGitHub('140', state('done', '140'), undefined, { expired: true })
    m.saveOnGitHub('150', state('app', '150'))
    m.runs['150'] = { ...releaseRun(), head_repository: { full_name: 'someone/loop-now' } }

    const found = await notarize.find('1.2.3', m.saved, m.options())
    assert.deepEqual([found.stage, found.run], ['dmg', '110'])
    assert.deepEqual(JSON.parse(readFileSync(join(m.saved, 'state.json'), 'utf8')), found)
    assert.equal(m.logged.filter((line) => line.startsWith('Skipping')).length, 3)
    assert.equal(await notarize.find('9.9.9', m.saved, m.options()), null)
  })

  test('A state that does not match its artifact is an error', async () => {
    const m = new Machine()
    m.saveOnGitHub('100', state('app', '99'))
    await assert.rejects(notarize.find('1.2.3', m.saved, m.options()), /mac-notarization-1\.2\.3 of run 100 does not hold the state of 1\.2\.3 saved by run 100/)
  })

  test('A version waiting for Apple is not built and signed again; a finished or refused one, or a new one, is', async () => {
    const m = new Machine()
    m.saveOnGitHub('100', state('app', '100'))
    await assert.rejects(notarize.checkNotWaiting('1.2.3', m.options()), /1\.2\.3 is waiting for Apple \(run 100, submission app-100\).*-f version=1\.2\.3 -f pick_up=true/s)
    m.saveOnGitHub('110', state('failed', '110'))
    await notarize.checkNotWaiting('1.2.3', m.options())
    await notarize.checkNotWaiting('2.0.0', m.options())
  })

  test('Without a version, the notarization check finds the versions whose newest state, saved in the last 7 days, is waiting', async () => {
    const m = new Machine()
    m.saveOnGitHub('100', state('app', '100', '1.0.0'), { 'Loop Now.zip': 'zip' })
    m.saveOnGitHub('101', state('dmg', '101', '1.1.0'))
    m.saveOnGitHub('102', state('done', '102', '1.1.0'))
    m.saveOnGitHub('103', state('app', '103', '0.9.0'), undefined, { daysAgo: 8 })
    m.saveOnGitHub('104', state('dmg', '104', '2.0.0-beta.1'))
    m.artifacts.push({ id: 99, name: 'loop-now-1.0.0-darwin-arm64', expired: false, created_at: new Date(T0).toISOString(), workflow_run: { id: 100 } })
    m.artifacts.push({ id: 98, name: 'mac-notarization-files-1.0.0', expired: false, created_at: new Date(T0).toISOString(), workflow_run: { id: 100 } })
    assert.deepEqual((await notarize.waitingVersions('', m.options())).sort(), ['1.0.0', '2.0.0-beta.1'])
  })

  test('With a version, only that version, while its newest state, saved in the last 7 days, waits; otherwise nothing, and why', async () => {
    const m = new Machine()
    m.saveOnGitHub('100', state('app', '100', '1.0.0'))
    m.saveOnGitHub('101', state('app', '101', '2.0.0'))
    m.saveOnGitHub('102', state('app', '102', '1.1.0'))
    m.saveOnGitHub('103', state('dmg', '103', '1.1.0'))
    m.saveOnGitHub('104', state('app', '104', '1.2.0'))
    m.saveOnGitHub('105', state('done', '105', '1.2.0'))
    m.saveOnGitHub('106', state('failed', '106', '1.3.0'))
    m.saveOnGitHub('107', state('app', '107', '0.9.0'), undefined, { daysAgo: 8 })
    m.saveOnGitHub('108', state('app', '108', '0.8.0'), undefined, { event: 'pull_request' })
    // The versions found, and the last line logged: why it waits, or why nothing does.
    const waiting = async (version: string) => {
      m.logged.length = 0
      const versions = await notarize.waitingVersions(version, m.options())
      return [versions, m.logged[m.logged.length - 1]]
    }

    assert.deepEqual(await waiting('1.0.0'), [['1.0.0'], '1.0.0 waits for Apple on the app (submission app-100, run 100)'])
    // Picked up: the app was accepted and the DMG sent, which Apple has not answered yet.
    assert.deepEqual(await waiting('1.1.0'), [['1.1.0'], '1.1.0 waits for Apple on the DMG (submission dmg-103, run 103)'])
    assert.deepEqual(await waiting('1.2.0'), [[], 'Nothing waits for Apple: 1.2.0 was finished by run 105'])
    assert.deepEqual(await waiting('1.3.0'), [[], 'Nothing waits for Apple: Apple refused 1.3.0 (run 106); it has to be built again'])
    assert.deepEqual(await waiting('0.9.0'), [[], 'Nothing waits for Apple: nothing of 0.9.0 was saved in the last 7 days (a pick-up by hand works as long as the artifacts are kept)'])
    assert.deepEqual(await waiting('0.8.0'), [[], 'Nothing waits for Apple: release.yml saved no notarization of 0.8.0'])
    assert.deepEqual(await waiting('3.0.0'), [[], 'Nothing waits for Apple: nothing of 3.0.0 was saved in the last 7 days (a pick-up by hand works as long as the artifacts are kept)'])
    // Only that version's artifacts are listed, never every artifact of the repository.
    assert.deepEqual(
      m.calls.filter((call) => call[0] === 'gh' && call[2].includes('/artifacts?')).filter((call) => !call[2].includes('?name=')),
      [],
    )
    await assert.rejects(notarize.waitingVersions('v1.0.0', m.options()), /"v1\.0\.0" is not a version number like 0\.4\.1 \(without v\)/)
  })

  test('answered: true once Apple has answered the submission the newest state waits for, false while it is In Progress, null when nothing waits', async () => {
    const m = new Machine()
    m.saveOnGitHub('100', state('app', '100'))
    m.answers['app-100'] = [inProgress, accepted]
    assert.equal(await notarize.answered('1.2.3', m.options()), false)
    assert.equal(await notarize.answered('1.2.3', m.options()), true)
    m.saveOnGitHub('110', state('done', '110'))
    assert.equal(await notarize.answered('1.2.3', m.options()), null)
    assert.equal(await notarize.answered('3.0.0', m.options()), null)
  })
})
