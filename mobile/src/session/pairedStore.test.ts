import { createMemoryStorage, createPairedStore, type KeyValueStorage } from './pairedStore'

describe('pairedStore', () => {
  it('recovers cleanly from malformed stored JSON', async () => {
    const storage = createMemoryStorage()
    await storage.setItem('loopnow_paired_hosts_v1_user_1', '{not valid json')
    const store = createPairedStore(storage)

    expect(await store.getAll('user_1')).toEqual({})
    expect(await store.isPaired('user_1', 'host-1', 'studio.loop-now.app')).toBe(false)
  })

  it('sanitizes user ids into SecureStore-safe keys and deletes the key when empty', async () => {
    const deleteItem = jest.fn<Promise<void>, [string]>(async () => {})
    const data = new Map<string, string>()
    const storage: KeyValueStorage = {
      getItem: async (k) => data.get(k) ?? null,
      setItem: async (k, v) => {
        data.set(k, v)
      },
      deleteItem: async (k) => {
        data.delete(k)
        await deleteItem(k)
      },
    }
    const store = createPairedStore(storage)

    await store.markPaired('user:abc/123', 'host-1', 'studio.loop-now.app', '2026-11-30T00:00:00Z')
    expect([...data.keys()]).toEqual(['loopnow_paired_hosts_v1_user_abc_123'])
    expect(await store.isPaired('user:abc/123', 'host-1', 'STUDIO.loop-now.app')).toBe(true)

    await store.clearHost('user:abc/123', 'host-1')
    expect(deleteItem).toHaveBeenCalledWith('loopnow_paired_hosts_v1_user_abc_123')
    expect(await store.getAll('user:abc/123')).toEqual({})
  })
})
