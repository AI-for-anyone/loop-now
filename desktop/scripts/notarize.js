// Signing and notarization of the macOS desktop app for release.yml, made so that a slow answer from Apple never throws a signed build
// away. A Developer ID build goes like this (release.yml first has electron-builder pack and sign the app, with the zip target: --dir would
// leave out Resources/app-update.yml, the update feed electron-updater reads, which electron-builder writes only for a dmg or zip target):
//   1. the signed app is zipped (with ditto, as Apple documents) and sent to Apple;
//   2. once Apple accepts it, the ticket is stapled to the app, and electron-builder makes the DMG, the zip used for updates, their
//      blockmaps and latest-mac.yml from the stapled app (--prepackaged: nothing is packed or signed again);
//   3. the DMG is signed and sent to Apple; once Apple accepts it, the ticket is stapled to it and the DMG's blockmap and its entry in
//      latest-mac.yml are made again, since signing and stapling change its bytes.
// A run waits for Apple at most waitMs (20 minutes) on a submission it made itself; Apple can take hours, a day for a new team. When Apple
// has not answered by then the run ends "waiting for Apple", not failed: the state folder holds state.json (the submission ids, which
// stage it stopped at) and files/ (what it signed and sent), and release.yml saves them as the artifacts mac-notarization-<version> and
// mac-notarization-files-<version>. The run then starts notarization-check.yml for that version, which asks Apple every hour and, once
// Apple has answered, starts a pick-up (release.yml with pick_up; by hand too), which finds the newest saved state, asks Apple, and goes
// on from where it stopped. It never signs the app again and never sends
// Apple a file it already has. A refused submission ends the build with Apple's log and is saved as refused, so nobody picks it up.
// With LOOP_NOW_NOTARIZE=false (release.yml's notarize input, off only for trial builds; a tag push always notarizes) the DMG and the zip
// are made and the DMG signed the same way, nothing goes to Apple and nothing is saved: Gatekeeper refuses a downloaded copy of such a
// build.
// Needs LOOP_NOW_CODESIGN_IDENTITY and CSC_KEYCHAIN (the identity and the keychain it is in), APPLE_API_KEY (the path of the .p8 file),
// APPLE_API_KEY_ID and APPLE_API_ISSUER (scripts/release/macos-signing.sh sets them), and for the commands that look on GitHub,
// GITHUB_REPOSITORY and GH_TOKEN (gh). Run from desktop/:
//   node scripts/notarize.js release <out dir> <state dir>     after electron-builder packed and signed the app; LOOP_NOW_VERSION, LOOP_NOW_RELEASE_TAG
//                                                               (empty for a build that is not published) and GITHUB_RUN_ID describe it
//   node scripts/notarize.js not-waiting <version>             fails when that version is waiting for Apple: pick it up instead
//   node scripts/notarize.js find <version> <saved dir>        downloads the newest saved state of that version
//   node scripts/notarize.js resume <saved dir> <out dir> <state dir>   the pick-up itself
//   node scripts/notarize.js waiting [<version>]               the versions waiting for Apple (saved in the last 7 days), as JSON;
//                                                               with a version, that version alone if it still waits
//   node scripts/notarize.js answered <version>                whether Apple has answered the submission that version waits for
//                                                               (none: nothing waits)
// Each writes its results as step outputs (GITHUB_OUTPUT) and, when it stops waiting, a note in the step summary.
const { execFileSync } = require('node:child_process')
const { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { basename, dirname, join } = require('node:path')

const FORMAT = 1
const WORKFLOW = '.github/workflows/release.yml'
const projectDir = join(__dirname, '..')

const stateArtifact = (version) => `mac-notarization-${version}`
const filesArtifact = (version) => `mac-notarization-files-${version}`
const pending = (state) => state.stage === 'app' || state.stage === 'dmg'
const what = (part) => (part === 'app' ? 'the app' : 'the DMG')
const firstLine = (error) => String(error && error.message ? error.message : error).split('\n')[0]
const iso = (ms) => new Date(ms).toISOString()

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

// Runs a command and returns its standard output; errors always show. extra.show lets its output show too (electron-builder);
// extra.env replaces the environment.
function run(command, args, extra = {}) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    cwd: extra.cwd,
    env: extra.env ?? process.env,
    stdio: ['ignore', extra.show ? 'inherit' : 'pipe', 'inherit'],
  })
}

