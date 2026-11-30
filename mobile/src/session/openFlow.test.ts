import { RelayApiError, type RelayHost } from '../relay/types'
import {
  recordPairingConfirmed,
  recoverFromUnauthenticated,
  resolveOpenComputer,
} from './openFlow'
import { createMemoryStorage, createPairedStore } from './pairedStore'

const ONLINE_HOST: RelayHost = {
  id: 'host-1',
  name: 'Studio Mac',
  hostname: 'studio1234.loop-now.app',
  url: 'https://studio1234.loop-now.app',
  online: true,
  lastSeenAt: '2026-11-30T06:00:00.000Z',
}

const OFFLINE_HOST: RelayHost = {
  ...ONLINE_HOST,
  id: 'host-2',
  name: 'Travel MacBook',
  hostname: 'travel5678.loop-now.app',
  online: false,
}

describe('open and reuse-session flow', () => {
  it('refuses to open an offline host without calling the relay', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    const openHost = jest.fn()

    const outcome = await resolveOpenComputer({
      userId: 'user_1',
      host: OFFLINE_HOST,
      relay: { openHost },
      pairedStore,
      deviceName: 'Pixel 9 · Loop Now app',
    })

    expect(outcome).toEqual({ ok: false, reason: 'offline' })
    expect(openHost).not.toHaveBeenCalled()
  })

  it('calls relay open on first visit, then loads https://<hostname>/ directly on subsequent opens', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    const openHost = jest.fn(async () => ({
      redirectTo: 'https://studio1234.loop-now.app/pair#fresh-code',
    }))

    const first = await resolveOpenComputer({
      userId: 'user_1',
      host: ONLINE_HOST,
      relay: { openHost },
      pairedStore,
      deviceName: 'Pixel 9 · Loop Now app',
    })
    expect(first).toEqual({
      ok: true,
      mode: 'pair',
      url: 'https://studio1234.loop-now.app/pair#fresh-code',
    })
    expect(openHost).toHaveBeenCalledTimes(1)

    await recordPairingConfirmed('user_1', ONLINE_HOST, pairedStore)

    const second = await resolveOpenComputer({
      userId: 'user_1',
      host: ONLINE_HOST,
      relay: { openHost },
      pairedStore,
      deviceName: 'Pixel 9 · Loop Now app',
    })
    expect(second).toEqual({
      ok: true,
      mode: 'direct',
      url: 'https://studio1234.loop-now.app/',
    })
    expect(openHost).toHaveBeenCalledTimes(1)
  })

  it('re-pairs via relay when the host hostname changed', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    await recordPairingConfirmed('user_1', ONLINE_HOST, pairedStore)

    const renamedHost: RelayHost = {
      ...ONLINE_HOST,
      hostname: 'newaddr9999.loop-now.app',
      url: 'https://newaddr9999.loop-now.app',
    }
    const openHost = jest.fn(async () => ({
      redirectTo: 'https://newaddr9999.loop-now.app/pair#new-code',
    }))

    const outcome = await resolveOpenComputer({
      userId: 'user_1',
      host: renamedHost,
      relay: { openHost },
      pairedStore,
    })

    expect(outcome).toEqual({
      ok: true,
      mode: 'pair',
      url: 'https://newaddr9999.loop-now.app/pair#new-code',
    })
    expect(openHost).toHaveBeenCalledTimes(1)
  })

  it('clears paired state and re-opens via relay once on 401, then stops on repeated 401', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    await recordPairingConfirmed('user_1', ONLINE_HOST, pairedStore)

    const openHost = jest.fn(async () => ({
      redirectTo: 'https://studio1234.loop-now.app/pair#repair-code',
    }))

    const recovery = await recoverFromUnauthenticated({
      userId: 'user_1',
      host: ONLINE_HOST,
      relay: { openHost },
      pairedStore,
      deviceName: 'Pixel 9 · Loop Now app',
      alreadyRetriedRepair: false,
    })
    expect(recovery).toEqual({
      ok: true,
      mode: 'pair',
      url: 'https://studio1234.loop-now.app/pair#repair-code',
    })
    expect(await pairedStore.isPaired('user_1', ONLINE_HOST.id, ONLINE_HOST.hostname)).toBe(false)

    const secondRecovery = await recoverFromUnauthenticated({
      userId: 'user_1',
      host: ONLINE_HOST,
      relay: { openHost },
      pairedStore,
      deviceName: 'Pixel 9 · Loop Now app',
      alreadyRetriedRepair: true,
    })
    expect(secondRecovery).toEqual({ ok: false, reason: 'repair_exhausted' })
    expect(openHost).toHaveBeenCalledTimes(1)
  })

  it('rejects unexpected redirect origins from the relay', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    const openHost = jest.fn(async () => ({
      redirectTo: 'https://evil.example/pair#stolen',
    }))

    const outcome = await resolveOpenComputer({
      userId: 'user_1',
      host: ONLINE_HOST,
      relay: { openHost },
      pairedStore,
    })
    expect(outcome).toEqual({ ok: false, reason: 'invalid_redirect' })
  })

  it('surfaces RelayApiError cleanly', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    const apiErr = new RelayApiError({ status: 409, code: 'host_offline' })
    const openHost = jest.fn(async () => {
      throw apiErr
    })

    const outcome = await resolveOpenComputer({
      userId: 'user_1',
      host: ONLINE_HOST,
      relay: { openHost },
      pairedStore,
    })
    expect(outcome).toEqual({ ok: false, reason: 'relay_error', error: apiErr })
  })

  it('opens a paired host directly at a sanitized deep-link path (including query and hash)', async () => {
    const pairedStore = createPairedStore(createMemoryStorage())
    await recordPairingConfirmed('user_1', ONLINE_HOST, pairedStore)
    const openHost = jest.fn()

    const withHash = await resolveOpenComputer({
      userId: 'user_1',
      host: ONLINE_HOST,
      relay: { openHost },
      pairedStore,
      initialPath: '/p/loop-now/agents/a1/chat#run-42',
    })
    expect(withHash).toEqual({
      ok: true,
      mode: 'direct',
      url: 'https://studio1234.loop-now.app/p/loop-now/agents/a1/chat#run-42',
    })

    const withQuery = await resolveOpenComputer({
      userId: 'user_1',
      host: ONLINE_HOST,
      relay: { openHost },
      pairedStore,
      initialPath: '/p/loop-now/tasks/t1?record=n9',
    })
    expect(withQuery).toEqual({
      ok: true,
      mode: 'direct',
      url: 'https://studio1234.loop-now.app/p/loop-now/tasks/t1?record=n9',
    })

    const badPath = await resolveOpenComputer({
      userId: 'user_1',
      host: ONLINE_HOST,
      relay: { openHost },
      pairedStore,
      initialPath: '//evil.example/steal',
    })
    expect(badPath).toEqual({
      ok: true,
      mode: 'direct',
      url: 'https://studio1234.loop-now.app/',
    })
    expect(openHost).not.toHaveBeenCalled()
  })
})
