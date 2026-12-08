import { enUS } from '../i18n/en-US'
import { createRelayClient } from '../relay/client'
import { RelayApiError } from '../relay/types'
import { DeleteAccountError, describeDeleteAccountError, performDeleteAccount } from './deleteAccount'

describe('deleting the account', () => {
  it('deletes the relay account first, then the Clerk user, then signs out locally', async () => {
    const order: string[] = []
    await performDeleteAccount({
      deleteRelayAccount: async () => {
        order.push('relay')
      },
      deleteClerkUser: async () => {
        order.push('clerk')
      },
      finishSignOut: async () => {
        order.push('sign-out')
      },
    })
    expect(order).toEqual(['relay', 'clerk', 'sign-out'])
  })

  // With the real relay client: the Clerk user goes only after the relay answered exactly 204.
  it.each([
    [204, true],
    [200, false],
    [202, false],
    [503, false],
  ])('with the relay answering %d, deletes the Clerk user: %s', async (status, deleted) => {
    const relay = createRelayClient({
      getToken: async () => 'tok',
      fetchImpl: (async () => new Response(null, { status })) as unknown as typeof fetch,
      sleep: async () => {},
    })
    const deleteClerkUser = jest.fn(async () => {})
    const finishSignOut = jest.fn(async () => {})

    const run = performDeleteAccount({ deleteRelayAccount: () => relay.deleteAccount(), deleteClerkUser, finishSignOut })

    if (deleted) await expect(run).resolves.toBeUndefined()
    else await expect(run).rejects.toMatchObject({ stage: 'relay' })
    expect(deleteClerkUser).toHaveBeenCalledTimes(deleted ? 1 : 0)
    expect(finishSignOut).toHaveBeenCalledTimes(deleted ? 1 : 0)
  })

  it('keeps the Clerk user and stays signed in when the relay refuses', async () => {
    const deleteClerkUser = jest.fn(async () => {})
    const finishSignOut = jest.fn(async () => {})
    const relayError = new RelayApiError({ status: 503, code: 'not_configured' })

    const failure = performDeleteAccount({
      deleteRelayAccount: async () => {
        throw relayError
      },
      deleteClerkUser,
      finishSignOut,
    })

    await expect(failure).rejects.toBeInstanceOf(DeleteAccountError)
    await expect(failure).rejects.toMatchObject({ stage: 'relay', cause: relayError })
    expect(deleteClerkUser).not.toHaveBeenCalled()
    expect(finishSignOut).not.toHaveBeenCalled()
  })

  it('stays signed in when Clerk refuses after the relay part is done', async () => {
    const finishSignOut = jest.fn(async () => {})

    await expect(
      performDeleteAccount({
        deleteRelayAccount: async () => {},
        deleteClerkUser: async () => {
          throw new Error('forbidden')
        },
        finishSignOut,
      }),
    ).rejects.toMatchObject({ stage: 'clerk' })
    expect(finishSignOut).not.toHaveBeenCalled()
  })

  it('counts as done once the Clerk user is gone, even if local cleanup fails', async () => {
    await expect(
      performDeleteAccount({
        deleteRelayAccount: async () => {},
        deleteClerkUser: async () => {},
        finishSignOut: async () => {
          throw new Error('cookie store busy')
        },
      }),
    ).resolves.toBeUndefined()
  })

  it('says the account was kept, and why when it can', () => {
    expect(
      describeDeleteAccountError(
        new DeleteAccountError('relay', new RelayApiError({ status: 0, code: 'unreachable' })),
        enUS,
      ),
    ).toBe(enUS.settings.deleteAccountFailedUnreachable)
    expect(
      describeDeleteAccountError(
        new DeleteAccountError('relay', new RelayApiError({ status: 502, code: 'upstream_error' })),
        enUS,
      ),
    ).toBe(enUS.settings.deleteAccountFailed)
    expect(describeDeleteAccountError(new DeleteAccountError('clerk', new Error('x')), enUS)).toBe(
      enUS.settings.deleteAccountFailedClerk,
    )
    expect(describeDeleteAccountError(new Error('anything'), enUS)).toBe(enUS.settings.deleteAccountFailed)
  })
})
