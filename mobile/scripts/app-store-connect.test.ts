import os from 'node:os'
import path from 'node:path'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const asc = require('./app-store-connect.js')

describe('app-store-connect helper', () => {
  it('numbers the next build one above the highest uploaded build', () => {
    expect(asc.nextBuildNumber([])).toBe(1)
    expect(asc.nextBuildNumber(['1'])).toBe(2)
    expect(asc.nextBuildNumber(['9', '10', '2'])).toBe(11)
    expect(asc.nextBuildNumber(['3', '1.2.3', null, ' 4 '])).toBe(5)
  })

  it('never prints a token or an email address', () => {
    const token = 'eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJ4In0.c2lnbmF0dXJl'
    expect(asc.redact(`Generated JWT: ${token}`)).toBe('Generated JWT: <token>')
    expect(asc.redact('A tester with email person@example.com already exists')).toBe(
      'A tester with email <email> already exists',
    )
    expect(
      asc.describeErrors(409, {
        errors: [{ status: '409', code: 'ENTITY_ERROR', title: 'Conflict', detail: 'person@example.com' }],
      }),
    ).toBe('409 · ENTITY_ERROR · Conflict · <email>')
    expect(asc.describeErrors(500, null)).toBe('HTTP 500')
  })

  it('finds the token in altool output', () => {
    const token = 'eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJ4In0.c2lnbmF0dXJl'
    expect(asc.extractJwt(`Running altool at path '/x'...\n\n${token}\n`)).toBe(token)
    expect(asc.extractJwt('Running altool at path')).toBeNull()
  })

  it('picks the account holder among the team users', () => {
    const users = [
      { id: 'a', attributes: { roles: ['DEVELOPER'] } },
      { id: 'b', attributes: { roles: ['ACCOUNT_HOLDER', 'ADMIN'] } },
    ]
    expect(asc.pickAccountHolder(users)?.id).toBe('b')
    expect(asc.pickAccountHolder([users[0]])).toBeNull()
  })

  it('reads the key settings from the environment', () => {
    expect(() => asc.settingsFromEnv({})).toThrow('app-store-connect.env')
    const settings = asc.settingsFromEnv({ ASC_KEY_ID: 'ABC123', ASC_ISSUER_ID: 'issuer' })
    expect(settings.keyPath).toBe(path.join(os.homedir(), '.config', 'loop-now', 'apple', 'AuthKey_ABC123.p8'))
    expect(settings.bundleId).toBe('app.loopnow.mobile')
    expect(settings.internalGroup).toBe('Loop Now team')
    expect(
      asc.settingsFromEnv({ ASC_KEY_ID: 'ABC123', ASC_ISSUER_ID: 'issuer', ASC_KEY_PATH: '~/keys/AuthKey_ABC123.p8' })
        .keyPath,
    ).toBe(path.join(os.homedir(), 'keys', 'AuthKey_ABC123.p8'))
  })
})
