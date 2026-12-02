import type { ExpoConfig } from 'expo/config'

const BUILD_NUMBER_ENV = 'LOOP_NOW_IOS_BUILD_NUMBER'

function loadConfig(buildNumber: string | undefined): ExpoConfig {
  const previous = process.env[BUILD_NUMBER_ENV]
  if (buildNumber === undefined) {
    delete process.env[BUILD_NUMBER_ENV]
  } else {
    process.env[BUILD_NUMBER_ENV] = buildNumber
  }
  try {
    let config: ExpoConfig | undefined
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      config = require('../../app.config').default as ExpoConfig
    })
    if (!config) throw new Error('app.config did not load')
    return config
  } finally {
    if (previous === undefined) {
      delete process.env[BUILD_NUMBER_ENV]
    } else {
      process.env[BUILD_NUMBER_ENV] = previous
    }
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
})
