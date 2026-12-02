#!/usr/bin/env node
// App Store Connect API calls for the iOS app's TestFlight builds, with a team API key.
// The key file is passed by path to Apple's altool, which makes the short-lived token; this script
// never reads the key and never prints the token or anyone's email address.
//
//   node scripts/app-store-connect.js next-build-number   highest uploaded build number + 1 (1 if none)
//   node scripts/app-store-connect.js build <number>      processing and TestFlight state of a build
//   node scripts/app-store-connect.js internal-group      makes sure the internal TestFlight group with
//                                                         access to every build exists and holds the
//                                                         account holder
//
// Environment (scripts/with-app-store-connect-env.sh reads them from
// ~/.config/loop-now/apple/app-store-connect.env): ASC_KEY_ID, ASC_ISSUER_ID, optional ASC_KEY_PATH
// (default ~/.config/loop-now/apple/AuthKey_<ASC_KEY_ID>.p8), optional ASC_BUNDLE_ID
// (default app.loopnow.mobile), optional ASC_INTERNAL_GROUP (default "Loop Now team").
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const API_BASE = 'https://api.appstoreconnect.apple.com'
const DEFAULT_BUNDLE_ID = 'app.loopnow.mobile'
const DEFAULT_INTERNAL_GROUP = 'Loop Now team'
const JWT_PATTERN = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g
const EMAIL_PATTERN = /[^\s"'<>@]+@[^\s"'<>@]+\.[^\s"'<>@]+/g

// Removes tokens and email addresses from text that is about to be printed.
function redact(text) {
  return String(text).replace(JWT_PATTERN, '<token>').replace(EMAIL_PATTERN, '<email>')
}

// The next CFBundleVersion: one more than the highest whole-number build version, 1 when none.
function nextBuildNumber(versions) {
  let highest = 0
  for (const version of versions) {
    const text = String(version ?? '').trim()
    if (!/^[0-9]+$/.test(text)) continue
    highest = Math.max(highest, Number(text))
  }
  return highest + 1
}

function extractJwt(output) {
  const matches = String(output).match(JWT_PATTERN)
  return matches ? matches[0] : null
}

function describeErrors(status, body) {
  const errors = Array.isArray(body?.errors) ? body.errors : []
  if (errors.length === 0) return `HTTP ${status}`
  return errors
    .map((error) => redact([error.status, error.code, error.title, error.detail].filter(Boolean).join(' · ')))
    .join('; ')
}

function settingsFromEnv(env = process.env) {
  const keyId = (env.ASC_KEY_ID ?? '').trim()
  const issuerId = (env.ASC_ISSUER_ID ?? '').trim()
  if (!keyId || !issuerId) {
    throw new Error(
      'ASC_KEY_ID and ASC_ISSUER_ID are not set; put them in ~/.config/loop-now/apple/app-store-connect.env',
    )
  }
  const configuredPath = (env.ASC_KEY_PATH ?? '').trim()
  const keyPath = configuredPath
    ? path.resolve(configuredPath.replace(/^~(?=\/)/, os.homedir()))
    : path.join(os.homedir(), '.config', 'loop-now', 'apple', `AuthKey_${keyId}.p8`)
  return {
    keyId,
    issuerId,
    keyPath,
    bundleId: (env.ASC_BUNDLE_ID ?? '').trim() || DEFAULT_BUNDLE_ID,
    internalGroup: (env.ASC_INTERNAL_GROUP ?? '').trim() || DEFAULT_INTERNAL_GROUP,
  }
}

// Apple's altool makes the token from the key file; it writes the token to its log output.
function makeToken(settings) {
  if (!fs.existsSync(settings.keyPath)) {
    return Promise.reject(new Error(`App Store Connect API key file not found: ${settings.keyPath}`))
  }
  const args = [
    'altool',
    '--generate-jwt',
    '--api-key',
    settings.keyId,
    '--api-issuer',
    settings.issuerId,
    '--p8-file-path',
    settings.keyPath,
  ]
  return new Promise((resolve, reject) => {
    execFile('xcrun', args, { maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const token = extractJwt(`${stdout}\n${stderr}`)
      if (token) {
        resolve(token)
        return
      }
      const detail = redact(`${stderr}`.trim() || `${stdout}`.trim() || (error ? error.message : ''))
      reject(new Error(`altool could not make an App Store Connect token: ${detail}`))
    })
  })
}

