import type { ExpoConfig } from 'expo/config'

const BUILD_NUMBER_ENV = 'LOOP_NOW_IOS_BUILD_NUMBER'
const APP_VERSION_ENV = 'LOOP_NOW_APP_VERSION'

function loadConfig(buildNumber: string | undefined, version?: string): ExpoConfig {
  const previous = { [BUILD_NUMBER_ENV]: process.env[BUILD_NUMBER_ENV], [APP_VERSION_ENV]: process.env[APP_VERSION_ENV] }
  const set = (name: string, value: string | undefined) => {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
  set(BUILD_NUMBER_ENV, buildNumber)
  set(APP_VERSION_ENV, version)
  try {
    let config: ExpoConfig | undefined
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      config = require('../../app.config').default as ExpoConfig
    })
    if (!config) throw new Error('app.config did not load')
    return config
  } finally {
    for (const [name, value] of Object.entries(previous)) set(name, value)
  }
}

describe('app.config', () => {
  it('uses build number 1 when no build number is given', () => {
    expect(loadConfig(undefined).ios?.buildNumber).toBe('1')
    expect(loadConfig('  ').ios?.buildNumber).toBe('1')
  })

  it('takes the iOS build number from the environment', () => {
    expect(loadConfig('12').ios?.buildNumber).toBe('12')
    expect(loadConfig(' 7 ').ios?.buildNumber).toBe('7')
  })

  it('refuses a build number that is not a positive whole number', () => {
    for (const bad of ['0', '-1', '1.2', 'abc', '01', '3 4']) {
      expect(() => loadConfig(bad)).toThrow(BUILD_NUMBER_ENV)
    }
  })

  it('keeps what a TestFlight build needs', () => {
    const config = loadConfig(undefined)
    expect(config.name).toBe('Loop Now')
    expect(config.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(config.ios?.bundleIdentifier).toBe('app.loopnow.mobile')
    expect(config.ios?.appleTeamId).toBe('JNDYTJC597')
    expect(config.ios?.supportsTablet).toBe(false)
    expect(config.ios?.config?.usesNonExemptEncryption).toBe(false)
    expect(config.icon).toBe('./assets/icon.png')
  })

  it('is version 0.1.0 without a release version', () => {
    const config = loadConfig(undefined)
    expect(config.version).toBe('0.1.0')
    expect(config.android?.versionCode).toBe(100099)
    expect(config.extra?.appVersion).toBe('0.1.0')
  })

  it('carries the release version and its Android versionCode', () => {
    const config = loadConfig(undefined, '0.4.70')
    expect(config.version).toBe('0.4.70')
    expect(config.android?.versionCode).toBe(407099)
    expect(config.android?.package).toBe('app.loopnow.mobile')
    expect(config.extra?.appVersion).toBe('0.4.70')
    expect(loadConfig(undefined, '0.5.0-beta.1').android?.versionCode).toBe(500001)
  })

  it('refuses a release version it cannot number', () => {
    expect(() => loadConfig(undefined, 'v0.4.70')).toThrow(APP_VERSION_ENV)
  })
})
