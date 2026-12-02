import * as Application from 'expo-application'
import type { PushEnvironment } from '../relay/types'

// expo-application's ApplicationReleaseType values.
const RELEASE_TYPE_SIMULATOR = 1
const RELEASE_TYPE_ENTERPRISE = 2
const RELEASE_TYPE_DEVELOPMENT = 3
const RELEASE_TYPE_AD_HOC = 4
const RELEASE_TYPE_APP_STORE = 5

export interface ApnsEnvironmentDeps {
  // The aps-environment of the embedded provisioning profile; null when there is none.
  getApsEnvironmentAsync: () => Promise<string | null>
  getReleaseTypeAsync: () => Promise<number>
  isDevBuild: boolean
}

const defaultDeps: ApnsEnvironmentDeps = {
  getApsEnvironmentAsync: () => Application.getIosPushNotificationServiceEnvironmentAsync(),
  getReleaseTypeAsync: () => Application.getIosApplicationReleaseTypeAsync(),
  isDevBuild: typeof __DEV__ !== 'undefined' && __DEV__,
}

// Tells which APNs gateway this iOS build's device tokens belong to. Development-signed builds
// name it in their provisioning profile; the simulator has no profile and uses the sandbox;
// TestFlight and App Store builds carry no profile and use production.
export async function resolveApnsEnvironment(
  deps: ApnsEnvironmentDeps = defaultDeps,
): Promise<PushEnvironment> {
  try {
    const aps = await deps.getApsEnvironmentAsync()
    if (aps === 'development') return 'sandbox'
    if (aps === 'production') return 'production'
  } catch {
    // Fall through to the release type.
  }
  try {
    const releaseType = await deps.getReleaseTypeAsync()
    if (releaseType === RELEASE_TYPE_SIMULATOR || releaseType === RELEASE_TYPE_DEVELOPMENT) {
      return 'sandbox'
    }
    if (
      releaseType === RELEASE_TYPE_APP_STORE ||
      releaseType === RELEASE_TYPE_AD_HOC ||
      releaseType === RELEASE_TYPE_ENTERPRISE
    ) {
      return 'production'
    }
  } catch {
    // Fall through to the build type.
  }
  return deps.isDevBuild ? 'sandbox' : 'production'
}