function createClient(settings, fetchImpl = fetch) {
  let tokenPromise = null
  async function request(method, pathOrUrl, body) {
    tokenPromise ??= makeToken(settings)
    const token = await tokenPromise
    const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `${API_BASE}${pathOrUrl}`
    const response = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await response.text()
    let parsed = null
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = null
      }
    }
    return { status: response.status, ok: response.ok, body: parsed }
  }
  async function get(pathOrUrl) {
    const result = await request('GET', pathOrUrl)
    if (!result.ok) throw new Error(`GET ${pathOrUrl.split('?')[0]}: ${describeErrors(result.status, result.body)}`)
    return result.body
  }
  // Follows links.next and returns every item of a list.
  async function getAll(pathOrUrl) {
    const items = []
    let next = pathOrUrl
    while (next) {
      const page = await get(next)
      items.push(...(Array.isArray(page?.data) ? page.data : []))
      next = page?.links?.next ?? null
    }
    return items
  }
  return { request, get, getAll }
}

async function findApp(client, settings) {
  const apps = await client.getAll(
    `/v1/apps?filter[bundleId]=${encodeURIComponent(settings.bundleId)}&fields[apps]=bundleId,name`,
  )
  const app = apps.find((item) => item?.attributes?.bundleId === settings.bundleId)
  if (!app) throw new Error(`no App Store Connect app with bundle id ${settings.bundleId}`)
  return app
}

async function listBuilds(client, appId) {
  return client.getAll(
    `/v1/builds?filter[app]=${encodeURIComponent(appId)}&fields[builds]=version&limit=200`,
  )
}

async function commandNextBuildNumber(client, settings) {
  const app = await findApp(client, settings)
  const builds = await listBuilds(client, app.id)
  console.log(String(nextBuildNumber(builds.map((build) => build?.attributes?.version))))
}

async function commandBuild(client, settings, buildNumber) {
  if (!/^[1-9][0-9]*$/.test(buildNumber ?? '')) {
    throw new Error('usage: app-store-connect.js build <build number>')
  }
  const app = await findApp(client, settings)
  const found = await client.get(
    `/v1/builds?filter[app]=${encodeURIComponent(app.id)}&filter[version]=${encodeURIComponent(buildNumber)}` +
      '&include=preReleaseVersion,buildBetaDetail&limit=10',
  )
  const build = Array.isArray(found?.data) ? found.data[0] : undefined
  if (!build) {
    console.log(JSON.stringify({ app: app.id, buildNumber, found: false }, null, 2))
    return
  }
  const included = Array.isArray(found?.included) ? found.included : []
  const byRef = (ref) => included.find((item) => item.type === ref?.type && item.id === ref?.id)
  const preRelease = byRef(build.relationships?.preReleaseVersion?.data)
  const betaDetail = byRef(build.relationships?.buildBetaDetail?.data)
  const groups = await client.getAll(
    `/v1/betaGroups?filter[app]=${encodeURIComponent(app.id)}&fields[betaGroups]=name,isInternalGroup,hasAccessToAllBuilds`,
  )
  const groupsWithBuild = []
  for (const group of groups) {
    let hasBuild = group.attributes?.hasAccessToAllBuilds === true
    if (!hasBuild) {
      const builds = await client.getAll(`/v1/betaGroups/${group.id}/relationships/builds?limit=200`)
      hasBuild = builds.some((item) => item.id === build.id)
    }
    groupsWithBuild.push({
      name: group.attributes?.name ?? null,
      internal: group.attributes?.isInternalGroup === true,
      accessToAllBuilds: group.attributes?.hasAccessToAllBuilds === true,
      hasBuild,
    })
  }
  const attributes = build.attributes ?? {}
  console.log(
    JSON.stringify(
      {
        app: app.id,
        found: true,
        build: build.id,
        version: preRelease?.attributes?.version ?? null,
        buildNumber: attributes.version ?? null,
        processingState: attributes.processingState ?? null,
        usesNonExemptEncryption: attributes.usesNonExemptEncryption ?? null,
        expired: attributes.expired ?? null,
        uploadedDate: attributes.uploadedDate ?? null,
        internalBuildState: betaDetail?.attributes?.internalBuildState ?? null,
        externalBuildState: betaDetail?.attributes?.externalBuildState ?? null,
        groups: groupsWithBuild,
      },
      null,
      2,
    ),
  )
}

// The account holder of the team, as App Store Connect lists its users.
function pickAccountHolder(users) {
  return (
    users.find((user) => Array.isArray(user?.attributes?.roles) && user.attributes.roles.includes('ACCOUNT_HOLDER')) ??
    null
  )
}

function sameEmail(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase()
}

