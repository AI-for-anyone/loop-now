import type { PairedStore } from './pairedStore'

export interface SignOutDeps {
  userId: string | null | undefined
  pairedStore: Pick<PairedStore, 'clearUser'>
  clearInMemoryState: () => void
  clearWebViewCookies?: () => Promise<void>
  clerkSignOut: () => Promise<void>
}

// Clears all local session state, persisted paired-host markers, and Clerk authentication.
// Every cleanup step runs even if an earlier cleanup hook throws so stale state is never left behind.
export async function performSignOut(deps: SignOutDeps): Promise<void> {
  const errors: unknown[] = []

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
