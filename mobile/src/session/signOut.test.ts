import { createMemoryStorage, createPairedStore } from './pairedStore'
import { performSignOut } from './signOut'

describe('sign-out state clearing', () => {
  it('clears in-memory state, persisted paired hosts, cookies, and Clerk session', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    await pairedStore.markPaired('user_1', 'host-1', 'studio.loop-now.app')
    await pairedStore.markPaired('user_2', 'host-9', 'other.loop-now.app')

    const callOrder: string[] = []
    await performSignOut({
      userId: 'user_1',
      pairedStore,
      clearInMemoryState: () => {
        callOrder.push('memory')
      },
      clearWebViewCookies: async () => {
        callOrder.push('cookies')
      },
      clerkSignOut: async () => {
        callOrder.push('clerk')
      },
    })

    expect(callOrder).toEqual(['memory', 'cookies', 'clerk'])
    expect(await pairedStore.getAll('user_1')).toEqual({})
    // Other users' paired markers stay isolated.
    expect(await pairedStore.isPaired('user_2', 'host-9', 'other.loop-now.app')).toBe(true)
  })

  it('still completes Clerk sign-out and state reset even if cookie clearing fails', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    await pairedStore.markPaired('user_1', 'host-1', 'studio.loop-now.app')

    const clearInMemoryState = jest.fn()
    const clerkSignOut = jest.fn(async () => {})

    await expect(
      performSignOut({
        userId: 'user_1',
        pairedStore,
        clearInMemoryState,
        clearWebViewCookies: async () => {
          throw new Error('cookie clear failed')
        },
        clerkSignOut,
      }),
    ).rejects.toThrow('cookie clear failed')

    expect(clearInMemoryState).toHaveBeenCalledTimes(1)
    expect(clerkSignOut).toHaveBeenCalledTimes(1)
    expect(await pairedStore.getAll('user_1')).toEqual({})
  })
})