async function commandInternalGroup(client, settings) {
  const app = await findApp(client, settings)
  const groups = await client.getAll(
    `/v1/betaGroups?filter[app]=${encodeURIComponent(app.id)}&fields[betaGroups]=name,isInternalGroup,hasAccessToAllBuilds`,
  )
  let group = groups.find(
    (item) => item.attributes?.isInternalGroup === true && item.attributes?.name === settings.internalGroup,
  )
  let groupAction = 'kept'
  if (!group) {
    const created = await client.request('POST', '/v1/betaGroups', {
      data: {
        type: 'betaGroups',
        attributes: { name: settings.internalGroup, isInternalGroup: true, hasAccessToAllBuilds: true },
        relationships: { app: { data: { type: 'apps', id: app.id } } },
      },
    })
    if (!created.ok) throw new Error(`creating the internal group: ${describeErrors(created.status, created.body)}`)
    group = created.body.data
    groupAction = 'created'
  } else if (group.attributes?.hasAccessToAllBuilds !== true) {
    const updated = await client.request('PATCH', `/v1/betaGroups/${group.id}`, {
      data: { type: 'betaGroups', id: group.id, attributes: { hasAccessToAllBuilds: true } },
    })
    if (!updated.ok) throw new Error(`giving the group every build: ${describeErrors(updated.status, updated.body)}`)
    group = updated.body.data
    groupAction = 'given access to every build'
  }

  const users = await client.getAll('/v1/users?filter[roles]=ACCOUNT_HOLDER&fields[users]=username,firstName,lastName,roles')
  const holder = pickAccountHolder(users)
  if (!holder) throw new Error('App Store Connect lists no account holder')
  const email = holder.attributes?.username
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('the account holder has no email user name')

  const members = await client.getAll(`/v1/betaGroups/${group.id}/betaTesters?fields[betaTesters]=email&limit=200`)
  let testerAction = 'already in the group'
  if (!members.some((tester) => sameEmail(tester.attributes?.email, email))) {
    const added = await client.request('POST', '/v1/betaTesters', {
      data: {
        type: 'betaTesters',
        attributes: {
          email,
          firstName: holder.attributes?.firstName ?? undefined,
          lastName: holder.attributes?.lastName ?? undefined,
        },
        relationships: { betaGroups: { data: [{ type: 'betaGroups', id: group.id }] } },
      },
    })
    if (added.ok) {
      testerAction = 'added'
    } else if (added.status === 409) {
      // Already a tester of this app: link the existing tester to the group.
      const existing = await client.getAll(
        `/v1/betaTesters?filter[email]=${encodeURIComponent(email)}&filter[apps]=${encodeURIComponent(app.id)}&fields[betaTesters]=email`,
      )
      const tester = existing.find((item) => sameEmail(item.attributes?.email, email))
      if (!tester) throw new Error(`adding the account holder: ${describeErrors(added.status, added.body)}`)
      const linked = await client.request('POST', `/v1/betaGroups/${group.id}/relationships/betaTesters`, {
        data: [{ type: 'betaTesters', id: tester.id }],
      })
      if (!linked.ok) throw new Error(`adding the account holder: ${describeErrors(linked.status, linked.body)}`)
      testerAction = 'added (existing tester)'
    } else {
      throw new Error(`adding the account holder: ${describeErrors(added.status, added.body)}`)
    }
  }
  const after = await client.getAll(`/v1/betaGroups/${group.id}/betaTesters?fields[betaTesters]=email&limit=200`)
  console.log(
    JSON.stringify(
      {
        app: app.id,
        group: group.id,
        name: group.attributes?.name ?? settings.internalGroup,
        internal: group.attributes?.isInternalGroup === true,
        accessToAllBuilds: group.attributes?.hasAccessToAllBuilds === true,
        groupAction,
        accountHolder: testerAction,
        accountHolderInGroup: after.some((tester) => sameEmail(tester.attributes?.email, email)),
        testers: after.length,
      },
      null,
      2,
    ),
  )
}

async function main(argv) {
  const [command, argument] = argv
  const settings = settingsFromEnv()
  const client = createClient(settings)
  switch (command) {
    case 'next-build-number':
      return commandNextBuildNumber(client, settings)
    case 'build':
      return commandBuild(client, settings, argument)
    case 'internal-group':
      return commandInternalGroup(client, settings)
    default:
      throw new Error('usage: app-store-connect.js next-build-number | build <build number> | internal-group')
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`error: ${redact(error instanceof Error ? error.message : error)}`)
    process.exit(1)
  })
}

module.exports = {
  createClient,
  describeErrors,
  extractJwt,
  nextBuildNumber,
  pickAccountHolder,
  redact,
  settingsFromEnv,
}
