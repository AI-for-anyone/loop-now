import { resolveApnsEnvironment, type ApnsEnvironmentDeps } from './apnsEnvironment'

// ApplicationReleaseType values from expo-application.
const UNKNOWN = 0
const SIMULATOR = 1
const ENTERPRISE = 2
const DEVELOPMENT = 3
const AD_HOC = 4
const APP_STORE = 5

function deps(overrides: Partial<ApnsEnvironmentDeps>): ApnsEnvironmentDeps {
  return {
    getApsEnvironmentAsync: async () => null,
    getReleaseTypeAsync: async () => UNKNOWN,
    isDevBuild: false,
    ...overrides,
  }
}

describe('resolveApnsEnvironment', () => {
  it('follows the embedded provisioning profile when it names one', async () => {
    await expect(
      resolveApnsEnvironment(deps({ getApsEnvironmentAsync: async () => 'development' })),
    ).resolves.toBe('sandbox')
    await expect(
      resolveApnsEnvironment(deps({ getApsEnvironmentAsync: async () => 'production' })),
    ).resolves.toBe('production')
  })

  it('uses the sandbox on the simulator, which has no provisioning profile', async () => {
    await expect(
      resolveApnsEnvironment(deps({ getReleaseTypeAsync: async () => SIMULATOR })),
    ).resolves.toBe('sandbox')
  })

  it('uses production for TestFlight and App Store builds, which carry no profile', async () => {
    await expect(
      resolveApnsEnvironment(deps({ getReleaseTypeAsync: async () => APP_STORE })),
    ).resolves.toBe('production')
    await expect(
      resolveApnsEnvironment(deps({ getReleaseTypeAsync: async () => AD_HOC })),
    ).resolves.toBe('production')
    await expect(
      resolveApnsEnvironment(deps({ getReleaseTypeAsync: async () => ENTERPRISE })),
    ).resolves.toBe('production')
  })

  it('uses the sandbox for development-signed builds', async () => {
    await expect(
      resolveApnsEnvironment(deps({ getReleaseTypeAsync: async () => DEVELOPMENT })),
    ).resolves.toBe('sandbox')
  })

  it('falls back on the build type when nothing can be read', async () => {
    const failing = {
      getApsEnvironmentAsync: async () => {
        throw new Error('no native module')
      },
      getReleaseTypeAsync: async () => {
        throw new Error('no native module')
      },
    }
    await expect(resolveApnsEnvironment(deps({ ...failing, isDevBuild: true }))).resolves.toBe(
      'sandbox',
    )
    await expect(resolveApnsEnvironment(deps({ ...failing, isDevBuild: false }))).resolves.toBe(
      'production',
    )
    await expect(resolveApnsEnvironment(deps({ isDevBuild: true }))).resolves.toBe('sandbox')
  })
})
