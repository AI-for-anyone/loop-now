import { execFileSync } from 'node:child_process'
import path from 'node:path'

import { appVersion } from './app-version.js'

describe('app version', () => {
  it('is 0.1.0 without a version', () => {
    expect(appVersion(undefined)).toEqual({ versionName: '0.1.0', versionCode: 100099 })
    expect(appVersion('  ')).toEqual({ versionName: '0.1.0', versionCode: 100099 })
  })

  it('makes the versionCode from the release version', () => {
    expect(appVersion('0.4.70')).toEqual({ versionName: '0.4.70', versionCode: 407099 })
    expect(appVersion(' 1.0.0 ')).toEqual({ versionName: '1.0.0', versionCode: 100000099 })
    expect(appVersion('0.5.0-beta.1')).toEqual({ versionName: '0.5.0-beta.1', versionCode: 500001 })
    expect(appVersion('20.999.999').versionCode).toBe(2099999999)
  })

  it('grows with every newer version, a beta below its release', () => {
    const order = [
      '0.1.0',
      '0.3.9',
      '0.4.0-beta.1',
      '0.4.0-beta.2',
      '0.4.0-beta.98',
      '0.4.0',
      '0.4.1',
      '0.4.70',
      '0.4.999',
      '0.5.0-beta.1',
      '0.5.0',
      '0.999.999',
      '1.0.0-beta.1',
      '1.0.0',
      '20.0.0',
    ]
    const codes = order.map((version) => appVersion(version).versionCode)
    for (let i = 1; i < codes.length; i += 1) {
      expect(codes[i]).toBeGreaterThan(codes[i - 1] as number)
    }
  })

  it('refuses what it cannot number', () => {
    for (const bad of [
      'v0.4.70',
      '0.4',
      '0.4.70.1',
      '00.4.70',
      '0.04.70',
      '0.4.70-rc.1',
      '0.4.70-beta',
      '0.4.70-beta.0',
      '0.4.70-beta.99',
      '0.1000.0',
      '0.4.1000',
      '21.0.0',
    ]) {
      expect(() => appVersion(bad)).toThrow('LOOP_NOW_APP_VERSION')
    }
  })

  it('prints the versionName and versionCode for the build scripts', () => {
    const script = path.join(__dirname, 'app-version.js')
    expect(execFileSync(process.execPath, [script, '0.4.70'], { encoding: 'utf8' })).toBe('0.4.70 407099\n')
    expect(() =>
      execFileSync(process.execPath, [script, '0.4'], { encoding: 'utf8', stdio: 'pipe' }),
    ).toThrow(/must look like/)
  })
})
