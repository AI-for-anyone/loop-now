import * as Notifications from 'expo-notifications'
import {
  ANDROID_NOTIFICATION_CHANNELS,
  ensureAndroidNotificationChannels,
  ensureIosNotificationCategories,
} from './channels'

const EN_COPY = {
  approvals: { name: 'Approvals', description: 'When an Agent waits for your approval' },
  questions: { name: 'Questions', description: 'When an Agent or task asks you a question' },
  tasks: { name: 'Tasks', description: 'When a task finishes or gets stuck' },
  replies: { name: 'Replies', description: 'When an Agent finishes a long reply' },
}

const ZH_COPY = {
  approvals: { name: '需要批准', description: 'Agent 等待你批准操作时提醒' },
  questions: { name: '提问', description: 'Agent 或任务向你提问时提醒' },
  tasks: { name: '任务', description: '任务完成或卡住时提醒' },
  replies: { name: '回复', description: 'Agent 完成较长回复时提醒' },
}

describe('Android notification channels', () => {
  it('registers all four relay channel IDs on Android with localized names and importance', async () => {
    const setChannel = jest.fn<
      Promise<Notifications.NotificationChannel | null>,
      [string, Notifications.NotificationChannelInput]
    >(async () => null)
    await ensureAndroidNotificationChannels(EN_COPY, {
      platformOS: 'android',
      setNotificationChannelAsync: setChannel,
    })

    expect(setChannel).toHaveBeenCalledTimes(4)
    expect(setChannel.mock.calls.map((call) => call[0])).toEqual([
      'approvals',
      'questions',
      'tasks',
      'replies',
    ])
    expect(setChannel).toHaveBeenCalledWith(
      'approvals',
      expect.objectContaining({
        name: 'Approvals',
        importance: Notifications.AndroidImportance.HIGH,
      }),
    )
    expect(setChannel).toHaveBeenCalledWith(
      'replies',
      expect.objectContaining({
        name: 'Replies',
        importance: Notifications.AndroidImportance.DEFAULT,
      }),
    )

    setChannel.mockClear()
    await ensureAndroidNotificationChannels(ZH_COPY, {
      platformOS: 'android',
      setNotificationChannelAsync: setChannel,
    })
    expect(setChannel).toHaveBeenCalledWith(
      'approvals',
      expect.objectContaining({ name: '需要批准' }),
    )
    expect(setChannel).toHaveBeenCalledWith(
      'tasks',
      expect.objectContaining({ name: '任务' }),
    )
  })

  it('is a no-op outside Android', async () => {
    const setChannel = jest.fn(async () => null)
    await ensureAndroidNotificationChannels(EN_COPY, {
      platformOS: 'ios',
      setNotificationChannelAsync: setChannel,
    })
    expect(setChannel).not.toHaveBeenCalled()
    expect(ANDROID_NOTIFICATION_CHANNELS).toHaveLength(4)
  })
})

describe('iOS notification categories', () => {
  it('registers the four kinds as categories with the localized name as the hidden-preview text', async () => {
    const setCategory = jest.fn(async (identifier: string) => ({
      identifier,
      actions: [],
      options: {},
    }))
    await ensureIosNotificationCategories(ZH_COPY, {
      platformOS: 'ios',
      setNotificationCategoryAsync: setCategory,
    })

    expect(setCategory.mock.calls.map((call) => call[0])).toEqual([
      'approvals',
      'questions',
      'tasks',
      'replies',
    ])
    expect(setCategory).toHaveBeenCalledWith('approvals', [], {
      previewPlaceholder: '需要批准',
    })
    expect(setCategory).toHaveBeenCalledWith('replies', [], { previewPlaceholder: '回复' })
  })

  it('is a no-op outside iOS', async () => {
    const setCategory = jest.fn(async () => null)
    await ensureIosNotificationCategories(EN_COPY, {
      platformOS: 'android',
      setNotificationCategoryAsync: setCategory,
    })
    expect(setCategory).not.toHaveBeenCalled()
  })
})