// GitHub Actions' files for step outputs and the step summary; standard output elsewhere.
function actionsFile(name, text) {
  if (process.env[name]) appendFileSync(process.env[name], text)
  else process.stdout.write(text)
}

const defaults = {
  run,
  env: process.env,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: (line) => console.log(line),
  now: () => Date.now(),
  output: (name, value) => actionsFile('GITHUB_OUTPUT', `${name}=${value}\n`),
  summary: (markdown) => actionsFile('GITHUB_STEP_SUMMARY', markdown),
  pollMs: 30_000,
  // How long a run waits for Apple on a submission it made itself before saving it for a pick-up.
  waitMs: 20 * 60_000,
  // How long a pick-up keeps asking Apple through network errors about a saved submission.
  retryMs: 5 * 60_000,
  // The notarization check looks at states saved this recently (a pick-up by hand works as long as the artifacts are kept).
  recentMs: 7 * 24 * 60 * 60_000,
}

async function retry(label, attempts, options, action) {
  for (let attempt = 1; ; attempt++) {
    try {
      return action()
    } catch (error) {
      if (attempt >= attempts) throw error
      options.log(`${label} failed (${firstLine(error)}); trying again`)
      await options.sleep(options.pollMs)
    }
  }
}

// An annotation on the run's page under GitHub Actions; a plain line elsewhere.
function notice(options, title, text) {
  options.log(options.env.GITHUB_ACTIONS === 'true' ? `::notice title=${title}::${text}` : `${title}: ${text}`)
}

function keyArgs(env) {
  return ['--key', need(env, 'APPLE_API_KEY'), '--key-id', need(env, 'APPLE_API_KEY_ID'), '--issuer', need(env, 'APPLE_API_ISSUER')]
}

// Sends a .zip or .dmg to Apple without waiting (notarytool's own --wait gives up on the first network error) and returns the
// submission id. A failed upload is tried again.
async function submit(file, options) {
  const submitted = await retry(`Uploading ${basename(file)}`, 3, options, () =>
    JSON.parse(options.run('xcrun', ['notarytool', 'submit', file, ...keyArgs(options.env), '--output-format', 'json', '--no-wait'])),
  )
  if (!submitted.id) throw new Error(`notarytool submit gave no submission id: ${JSON.stringify(submitted)}`)
  options.log(`Sent ${basename(file)} to Apple: submission ${submitted.id}`)
  return submitted.id
}

// Asks Apple about a submission until it has an answer: patient keeps asking every pollMs while it is In Progress, until `until`;
// otherwise the first answer is it. Network errors are asked again until `until`. Returns notarytool's answer ({ status, message }), the
// last In Progress one when `until` has passed, or { error } when Apple could not be reached at all.
async function ask(id, options, { until, patient }) {
  const key = keyArgs(options.env)
  let last
  let error
  for (;;) {
    try {
      last = JSON.parse(options.run('xcrun', ['notarytool', 'info', id, ...key, '--output-format', 'json']))
      if (last.status !== 'In Progress' || !patient) return last
    } catch (err) {
      error = err
      options.log(`Asking Apple about submission ${id} failed (${firstLine(err)}); asking again`)
    }
    if (options.now() >= until) return last ?? { error }
    await options.sleep(options.pollMs)
  }
}

// Staples the ticket to a file (stapling fetches it from Apple too, and right after the answer it may not be there yet) and checks it.
// False when that keeps failing.
async function staple(file, options) {
  try {
    await retry(`Stapling ${basename(file)}`, 5, options, () => options.run('xcrun', ['stapler', 'staple', file]))
    options.run('xcrun', ['stapler', 'validate', file])
    return true
  } catch (error) {
    options.log(`Stapling ${basename(file)} failed: ${firstLine(error)}`)
    return false
  }
}

