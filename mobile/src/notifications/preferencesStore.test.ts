import { createMemoryStorage } from '../session/pairedStore'
import {
  createNotificationPreferencesStore,
  defaultNotificationPreferences,
  enabledKindsFromPreferences,
} from './preferencesStore'

describe('notification preferences store', () => {
  it('defaults to enabled with all kinds on except reply_finished', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    const prefs = await store.getPreferences('user_1')
    expect(prefs).toEqual(defaultNotificationPreferences())
    expect(prefs.enabled).toBe(true)
    expect(enabledKindsFromPreferences(prefs)).toEqual([
      'approval_requested',
      'question_asked',
      'task_finished',
      'task_blocked',
    ])
  })

  it('persists per-user preferences and last registered token independently', async () => {
    const store = createNotificationPreferencesStore(createMemoryStorage())
    await store.savePreferences('user_1', {
      enabled: true,
      kinds: {
        approval_requested: true,
        question_asked: false,
        task_finished: true,
        task_blocked: false,
        reply_finished: true,
      },
      permissionDismissed: true,
    })
    await store.setLastRegisteredToken('user_1', 'fcm-token-user-1-123456')

    const u1 = await store.getPreferences('user_1')
    expect(enabledKindsFromPreferences(u1)).toEqual([
      'approval_requested',
      'task_finished',
      'reply_finished',
    ])
    expect(u1.permissionDismissed).toBe(true)
    expect(await store.getLastRegisteredToken('user_1')).toBe('fcm-token-user-1-123456')

    // Other user remains at defaults.
    const u2 = await store.getPreferences('user_2')
    expect(u2).toEqual(defaultNotificationPreferences())
    expect(await store.getLastRegisteredToken('user_2')).toBeNull()

    await store.clearLastRegisteredToken('user_1')
    expect(await store.getLastRegisteredToken('user_1')).toBeNull()
  })

  it('recovers gracefully from corrupt storage data', async () => {
    const storage = createMemoryStorage()
    await storage.setItem('loopnow_notify_prefs_v1_user_1', '{not valid json')
    const store = createNotificationPreferencesStore(storage)
    expect(await store.getPreferences('user_1')).toEqual(defaultNotificationPreferences())
  })
})
