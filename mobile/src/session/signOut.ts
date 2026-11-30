import type { PairedStore } from './pairedStore'

export interface SignOutDeps {
  userId: string | null | undefined
  pairedStore: Pick<PairedStore, 'clearUser'>
  // Runs BEFORE clerkSignOut while the Clerk session token is still valid so the relay removes this phone.
  unregisterPushNotifications?: () => Promise<void>
  clearInMemoryState: () => void
  clearWebViewCookies?: () => Promise<void>
  clerkSignOut: () => Promise<void>
}

// Unregisters push notifications while still authenticated, clears all local session state,
// persisted paired-host markers, and WebView cookies, then signs out of Clerk.
// Every cleanup step runs even if an earlier cleanup hook throws so stale state is never left behind.
export async function performSignOut(deps: SignOutDeps): Promise<void> {
  const errors: unknown[] = []

  if (deps.unregisterPushNotifications) {
    try {
      await deps.unregisterPushNotifications()
    } catch (err) {
      errors.push(err)
    }
  }

  try {
    deps.clearInMemoryState()
  } catch (err) {
    errors.push(err)
  }

  if (deps.userId) {
    try {
      await deps.pairedStore.clearUser(deps.userId)
    } catch (err) {
      errors.push(err)
    }
  }

  if (deps.clearWebViewCookies) {
    try {
      await deps.clearWebViewCookies()
    } catch (err) {
      errors.push(err)
    }
  }

  try {
    await deps.clerkSignOut()
  } catch (err) {
    errors.push(err)
  }

  if (errors.length > 0) {
    throw errors[0]
  }
}