function signDmg(dmg, options) {
  const env = options.env
  options.run('codesign', ['--force', '--sign', need(env, 'LOOP_NOW_CODESIGN_IDENTITY'), '--keychain', need(env, 'CSC_KEYCHAIN'), '--timestamp', dmg])
}

// The one file with this extension in dir.
function only(dir, extension) {
  const found = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(extension)) : []
  if (found.length !== 1) throw new Error(`Expected one ${extension} in ${dir}, found ${found.length === 0 ? 'none' : found.join(', ')}`)
  return join(dir, found[0])
}

// electron-builder makes the DMG, the update zip, their blockmaps and latest-mac.yml from the app as it is (--prepackaged: it neither
// packs nor signs it again), into the output folder of electron-builder.config.js. That config wants the server bundle, which is in the app.
// What an earlier packing left there goes first: electron-builder keeps a zip that is newer than the app folder ("Archive file is up to
// date"), and a zip made before stapling always is, since stapling does not touch the app folder itself.
function packageApp(app, outDir, options) {
  for (const name of readdirSync(outDir)) {
    if (/\.(dmg|zip|blockmap)$/.test(name) || name === 'latest-mac.yml') rmSync(join(outDir, name), { force: true })
  }
  options.run(
    join(projectDir, 'node_modules', '.bin', 'electron-builder'),
    ['--projectDir', projectDir, '--config', 'electron-builder.config.js', '--prepackaged', app, '--mac', 'dmg', 'zip', '--arm64', '--publish', 'never'],
    { cwd: projectDir, show: true, env: { ...options.env, LOOP_NOW_DESKTOP_BUNDLE: join(app, 'Contents', 'Resources', 'server') } },
  )
  return only(outDir, '.dmg')
}

// Unpacks the update zip the way Squirrel does and checks that the app in it carries its ticket.
function checkZipTicket(zip, appName, options) {
  const dir = mkdtempSync(join(tmpdir(), 'loop-now-zip-'))
  try {
    options.run('ditto', ['-x', '-k', zip, dir])
    try {
      options.run('xcrun', ['stapler', 'validate', join(dir, appName)])
    } catch (error) {
      throw new Error(`The app in ${basename(zip)} has no stapled ticket: ${firstLine(error)}`)
    }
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

// Writes the state folder: state.json, and in files/ these files (copied unless they are there already). The files of the stage before
// go: a state names only what a pick-up of it needs.
function save(stateDir, state, files = []) {
  const dir = join(stateDir, 'files')
  const keep = new Set(files.map((file) => basename(file)))
  if (existsSync(dir)) for (const name of readdirSync(dir)) if (!keep.has(name)) rmSync(join(dir, name), { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  for (const file of files) if (dirname(file) !== dir) copyFileSync(file, join(dir, basename(file)))
  const saved = { ...state }
  if (keep.size > 0) saved.files = [...keep].sort()
  else delete saved.files
  writeFileSync(join(stateDir, 'state.json'), `${JSON.stringify(saved, null, 2)}\n`)
  return saved
}

function readState(dir) {
  return JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
}

// What to do while a version waits for Apple, for the step summary (markdown) and the run's annotations (plain).
function waitingNote(state, part, reply, options) {
  const sub = state[part]
  const repo = options.env.GITHUB_REPOSITORY || 'AI-for-anyone/loop-now'
  const code = (text, markdown) => (markdown ? `\`${text}\`` : text)
  const why = (markdown) => {
    const about = `${what(part)} of ${state.version} (submission ${code(sub.submission, markdown)}, sent ${sub.submitted})`
    if (reply.status === 'Accepted') return `Apple accepted ${about}, but stapling its ticket failed; the pick-up staples it.`
    if (reply.status === 'In Progress') return `Apple has not answered yet about ${about}.`
    return `Apple could not be reached about ${about}: ${firstLine(reply.error)}.`
  }
  const pickUp = `gh workflow run release.yml --repo ${repo} --ref main -f version=${state.version} -f pick_up=true`
  notice(options, 'Waiting for Apple', `${why(false)} The signed files and the submission are saved in run ${state.run}; pick up with: ${pickUp}`)
  options.summary(
    [
      '### Waiting for Apple',
      '',
      `${why(true)} Nothing is lost: what was signed and sent is saved in run ${state.run} (artifacts \`${stateArtifact(state.version)}\` and \`${filesArtifact(state.version)}\`).`,
      '',
      '- Do not re-run the build: that signs and sends new files and starts the wait for Apple over.',
      `- The notarization check this run started (\`notarization-check.yml\`) asks Apple every hour and starts the pick-up once Apple answers. By hand: \`${pickUp}\``,
      `- Asking Apple yourself, with the notary key: \`xcrun notarytool info ${sub.submission} --key <AuthKey_….p8> --key-id <key id> --issuer <issuer id>\`; \`notarytool history\` lists the team's submissions and \`notarytool log <id>\` says why one was refused.`,
      '',
    ].join('\n'),
  )
}

// Waits for Apple's answer about state[part]: up to waitMs after it was sent when this run sent it (own), otherwise one answer (asked
// again through network errors for retryMs). True when accepted; false when still waiting (with the note said); a refusal is saved in
// the state folder and thrown, after Apple's log.
async function accepted(state, part, ctx, options) {
  const sub = state[part]
  const until = ctx.own ? Date.parse(sub.submitted) + options.waitMs : options.now() + options.retryMs
  const reply = await ask(sub.submission, options, { until, patient: ctx.own })
  if (reply.status === 'Accepted') return true
  if (reply.status === 'In Progress' || (reply.status === undefined && ctx.own)) {
    waitingNote(state, part, reply, options)
    return false
  }
  if (reply.status === undefined) throw new Error(`Could not reach Apple about submission ${sub.submission}: ${firstLine(reply.error)}`)
  // Apple's log names each file it refused and why.
  try {
    options.log(options.run('xcrun', ['notarytool', 'log', sub.submission, ...keyArgs(options.env)]))
  } catch {
    // The status below is reported either way.
  }
  save(ctx.stateDir, { ...state, run: ctx.run, stage: 'failed', [part]: { ...sub, status: reply.status } })
  throw new Error(`Apple refused ${what(part)} of ${state.version}: submission ${sub.submission} ended ${reply.status}${reply.message ? ` (${reply.message})` : ''}`)
}

// Goes on from the state as far as Apple's answers allow: 'done' when the DMG, the zip, their blockmaps and latest-mac.yml in outDir are
// final, 'waiting' otherwise. ctx: outDir, stateDir (written whenever the state changes), run (this run's id), own (this run sent the
// current submission), answered (Apple already accepted the current submission).
async function advance(state, ctx, options) {
  if (state.stage === 'app') {
    if (!ctx.answered && !(await accepted(state, 'app', ctx, options))) return 'waiting'
    const app = only(join(ctx.outDir, 'mac-arm64'), '.app')
    if (!(await staple(app, options))) {
      waitingNote(state, 'app', { status: 'Accepted' }, options)
      return 'waiting'
    }
    const dmg = packageApp(app, ctx.outDir, options)
    const zip = only(ctx.outDir, '.zip')
    checkZipTicket(zip, basename(app), options)
    signDmg(dmg, options)
    const sent = { file: basename(dmg), submission: await submit(dmg, options), submitted: iso(options.now()) }
    state = save(ctx.stateDir, { ...state, run: ctx.run, stage: 'dmg', app: { ...state.app, status: 'Accepted' }, dmg: sent }, [
      dmg,
      zip,
      `${zip}.blockmap`,
      join(ctx.outDir, 'latest-mac.yml'),
    ])
    ctx = { ...ctx, own: true, answered: false }
  }
  if (state.stage === 'dmg') {
    if (!ctx.answered && !(await accepted(state, 'dmg', ctx, options))) return 'waiting'
    const dmg = join(ctx.outDir, state.dmg.file)
    if (!(await staple(dmg, options))) {
      waitingNote(state, 'dmg', { status: 'Accepted' }, options)
      return 'waiting'
    }
    await refreshUpdateInfo(dmg)
    save(ctx.stateDir, { ...state, run: ctx.run, stage: 'done', dmg: { ...state.dmg, status: 'Accepted' } })
    options.log(`Notarized and stapled: ${basename(dmg)} and the app in it and in the update zip`)
    return 'done'
  }
  throw new Error(`Nothing to go on with: the state of ${state.version} is ${state.stage}`)
}

// The release run of a Developer ID build, after electron-builder packed and signed the app in outDir/mac-arm64 (the zip it made then is
// replaced). build: version, tag (empty when the build is not published), run (this run's id), source (the commit the app was built from).
async function release(outDir, stateDir, build, overrides = {}) {
  const options = { ...defaults, ...overrides }
  const app = only(join(outDir, 'mac-arm64'), '.app')
  // Without its update feed the app could never find an update; electron-builder leaves it out when packing for --dir.
  if (!existsSync(join(app, 'Contents', 'Resources', 'app-update.yml'))) throw new Error(`${basename(app)} has no Contents/Resources/app-update.yml`)
  if (!notarizing(options.env)) {
    const dmg = packageApp(app, outDir, options)
    signDmg(dmg, options)
    options.log(`${basename(dmg)}: signed with the Developer ID, not notarized (LOOP_NOW_NOTARIZE=false)`)
    await refreshUpdateInfo(dmg)
    return 'done'
  }
  keyArgs(options.env)
  rmSync(stateDir, { recursive: true, force: true })
  mkdirSync(join(stateDir, 'files'), { recursive: true })
  const zip = join(stateDir, 'files', basename(app).replace(/\.app$/, '.zip'))
  options.run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip])
  const sent = { file: basename(zip), submission: await submit(zip, options), submitted: iso(options.now()) }
  const run = String(build.run)
  const state = save(stateDir, { format: FORMAT, version: build.version, tag: build.tag, buildRun: run, source: build.source, run, stage: 'app', app: sent }, [zip])
  return advance(state, { outDir, stateDir, run, own: true }, options)
}

// The pick-up: savedDir holds the state find() downloaded. Asks Apple first; only once it has answered are the saved files downloaded
// (into savedDir/files) and put back into outDir, and the build goes on. A new state goes to stateDir, which stays empty when nothing
// changed.
async function resume(savedDir, outDir, stateDir, overrides = {}) {
  const options = { ...defaults, ...overrides }
  const state = readState(savedDir)
  if (!pending(state)) throw new Error(`Nothing to pick up: the state of ${state.version} is ${state.stage}`)
  const ctx = { outDir, stateDir, run: String(need(options.env, 'GITHUB_RUN_ID')), own: false }
  if (!(await accepted(state, state.stage, ctx, options))) return 'waiting'
  const files = join(savedDir, 'files')
  const repo = need(options.env, 'GITHUB_REPOSITORY')
  options.run('gh', ['run', 'download', String(state.run), '--repo', repo, '--name', filesArtifact(state.version), '--dir', files])
  mkdirSync(outDir, { recursive: true })
  if (state.stage === 'app') {
    options.run('ditto', ['-x', '-k', join(files, state.app.file), join(outDir, 'mac-arm64')])
  } else {
    for (const name of state.files) copyFileSync(join(files, name), join(outDir, name))
    // The app as users get it, for the signature checks after this.
    options.run('ditto', ['-x', '-k', only(outDir, '.zip'), join(outDir, 'mac-arm64')])
  }
  return advance(state, { ...ctx, answered: true }, options)
}

// Whether a run of release.yml in this repository saved it, on a tag push or a manual run: not a pull request's or another workflow's.
function trusted(run, repo) {
  return run.path === WORKFLOW && (run.event === 'push' || run.event === 'workflow_dispatch') && run.repository?.full_name === repo && run.head_repository?.full_name === repo
}

// Downloads the newest state of this version saved by a trusted run into dir and returns it; null when there is none.
async function find(version, dir, overrides = {}) {
  const options = { ...defaults, ...overrides }
  const repo = need(options.env, 'GITHUB_REPOSITORY')
  const name = stateArtifact(version)
  const { artifacts } = JSON.parse(options.run('gh', ['api', `repos/${repo}/actions/artifacts?name=${encodeURIComponent(name)}&per_page=100`]))
  const newestFirst = artifacts
    .filter((artifact) => artifact.name === name && !artifact.expired)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)
  for (const artifact of newestFirst) {
    const runId = String(artifact.workflow_run.id)
    if (!trusted(JSON.parse(options.run('gh', ['api', `repos/${repo}/actions/runs/${runId}`])), repo)) {
      options.log(`Skipping ${name} of run ${runId}: not saved by ${WORKFLOW} on a tag push or a manual run of ${repo}`)
      continue
    }
    rmSync(dir, { recursive: true, force: true })
    options.run('gh', ['run', 'download', runId, '--repo', repo, '--name', name, '--dir', dir])
    const state = readState(dir)
    if (state.format !== FORMAT || state.version !== version || String(state.run) !== runId) {
      throw new Error(`${name} of run ${runId} does not hold the state of ${version} saved by run ${runId}`)
    }
    return state
  }
  return null
}

async function withScratch(action) {
  const dir = mkdtempSync(join(tmpdir(), 'loop-now-notarization-'))
  try {
    return await action(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Fails when this version is waiting for Apple: building it again would sign and send new files, and the wait would start over.
async function checkNotWaiting(version, overrides = {}) {
  const options = { ...defaults, ...overrides }
  const state = await withScratch((dir) => find(version, dir, options))
  if (state && pending(state)) {
    const repo = need(options.env, 'GITHUB_REPOSITORY')
    throw new Error(
      `${version} is waiting for Apple (run ${state.run}, submission ${state[state.stage].submission}); building it again would sign and send new files. Pick it up instead: gh workflow run release.yml --repo ${repo} --ref main -f version=${version} -f pick_up=true`,
    )
  }
}

// The versions whose newest state, saved in the last recentMs, waits for Apple. With a version (a round of the notarization check of
// that version): that version alone, or none, with a notice saying why it no longer waits.
async function waitingVersions(version, overrides = {}) {
  const options = { ...defaults, ...overrides }
  const repo = need(options.env, 'GITHUB_REPOSITORY')
  const since = options.now() - options.recentMs
  const isRecent = (artifact) => !artifact.expired && Date.parse(artifact.created_at) >= since
  if (version) return waitingVersion(version, isRecent, repo, options)
  const versions = new Set()
  for (let page = 1; page <= 20; page++) {
    const { artifacts } = JSON.parse(options.run('gh', ['api', `repos/${repo}/actions/artifacts?per_page=100&page=${page}`]))
    const recent = artifacts.filter(isRecent)
    for (const artifact of recent) {
      const version = /^mac-notarization-(\d\S*)$/.exec(artifact.name)?.[1]
      if (version) versions.add(version)
    }
    if (artifacts.length < 100 || recent.length === 0) break
  }
  const waiting = []
  for (const version of versions) {
    const state = await withScratch((dir) => find(version, dir, options))
    if (state && pending(state)) waiting.push(version)
  }
  return waiting
}

async function waitingVersion(version, isRecent, repo, options) {
  if (!/^\d\S*$/.test(version)) throw new Error(`${JSON.stringify(version)} is not a version number like 0.4.1 (without v)`)
  const nothing = (why) => {
    notice(options, 'Nothing waits for Apple', why)
    return []
  }
  const name = stateArtifact(version)
  const { artifacts } = JSON.parse(options.run('gh', ['api', `repos/${repo}/actions/artifacts?name=${encodeURIComponent(name)}&per_page=100`]))
  if (!artifacts.some((artifact) => artifact.name === name && isRecent(artifact))) {
    const days = Math.round(options.recentMs / (24 * 60 * 60_000))
    return nothing(`nothing of ${version} was saved in the last ${days} days (a pick-up by hand works as long as the artifacts are kept)`)
  }
  const state = await withScratch((dir) => find(version, dir, options))
  if (!state) return nothing(`release.yml saved no notarization of ${version}`)
  if (state.stage === 'done') return nothing(`${version} was finished by run ${state.run}`)
  if (!pending(state)) return nothing(`Apple refused ${version} (run ${state.run}); it has to be built again`)
  options.log(`${version} waits for Apple on ${what(state.stage)} (submission ${state[state.stage].submission}, run ${state.run})`)
  return [version]
}

// Whether Apple has answered the submission this version waits for (accepted or refused: either way a pick-up has something to do); null
// when nothing waits.
async function answered(version, overrides = {}) {
  const options = { ...defaults, ...overrides }
  const state = await withScratch((dir) => find(version, dir, options))
  if (!state || !pending(state)) {
    options.log(`${version}: nothing waits for Apple${state ? ` (the newest state, of run ${state.run}, is ${state.stage})` : ''}`)
    return null
  }
  const sub = state[state.stage]
  const reply = await ask(sub.submission, options, { until: options.now() + options.retryMs, patient: false })
  if (reply.status === undefined) throw new Error(`Could not reach Apple about submission ${sub.submission}: ${firstLine(reply.error)}`)
  options.log(`${version}: ${what(state.stage)} (submission ${sub.submission}, sent ${sub.submitted}) is ${reply.status}`)
  return reply.status !== 'In Progress'
}

exports.notarizing = notarizing
exports.refreshUpdateInfo = refreshUpdateInfo
exports.release = release
exports.resume = resume
exports.find = find
exports.checkNotWaiting = checkNotWaiting
exports.waitingVersions = waitingVersions
exports.answered = answered

async function main(args) {
  const [command, ...rest] = args
  const options = defaults
  const say = (state) => {
    options.output('stage', state.stage)
    options.output('run', state.run)
    options.output('build_run', state.buildRun)
    options.output('source', state.source)
    options.output('tag', state.tag)
  }
  if (command === 'release' && rest.length === 2) {
    const source = run('git', ['rev-parse', 'HEAD']).trim()
    const build = { version: need(process.env, 'LOOP_NOW_VERSION'), tag: process.env.LOOP_NOW_RELEASE_TAG || '', run: need(process.env, 'GITHUB_RUN_ID'), source }
    options.output('result', await release(rest[0], rest[1], build))
  } else if (command === 'not-waiting' && rest.length === 1) {
    await checkNotWaiting(rest[0])
  } else if (command === 'find' && rest.length === 2) {
    const state = await find(rest[0], rest[1])
    if (!state) throw new Error(`No saved notarization of ${rest[0]} (artifact ${stateArtifact(rest[0])}): nothing to pick up`)
    say(state)
    if (pending(state)) options.log(`${rest[0]} waits for Apple on ${what(state.stage)} (submission ${state[state.stage].submission}, run ${state.run})`)
    else if (state.stage === 'done') notice(options, 'Nothing to pick up', `${rest[0]} was finished by run ${state.run}`)
    else notice(options, 'Nothing to pick up', `Apple refused ${rest[0]} (run ${state.run}); it has to be built again`)
  } else if (command === 'resume' && rest.length === 3) {
    options.output('result', await resume(rest[0], rest[1], rest[2]))
  } else if (command === 'waiting' && rest.length <= 1) {
    const version = rest[0] ?? ''
    const versions = await waitingVersions(version)
    if (!version) options.log(versions.length > 0 ? `Waiting for Apple: ${versions.join(', ')}` : 'Nothing waits for Apple')
    options.output('versions', JSON.stringify(versions))
  } else if (command === 'answered' && rest.length === 1) {
    options.output('answered', (await answered(rest[0])) ?? 'none')
  } else {
    const usage = readFileSync(__filename, 'utf8').split('\n').filter((line) => line.startsWith('//   node'))
    console.error(usage.map((line) => line.slice(5)).join('\n'))
    process.exit(2)
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
